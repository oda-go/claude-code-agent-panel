import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sanitize, commandHead, relPath } from '../lib/sanitize.mjs';
import { usageFromLines } from '../lib/usage.mjs';
import { Store } from '../server/store.mjs';
import { createServer } from '../server/server.mjs';
import { mergeHooks, MARK, EVENTS } from '../scripts/install-hooks.mjs';
import { gitInfo, buildEvent } from '../hooks/send.mjs';

test('sanitize não deixa sair conteúdo no modo metadata', () => {
  const e = sanitize({
    session_id: 's1', hook_event_name: 'UserPromptSubmit', prompt: 'dados do paciente João, CPF 123', cwd: '/x',
    transcript_path: '/home/a/.claude/t.jsonl',
  });
  assert.equal(e.prompt, undefined);
  assert.equal(e.prompt_chars, 31);
  assert.equal(e.transcript_path, undefined);
  assert.equal(e.cwd, undefined);

  const w = sanitize({
    session_id: 's1', hook_event_name: 'PreToolUse', tool_name: 'Write',
    tool_input: { file_path: '/repo/src/a.ts', content: 'segredo' },
  }, { root: '/repo' });
  assert.deepEqual(w.tool, { file: 'src/a.ts' });
  assert.ok(!JSON.stringify(w).includes('segredo'));

  const full = sanitize({ session_id: 's', hook_event_name: 'UserPromptSubmit', prompt: 'oi' }, { mode: 'full' });
  assert.equal(full.prompt, 'oi');
});

test('resumo de comandos e caminhos', () => {
  assert.equal(commandHead('npm test -- --watch'), 'npm test');
  assert.equal(commandHead('NODE_ENV=test /usr/bin/node x.js'), 'node x.js');
  assert.equal(commandHead('ls -la /tmp'), 'ls');
  assert.equal(relPath('/outro/lugar/a.ts', '/repo'), 'a.ts');
  const s = sanitize({ session_id: 's', hook_event_name: 'PreToolUse', tool_name: 'Skill', tool_input: { skill: 'spec-gen' } });
  assert.deepEqual(s.tool, { skill: 'spec-gen' });
  const t = sanitize({ session_id: 's', hook_event_name: 'PreToolUse', tool_name: 'TodoWrite',
    tool_input: { todos: [{ content: 'Abrir PR', status: 'in_progress', activeForm: 'Abrindo PR' }] } });
  assert.deepEqual(t.tool.todos, [{ text: 'Abrir PR', status: 'in_progress' }]);
});

test('uso de tokens conta cada mensagem uma vez', () => {
  const line = (id, out) => JSON.stringify({ type: 'assistant', message: { id, model: 'claude-x', usage: { input_tokens: 10, output_tokens: out, cache_read_input_tokens: 5 } } });
  const u = usageFromLines([line('m1', 3), line('m1', 3), line('m2', 7), '{"type":"user","message":{"content":"oi"}}', 'lixo']);
  assert.deepEqual(u['claude-x'], { input: 20, output: 10, cache_create: 0, cache_read: 10, messages: 2 });
});

test('o store acompanha uma sessão do começo ao fim', () => {
  const st = new Store(':memory:');
  const t0 = Date.now() - 60_000;
  const b = { session_id: 's1', user: 'ana@x.com', repo: 'ola-doutor', branch: 'feat/1' };
  const ev = (o, dt) => st.ingest({ ...b, ...o, _ts: t0 + dt }, t0 + dt);
  ev({ hook_event_name: 'SessionStart', source: 'startup' }, 0);
  ev({ hook_event_name: 'UserPromptSubmit', prompt_chars: 10 }, 1000);
  ev({ hook_event_name: 'PreToolUse', tool_name: 'TodoWrite', tool: { todos: [{ text: 'A', status: 'completed' }, { text: 'B', status: 'in_progress' }] } }, 1500);
  ev({ hook_event_name: 'PreToolUse', tool_name: 'Edit', tool: { file: 'src/a.ts' } }, 2000);
  let s = st.state(t0 + 2500).sessions[0];
  assert.equal(s.status, 'trabalhando');
  assert.equal(s.current, 'Editando src/a.ts');
  assert.equal(s.tasks.length, 2);
  ev({ hook_event_name: 'PostToolUseFailure', tool_name: 'Edit', ok: false, error: 'x' }, 3000);
  ev({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool: { subagent: 'Explore', desc: 'mapear' } }, 3500);
  ev({ hook_event_name: 'SubagentStart', agent_id: 'a1', agent_type: 'Explore' }, 3600);
  ev({ hook_event_name: 'PreToolUse', agent_id: 'a1', agent_type: 'Explore', tool_name: 'Read', tool: { file: 'x.ts' } }, 3700);
  s = st.state(t0 + 3800).sessions[0];
  assert.equal(s.agents[0].description, 'mapear');
  assert.equal(s.agents[0].current, 'Lendo x.ts');
  ev({ hook_event_name: 'Notification', notification_type: 'permission_prompt' }, 4000);
  assert.equal(st.state(t0 + 4100).sessions[0].status, 'aguardando');
  ev({ hook_event_name: 'Stop', usage: { 'claude-x': { input: 100, output: 50, cache_create: 0, cache_read: 10, messages: 2 } } }, 9000);
  ev({ hook_event_name: 'Stop', usage: { 'claude-x': { input: 300, output: 70, cache_create: 0, cache_read: 10, messages: 3 } } }, 9500);
  s = st.state(t0 + 10_000).sessions[0];
  assert.equal(s.status, 'ocioso');
  assert.equal(s.failures, 1);
  assert.equal(s.agents[0].status, 'concluido');
  assert.equal(s.tokens.input, 300, 'uso é cumulativo por transcript, não soma duas vezes');
  const m = st.metrics(7, t0 + 10_000);
  assert.equal(m.people[0].prompts, 1);
  assert.equal(m.turns.count, 1);
  assert.equal(m.turns.median_ms, 8000);
  assert.equal(m.permission_waits, 1);
  assert.equal(m.subagents[0].agent_type, 'Explore');
  ev({ hook_event_name: 'SessionEnd', reason: 'other' }, 11_000);
  assert.equal(st.state(t0 + 12_000).sessions[0].status, 'encerrada');
});

test('sessão parada há muito tempo aparece como inativa', () => {
  const st = new Store(':memory:', { staleMinutes: 30 });
  const t0 = Date.now() - 2 * 3600_000;
  st.ingest({ session_id: 's', user: 'u', hook_event_name: 'UserPromptSubmit', _ts: t0 }, t0);
  assert.equal(st.state(t0 + 3600_000).sessions[0].status, 'inativa');
});

test('custo usa a tabela de preços quando existe', () => {
  const st = new Store(':memory:', { pricing: { models: { opus: { input: 10, output: 50, cache_read: 1, cache_write: 12 } } } });
  st.ingest({ session_id: 's', user: 'u', hook_event_name: 'Stop', usage: { 'claude-opus-4': { input: 1e6, output: 1e5, cache_create: 0, cache_read: 0, messages: 1 } } });
  const m = st.metrics(1);
  assert.equal(m.total_cost, 15);
});

test('instalador junta hooks sem duplicar nem apagar os de outros', () => {
  const other = { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'outro.sh' }] }] }, model: 'x' };
  const once = mergeHooks(other, `node send.mjs ${MARK}`);
  const twice = mergeHooks(once, `node send.mjs ${MARK}`);
  assert.equal(twice.model, 'x');
  assert.equal(twice.hooks.PreToolUse.length, 2);
  assert.equal(twice.hooks.PreToolUse[1].hooks[0].async, true);
  assert.equal(Object.keys(twice.hooks).length, EVENTS.length);
  const removed = mergeHooks(twice, null);
  assert.deepEqual(removed.hooks, { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'outro.sh' }] }] });
});

test('o hook descobre repositório e branch', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-'));
  fs.mkdirSync(path.join(dir, '.git'));
  fs.writeFileSync(path.join(dir, '.git', 'HEAD'), 'ref: refs/heads/feat/x\n');
  fs.writeFileSync(path.join(dir, '.git', 'config'), '[remote "origin"]\n\turl = git@github.com:org/ola-doutor.git\n');
  fs.mkdirSync(path.join(dir, 'src'));
  assert.deepEqual(gitInfo(path.join(dir, 'src')), { root: dir, repo: 'ola-doutor', branch: 'feat/x' });
  const e = buildEvent({ session_id: 's', hook_event_name: 'PreToolUse', tool_name: 'Read', cwd: dir,
    tool_input: { file_path: path.join(dir, 'src', 'a.ts') } }, { capture: 'metadata' }, 'ana');
  assert.equal(e.repo, 'ola-doutor');
  assert.equal(e.tool.file, path.join('src', 'a.ts'));
});

test('servidor exige token e serve as APIs', async () => {
  const st = new Store(':memory:');
  const srv = createServer(st, { token: 'abc', viewToken: 'ver' });
  await new Promise((r) => srv.listen(0, r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const body = JSON.stringify([{ session_id: 's', user: 'u', repo: 'r', hook_event_name: 'UserPromptSubmit' }]);
  let r = await fetch(base + '/events', { method: 'POST', body, headers: { authorization: 'Bearer errado' } });
  assert.equal(r.status, 401);
  r = await fetch(base + '/events', { method: 'POST', body, headers: { authorization: 'Bearer abc' } });
  assert.deepEqual(await r.json(), { ok: true, received: 1 });
  assert.equal((await fetch(base + '/api/state')).status, 401);
  const s = await (await fetch(base + '/api/state?key=ver')).json();
  assert.equal(s.sessions[0].status, 'trabalhando');
  assert.equal((await fetch(base + '/api/metrics?days=7&key=ver')).status, 200);
  assert.equal((await fetch(base + '/../server/store.mjs')).status, 404);
  const home = await fetch(base + '/');
  assert.equal(home.status, 200);
  assert.match(await home.text(), /^<!doctype html>/);
  srv.close();
});
