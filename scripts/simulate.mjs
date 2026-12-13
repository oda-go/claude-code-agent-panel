#!/usr/bin/env node
// Gera eventos de mentira para demonstrar o painel sem ninguém usando o Claude Code.
//   node scripts/simulate.mjs --history 14   preenche os últimos 14 dias
//   node scripts/simulate.mjs --live         sessões acontecendo agora, até Ctrl+C
// Usa PANEL_URL e PANEL_TOKEN (ou --url / --token).

import { randomUUID } from 'node:crypto';

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf('--' + n); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
const URL_ = (opt('url', process.env.PANEL_URL || 'http://localhost:4317')).replace(/\/$/, '');
const TOKEN = opt('token', process.env.PANEL_TOKEN || '');

const USERS = ['yuri@mysmartclinic.com', 'ana.qa@mysmartclinic.com', 'bruno@mysmartclinic.com', 'carla@mysmartclinic.com', 'diego@mysmartclinic.com'];
const REPOS = [['ola-doutor', 0.55], ['ola-doutor-backoffice', 0.3], ['iautobot', 0.15]];
const FILES = ['src/agendamento/reserva.service.ts', 'src/pacientes/cadastro.controller.ts', 'src/financeiro/boleto.ts',
  'app/screens/Login.tsx', 'knowledge-base/features/cadastro.md', 'test/agendamento.spec.ts', 'src/auth/token.ts'];
const TASKS = [
  ['Ajustar validação do cadastro de médico', ['Ler a spec da task', 'Ajustar a validação no backend', 'Atualizar os testes', 'Abrir o PR']],
  ['Corrigir horário duplicado na agenda', ['Reproduzir o problema', 'Corrigir a reserva', 'Teste de regressão', 'Abrir o PR']],
  ['Remover rota antiga de login', ['Mapear onde a rota é usada', 'Remover a rota', 'Atualizar a base de conhecimento']],
  ['Novo campo de convênio no paciente', ['Gerar a spec', 'Migration do banco', 'Tela no app', 'Plano de testes', 'Abrir o PR']],
];
const SKILLS = ['task-check', 'spec-gen', 'spec-check', 'implement', 'code-check', 'commit-gen', 'pr-open', 'lesson-gen'];
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const pickW = (a) => { let r = Math.random(); for (const [v, w] of a) { if ((r -= w) <= 0) return v; } return a[0][0]; };
const rnd = (a, b) => a + Math.floor(Math.random() * (b - a + 1));

// Uma sessão inteira como lista de [atraso em ms, evento].
function session() {
  const sid = randomUUID();
  const user = pick(USERS);
  const repo = pickW(REPOS);
  const branch = `feat/${rnd(100, 999)}-${pick(['agenda', 'cadastro', 'login', 'convenio', 'boleto'])}`;
  const base = { session_id: sid, user, repo, branch };
  const steps = [];
  const add = (ms, e) => steps.push([ms, { ...base, ...e }]);
  add(0, { hook_event_name: 'SessionStart', source: 'startup', model: pick(['claude-opus-4', 'claude-sonnet-4']) });
  const turns = rnd(1, 3);
  for (let t = 0; t < turns; t++) {
    const [title, todos] = pick(TASKS);
    add(rnd(4000, 20000), { hook_event_name: 'UserPromptSubmit', prompt_chars: rnd(40, 600) });
    const todoState = todos.map((text) => ({ text, status: 'pending' }));
    add(rnd(2000, 6000), { hook_event_name: 'PreToolUse', tool_name: 'TodoWrite', tool: { todos: todoState.map((x) => ({ ...x })) } });
    add(300, { hook_event_name: 'PostToolUse', tool_name: 'TodoWrite', ok: true, duration_ms: 5 });
    for (let i = 0; i < todos.length; i++) {
      todoState[i].status = 'in_progress';
      add(rnd(1000, 3000), { hook_event_name: 'PreToolUse', tool_name: 'TodoWrite', tool: { todos: todoState.map((x) => ({ ...x })) } });
      const skill = SKILLS[Math.min(SKILLS.length - 1, i * 2 + rnd(0, 1))];
      add(rnd(800, 2000), { hook_event_name: 'PreToolUse', tool_name: 'Skill', tool: { skill } });
      add(rnd(500, 1500), { hook_event_name: 'PostToolUse', tool_name: 'Skill', ok: true, duration_ms: rnd(200, 900) });
      if (Math.random() < 0.35) {
        const type = pick(['Explore', 'code-reviewer', 'test-writer']);
        const aid = 'agent-' + randomUUID().slice(0, 8);
        add(rnd(1000, 3000), { hook_event_name: 'PreToolUse', tool_name: 'Agent', tool: { subagent: type, desc: title } });
        add(500, { hook_event_name: 'SubagentStart', agent_id: aid, agent_type: type });
        for (let k = 0; k < rnd(2, 5); k++) {
          const f = pick(FILES);
          add(rnd(1500, 5000), { hook_event_name: 'PreToolUse', agent_id: aid, agent_type: type, tool_name: pick(['Read', 'Grep']), tool: { file: f } });
          add(rnd(300, 1200), { hook_event_name: 'PostToolUse', agent_id: aid, agent_type: type, tool_name: 'Read', ok: true, duration_ms: rnd(10, 300) });
        }
        add(rnd(1000, 4000), { hook_event_name: 'SubagentStop', agent_id: aid, agent_type: type,
          usage: { 'claude-haiku-4': { input: rnd(8000, 40000), output: rnd(500, 3000), cache_create: 0, cache_read: rnd(0, 30000), messages: rnd(3, 9) } } });
      }
      for (let k = 0; k < rnd(2, 6); k++) {
        const tool = pick(['Read', 'Edit', 'Edit', 'Bash', 'Grep']);
        const tdata = tool === 'Bash' ? { cmd: pick(['npm test', 'npm run lint', 'git status', 'git commit', 'maestro test']) } : { file: pick(FILES) };
        add(rnd(1500, 7000), { hook_event_name: 'PreToolUse', tool_name: tool, tool: tdata });
        const fail = tool === 'Bash' && Math.random() < 0.18;
        add(rnd(400, tool === 'Bash' ? 9000 : 1500), fail
          ? { hook_event_name: 'PostToolUseFailure', tool_name: tool, tool: tdata, ok: false, error: 'Exit code 1', duration_ms: rnd(2000, 9000) }
          : { hook_event_name: 'PostToolUse', tool_name: tool, tool: tdata, ok: true, duration_ms: rnd(20, 8000) });
      }
      if (Math.random() < 0.12) {
        add(rnd(1000, 3000), { hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude precisa da sua permissão' });
        add(rnd(5000, 25000), { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool: { cmd: 'git push' } });
      }
      todoState[i].status = 'completed';
      add(rnd(800, 2000), { hook_event_name: 'PreToolUse', tool_name: 'TodoWrite', tool: { todos: todoState.map((x) => ({ ...x })) } });
    }
    add(rnd(2000, 6000), { hook_event_name: 'Stop', reply_chars: rnd(200, 2000),
      usage: { [pick(['claude-opus-4', 'claude-sonnet-4'])]: { input: rnd(20000, 90000) * (t + 1), output: rnd(3000, 15000) * (t + 1), cache_create: rnd(5000, 20000), cache_read: rnd(50000, 300000) * (t + 1), messages: rnd(10, 40) * (t + 1) } } });
  }
  add(rnd(20000, 120000), { hook_event_name: 'SessionEnd', reason: 'prompt_input_exit' });
  return steps;
}

async function post(batch) {
  const r = await fetch(URL_ + '/events', {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(batch),
  });
  if (!r.ok) throw new Error(`coletor respondeu ${r.status}`);
}

async function history(days) {
  const now = Date.now();
  let total = 0;
  for (let d = days - 1; d >= 0; d--) {
    const date = new Date(now - d * 86_400_000);
    if ([0, 6].includes(date.getDay())) continue;
    const n = rnd(6, 14) + Math.round((days - d) / 3);
    const batch = [];
    for (let i = 0; i < n; i++) {
      let t = new Date(date).setHours(rnd(8, 18), rnd(0, 59), 0, 0);
      if (t > now - 3600_000) continue;
      for (const [ms, e] of session()) { t += ms * rnd(3, 10); batch.push({ ...e, _ts: Math.min(t, now - 60_000) }); }
    }
    for (let i = 0; i < batch.length; i += 1500) await post(batch.slice(i, i + 1500));
    total += batch.length;
  }
  console.log(`${total} eventos históricos enviados para ${URL_}`);
}

async function live() {
  console.log(`Simulando sessões ao vivo em ${URL_} (Ctrl+C para parar)`);
  const run = async () => {
    for (const [ms, e] of session()) {
      await new Promise((r) => setTimeout(r, Math.min(ms, 15000) / 2));
      await post([{ ...e, _ts: Date.now() }]).catch((err) => console.error(err.message));
    }
  };
  const loop = async (delay) => { await new Promise((r) => setTimeout(r, delay)); for (;;) await run(); };
  await Promise.all([loop(0), loop(4000), loop(9000), loop(15000)]);
}

if (args.includes('--live')) await live();
else await history(Number(opt('history', '14')));
