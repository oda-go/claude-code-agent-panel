// Armazenamento do painel em SQLite (módulo nativo node:sqlite, sem dependências).

import { DatabaseSync } from 'node:sqlite';
import { eventLabel, toolLabel } from '../lib/labels.mjs';

const SCHEMA = `
create table if not exists events (
  id integer primary key, ts integer not null, day text not null, user text, repo text, branch text,
  session_id text, agent_id text, agent_type text, event text not null, tool text, label text,
  ok integer, duration_ms integer, data text
);
create index if not exists events_ts on events(ts);
create index if not exists events_session on events(session_id);
create table if not exists sessions (
  session_id text primary key, user text, repo text, branch text, model text, title text,
  started integer, last_seen integer, ended integer, status text, current text,
  turn_started integer, turn_tools integer default 0, turn_failures integer default 0,
  prompts integer default 0, tools integer default 0, failures integer default 0, last_subagent_desc text
);
create table if not exists agents (
  session_id text, agent_id text, agent_type text, description text, started integer, ended integer,
  status text, current text, tools integer default 0, primary key (session_id, agent_id)
);
create table if not exists tasks (
  session_id text, task_key text, subject text, status text, source text, updated integer,
  primary key (session_id, task_key)
);
create table if not exists usage (
  session_id text, agent_id text, model text, day text, user text, repo text,
  input integer, output integer, cache_create integer, cache_read integer, messages integer, updated integer,
  primary key (session_id, agent_id, model)
);
create table if not exists turns (
  session_id text, user text, repo text, day text, started integer, ms integer, tools integer, failures integer
);
`;

export function dayKey(ts, tz) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date(ts));
}

const ACTIVE_STATUSES = ['trabalhando', 'aguardando', 'ocioso', 'erro'];

export class Store {
  constructor(file = ':memory:', { tz = 'America/Sao_Paulo', pricing = null, staleMinutes = 30 } = {}) {
    this.db = new DatabaseSync(file);
    this.db.exec('pragma journal_mode = wal;');
    this.db.exec(SCHEMA);
    this.tz = tz;
    this.pricing = pricing;
    this.staleMs = staleMinutes * 60 * 1000;
  }

  q(sql) { return (this._q ||= new Map()).get(sql) || this._q.set(sql, this.db.prepare(sql)).get(sql); }

  ingest(raw, now = Date.now()) {
    const e = { ...raw };
    const ev = e.hook_event_name;
    if (!ev || !e.session_id) return false;
    let ts = Number(e._ts) || now;
    if (ts > now + 60_000 || ts < now - 90 * 86_400_000) ts = now;
    const day = dayKey(ts, this.tz);
    const agentId = e.agent_id || null;
    const label = eventLabel(e);
    const data = {};
    for (const k of ['tool', 'error', 'error_details', 'message', 'notification_type', 'task_subject', 'source',
      'reason', 'prompt', 'reply', 'prompt_chars', 'reply_chars', 'model', 'permission_mode']) {
      if (e[k] !== undefined) data[k] = e[k];
    }
    this.q(`insert into events (ts, day, user, repo, branch, session_id, agent_id, agent_type, event, tool, label, ok, duration_ms, data)
      values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(ts, day, e.user || null, e.repo || null, e.branch || null,
      e.session_id, agentId, e.agent_type || null, ev, e.tool_name || null, label,
      e.ok === undefined ? null : e.ok ? 1 : 0, e.duration_ms ?? null, JSON.stringify(data));

    this.touchSession(e, ts);
    const S = (sql, ...a) => this.q(sql).run(...a);
    const sid = e.session_id;

    switch (ev) {
      case 'SessionStart':
        S('update sessions set status = ?, ended = null, model = coalesce(?, model) where session_id = ?', 'ocioso', e.model || null, sid);
        break;
      case 'UserPromptSubmit':
        S(`update sessions set status = 'trabalhando', current = 'Pensando no pedido', turn_started = ?, turn_tools = 0,
           turn_failures = 0, prompts = prompts + 1 where session_id = ?`, ts, sid);
        break;
      case 'PreToolUse': {
        const cur = toolLabel(e.tool_name, e.tool || {});
        if (agentId) S("update agents set current = ?, status = 'trabalhando' where session_id = ? and agent_id = ?", cur, sid, agentId);
        else S("update sessions set status = 'trabalhando', current = ? where session_id = ?", cur, sid);
        if (!agentId && (e.tool_name === 'Task' || e.tool_name === 'Agent')) {
          S('update sessions set last_subagent_desc = ? where session_id = ?', e.tool?.desc || null, sid);
        }
        if (e.tool_name === 'TodoWrite' && Array.isArray(e.tool?.todos)) this.replaceTodos(sid, e.tool.todos, ts);
        break;
      }
      case 'PostToolUse':
      case 'PostToolUseFailure': {
        const fail = ev === 'PostToolUseFailure' ? 1 : 0;
        S('update sessions set tools = tools + 1, failures = failures + ?, turn_tools = turn_tools + 1, turn_failures = turn_failures + ? where session_id = ?', fail, fail, sid);
        if (agentId) S('update agents set tools = tools + 1 where session_id = ? and agent_id = ?', sid, agentId);
        if (e.tool_name === 'TaskCreate' || e.tool_name === 'TaskUpdate') this.upsertTask(sid, e.tool || {}, ts);
        break;
      }
      case 'SubagentStart': {
        const desc = this.q('select last_subagent_desc d from sessions where session_id = ?').get(sid)?.d;
        S(`insert into agents (session_id, agent_id, agent_type, description, started, status, current)
           values (?,?,?,?,?,'trabalhando','Começando') on conflict(session_id, agent_id) do update set status = 'trabalhando', ended = null`,
          sid, agentId || 'sem-id', e.agent_type || 'subagente', desc || null, ts);
        S('update sessions set last_subagent_desc = null where session_id = ?', sid);
        break;
      }
      case 'SubagentStop':
        S("update agents set status = 'concluido', ended = ?, current = null where session_id = ? and agent_id = ?", ts, sid, agentId || 'sem-id');
        break;
      case 'TaskCreated':
      case 'TaskCompleted':
        S(`insert into tasks (session_id, task_key, subject, status, source, updated) values (?,?,?,?, 'task', ?)
           on conflict(session_id, task_key) do update set subject = excluded.subject, status = excluded.status, updated = excluded.updated`,
          sid, 't' + (e.task_id || e.task_subject), e.task_subject || '', ev === 'TaskCompleted' ? 'completed' : 'pending', ts);
        break;
      case 'Notification':
        if (e.notification_type === 'permission_prompt' || e.notification_type === 'elicitation_dialog') {
          S("update sessions set status = 'aguardando', current = ? where session_id = ?", 'Precisa da sua permissão', sid);
        } else if (e.notification_type === 'idle_prompt') {
          S("update sessions set status = 'ocioso', current = 'Esperando um novo pedido' where session_id = ?", sid);
        }
        break;
      case 'Stop':
      case 'StopFailure': {
        const s = this.q('select turn_started, turn_tools, turn_failures from sessions where session_id = ?').get(sid);
        if (s?.turn_started) {
          S('insert into turns (session_id, user, repo, day, started, ms, tools, failures) values (?,?,?,?,?,?,?,?)',
            sid, e.user || null, e.repo || null, dayKey(s.turn_started, this.tz), s.turn_started, ts - s.turn_started, s.turn_tools, s.turn_failures);
        }
        S(`update sessions set status = ?, current = ?, turn_started = null where session_id = ?`,
          ev === 'Stop' ? 'ocioso' : 'erro', ev === 'Stop' ? 'Esperando um novo pedido' : `Erro: ${e.error || 'desconhecido'}`, sid);
        S("update agents set status = 'concluido', ended = coalesce(ended, ?) where session_id = ? and status = 'trabalhando'", ts, sid);
        break;
      }
      case 'SessionEnd':
        S("update sessions set status = 'encerrada', ended = ?, current = null where session_id = ?", ts, sid);
        S("update agents set status = 'concluido', ended = coalesce(ended, ?) where session_id = ? and status = 'trabalhando'", ts, sid);
        break;
    }
    if (e.usage && typeof e.usage === 'object') this.saveUsage(e, agentId || 'main', ts, day);
    return true;
  }

  touchSession(e, ts) {
    this.q(`insert into sessions (session_id, user, repo, branch, model, title, started, last_seen, status)
      values (?,?,?,?,?,?,?,?, 'ocioso')
      on conflict(session_id) do update set last_seen = max(last_seen, excluded.last_seen),
        user = coalesce(excluded.user, user), repo = coalesce(excluded.repo, repo), branch = coalesce(excluded.branch, branch),
        title = coalesce(excluded.title, title)`)
      .run(e.session_id, e.user || null, e.repo || null, e.branch || null, e.model || null, e.session_title || null, ts, ts);
  }

  replaceTodos(sid, todos, ts) {
    this.q("delete from tasks where session_id = ? and source = 'todo'").run(sid);
    todos.forEach((t, i) => {
      this.q("insert or replace into tasks (session_id, task_key, subject, status, source, updated) values (?,?,?,?, 'todo', ?)")
        .run(sid, 'todo' + i, t.text || '', t.status || 'pending', ts);
    });
  }

  upsertTask(sid, t, ts) {
    const key = 'tc' + (t.taskId || t.subject);
    const cur = this.q('select subject from tasks where session_id = ? and task_key = ?').get(sid, key);
    this.q(`insert into tasks (session_id, task_key, subject, status, source, updated) values (?,?,?,?, 'task', ?)
      on conflict(session_id, task_key) do update set status = coalesce(excluded.status, status), updated = excluded.updated`)
      .run(sid, key, t.subject || cur?.subject || `Tarefa ${t.taskId || ''}`, t.status || 'pending', ts);
  }

  saveUsage(e, agentId, ts, day) {
    for (const [model, u] of Object.entries(e.usage)) {
      if (!u || typeof u !== 'object') continue;
      this.q(`insert into usage (session_id, agent_id, model, day, user, repo, input, output, cache_create, cache_read, messages, updated)
        values (?,?,?,?,?,?,?,?,?,?,?,?)
        on conflict(session_id, agent_id, model) do update set input = excluded.input, output = excluded.output,
          cache_create = excluded.cache_create, cache_read = excluded.cache_read, messages = excluded.messages,
          updated = excluded.updated, day = excluded.day`)
        .run(e.session_id, agentId, model, day, e.user || null, e.repo || null,
          u.input | 0, u.output | 0, u.cache_create | 0, u.cache_read | 0, u.messages | 0, ts);
    }
  }

  cost(model, u) {
    const table = this.pricing?.models;
    if (!table) return null;
    const key = Object.keys(table).find((k) => model.toLowerCase().includes(k.toLowerCase()));
    if (!key) return null;
    const p = table[key];
    return ((u.input || 0) * (p.input || 0) + (u.output || 0) * (p.output || 0) +
      (u.cache_create || 0) * (p.cache_write || 0) + (u.cache_read || 0) * (p.cache_read || 0)) / 1e6;
  }

  state(now = Date.now()) {
    const since = now - 24 * 3600_000;
    const today = dayKey(now, this.tz);
    const sessions = this.q('select * from sessions where last_seen >= ? order by last_seen desc').all(since).map((s) => {
      let status = s.status;
      if (ACTIVE_STATUSES.includes(status) && now - s.last_seen > this.staleMs) status = 'inativa';
      const agents = this.q('select agent_id, agent_type, description, status, current, tools, started, ended from agents where session_id = ? order by started').all(s.session_id);
      const tasks = this.q('select subject, status, source from tasks where session_id = ? order by source, task_key').all(s.session_id);
      const u = this.q('select coalesce(sum(input),0) input, coalesce(sum(output),0) output, coalesce(sum(cache_read),0) cache_read, coalesce(sum(cache_create),0) cache_create from usage where session_id = ?').get(s.session_id);
      return {
        session_id: s.session_id, user: s.user, repo: s.repo, branch: s.branch, model: s.model, title: s.title,
        started: s.started, last_seen: s.last_seen, ended: s.ended, status, current: s.current,
        prompts: s.prompts, tools: s.tools, failures: s.failures, turn_started: s.turn_started,
        agents, tasks, tokens: u,
      };
    });
    const feed = this.q(`select ts, user, repo, session_id, agent_type, event, label, ok from events
      where event not in ('PostToolUse') order by id desc limit 80`).all();
    const k = this.q(`select count(distinct session_id) sessions, count(distinct user) users,
      sum(event = 'UserPromptSubmit') prompts, sum(event in ('PostToolUse','PostToolUseFailure')) tools,
      sum(event = 'PostToolUseFailure') failures, sum(event = 'SubagentStart') subagents,
      sum(event = 'Notification') waits from events where day = ?`).get(today);
    const tok = this.q('select coalesce(sum(input + output),0) t from usage where day = ?').get(today).t;
    const live = sessions.filter((s) => s.status === 'trabalhando').length;
    const waiting = sessions.filter((s) => s.status === 'aguardando').length;
    return { now, today, kpis: { ...k, tokens: tok, live, waiting }, sessions, feed };
  }

  metrics(days = 14, now = Date.now()) {
    const from = dayKey(now - (days - 1) * 86_400_000, this.tz);
    const daysList = [];
    for (let i = days - 1; i >= 0; i--) daysList.push(dayKey(now - i * 86_400_000, this.tz));
    const daily = this.q(`select day, count(distinct session_id) sessions, count(distinct user) users,
        sum(event = 'UserPromptSubmit') prompts, sum(event in ('PostToolUse','PostToolUseFailure')) tools,
        sum(event = 'PostToolUseFailure') failures, sum(event = 'SubagentStart') subagents
      from events where day >= ? group by day`).all(from);
    const tokensByDay = this.q('select day, sum(input) input, sum(output) output, sum(cache_read) cache_read, sum(cache_create) cache_create from usage where day >= ? group by day').all(from);
    const byDay = Object.fromEntries(daysList.map((d) => [d, { day: d, sessions: 0, users: 0, prompts: 0, tools: 0, failures: 0, subagents: 0, tokens: 0 }]));
    for (const r of daily) if (byDay[r.day]) Object.assign(byDay[r.day], r);
    for (const r of tokensByDay) if (byDay[r.day]) byDay[r.day].tokens = (r.input || 0) + (r.output || 0);

    const tools = this.q(`select tool, count(*) n, sum(ok = 0) failures, avg(duration_ms) avg_ms from events
      where day >= ? and event in ('PostToolUse','PostToolUseFailure') and tool is not null group by tool order by n desc limit 15`).all(from);
    const skills = this.q(`select json_extract(data, '$.tool.skill') skill, count(*) n from events
      where day >= ? and event = 'PreToolUse' and tool = 'Skill' group by skill order by n desc limit 20`).all(from);
    const subagents = this.q(`select agent_type, count(*) n from events where day >= ? and event = 'SubagentStart'
      group by agent_type order by n desc limit 20`).all(from);
    const people = this.q(`select e.user, count(distinct e.session_id) sessions, sum(e.event = 'UserPromptSubmit') prompts,
        sum(e.event in ('PostToolUse','PostToolUseFailure')) tools, sum(e.event = 'PostToolUseFailure') failures,
        count(distinct e.day) active_days
      from events e where e.day >= ? group by e.user order by prompts desc`).all(from);
    const tokPeople = Object.fromEntries(this.q('select user, sum(input + output) t from usage where day >= ? group by user').all(from).map((r) => [r.user, r.t]));
    for (const p of people) p.tokens = tokPeople[p.user] || 0;
    const repos = this.q(`select repo, count(distinct session_id) sessions, sum(event = 'UserPromptSubmit') prompts
      from events where day >= ? group by repo order by prompts desc`).all(from);
    const turnRows = this.q('select ms, tools from turns where day >= ? order by ms').all(from);
    const median = (arr) => (arr.length ? arr[Math.floor(arr.length / 2)] : 0);
    const turnMs = turnRows.map((r) => r.ms);
    const turnTools = turnRows.map((r) => r.tools).sort((a, b) => a - b);
    const models = this.q(`select model, sum(input) input, sum(output) output, sum(cache_create) cache_create,
      sum(cache_read) cache_read, sum(messages) messages from usage where day >= ? group by model order by output desc`).all(from);
    let totalCost = null;
    for (const m of models) {
      m.cost = this.cost(m.model, m);
      if (m.cost != null) totalCost = (totalCost || 0) + m.cost;
    }
    const waits = this.q(`select count(*) n from events where day >= ? and event = 'Notification'
      and json_extract(data, '$.notification_type') = 'permission_prompt'`).get(from).n;
    return {
      days, from, daily: daysList.map((d) => byDay[d]), tools, skills, subagents, people, repos, models,
      turns: { count: turnRows.length, median_ms: median(turnMs), p90_ms: turnMs.length ? turnMs[Math.floor(turnMs.length * 0.9)] : 0, median_tools: median(turnTools) },
      permission_waits: waits, total_cost: totalCost,
    };
  }

  prune(retentionDays, now = Date.now()) {
    const cutoff = now - retentionDays * 86_400_000;
    this.q('delete from events where ts < ?').run(cutoff);
    this.q('delete from turns where started < ?').run(cutoff);
    const old = 'select session_id from sessions where last_seen < ?';
    for (const t of ['agents', 'tasks', 'usage']) this.q(`delete from ${t} where session_id in (${old})`).run(cutoff);
    this.q('delete from sessions where last_seen < ?').run(cutoff);
  }
}
