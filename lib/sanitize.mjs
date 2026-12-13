// Reduz um evento de hook do Claude Code ao que o painel precisa.
// Modo "metadata" (padrão): nada de conteúdo de prompt, de arquivo ou de resposta sai da máquina.
// Modo "full": inclui trechos curtos de prompt e da última resposta (use só com o aval do time).

import path from 'node:path';

const KEEP = [
  'session_id', 'hook_event_name', 'agent_id', 'agent_type', 'permission_mode', 'model', 'source',
  'reason', 'notification_type', 'tool_name', 'tool_use_id', 'mcp_server', 'duration_ms',
  'is_interrupt', 'task_id', 'session_title', 'teammate_name', 'from_model', 'to_model', 'effort',
];

const FILE_TOOLS = new Set(['Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const TWO_WORD_CMDS = new Set(['npm', 'pnpm', 'yarn', 'bun', 'npx', 'git', 'gh', 'docker', 'kubectl',
  'python', 'python3', 'pip', 'go', 'cargo', 'make', 'gradle', 'mvn', 'node', 'dotnet', 'flutter', 'maestro']);

export const cut = (s, n) => {
  if (s == null) return undefined;
  const t = String(s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
};

export function relPath(file, root) {
  if (!file) return undefined;
  const f = String(file);
  if (root && path.isAbsolute(f)) {
    const r = path.relative(root, f);
    if (!r.startsWith('..')) return r;
  }
  return path.basename(f);
}

// "npm test -- --watch" -> "npm test"; "FOO=1 ./run.sh x" -> "run.sh"
export function commandHead(cmd) {
  if (!cmd) return undefined;
  const words = String(cmd).trim().split(/\s+/).filter((w) => !/^[A-Z_][A-Z0-9_]*=/.test(w));
  if (!words.length) return undefined;
  const first = path.basename(words[0]);
  if (TWO_WORD_CMDS.has(first) && words[1] && !words[1].startsWith('-')) return `${first} ${cut(words[1], 30)}`;
  return cut(first, 40);
}

function summarizeTool(name, input, root, mode) {
  const i = input || {};
  if (FILE_TOOLS.has(name)) return { file: relPath(i.file_path || i.notebook_path, root) };
  if (name === 'Bash') return { cmd: commandHead(i.command), bg: i.run_in_background || undefined };
  if (name === 'Skill') return { skill: cut(i.skill || i.name || i.command, 60) };
  if (name === 'Task' || name === 'Agent') {
    return { subagent: cut(i.subagent_type || 'general-purpose', 60), desc: cut(i.description, 80) };
  }
  if (name === 'WebFetch') {
    try { return { host: new URL(i.url).host }; } catch { return {}; }
  }
  if (name === 'TodoWrite' && Array.isArray(i.todos)) {
    return {
      todos: i.todos.slice(0, 30).map((t) => ({ text: cut(t.content || t.activeForm, 100), status: t.status })),
    };
  }
  if (name === 'TaskCreate' || name === 'TaskUpdate') {
    return { subject: cut(i.subject, 100), status: i.status, taskId: i.taskId };
  }
  if (name.startsWith('mcp__')) return { server: name.split('__')[1] };
  if (mode === 'full' && (name === 'Grep' || name === 'Glob')) return { pattern: cut(i.pattern, 60) };
  return {};
}

export function sanitize(raw, { mode = 'metadata', root } = {}) {
  const e = {};
  for (const k of KEEP) if (raw[k] !== undefined && raw[k] !== null && raw[k] !== '') e[k] = raw[k];
  if (raw.tool_name) e.tool = summarizeTool(raw.tool_name, raw.tool_input, root, mode);
  if (raw.hook_event_name === 'PostToolUse') e.ok = true;
  if (raw.hook_event_name === 'PostToolUseFailure') { e.ok = false; e.error = cut(raw.error, 240); }
  if (raw.hook_event_name === 'StopFailure') { e.error = cut(raw.error, 80); e.error_details = cut(raw.error_details, 200); }
  if (raw.task_subject) e.task_subject = cut(raw.task_subject, 120);
  if (raw.message && raw.hook_event_name === 'Notification') e.message = cut(raw.message, 160);
  if (typeof raw.prompt === 'string') {
    e.prompt_chars = raw.prompt.length;
    if (mode === 'full') e.prompt = cut(raw.prompt, 400);
  }
  if (typeof raw.last_assistant_message === 'string') {
    e.reply_chars = raw.last_assistant_message.length;
    if (mode === 'full') e.reply = cut(raw.last_assistant_message, 300);
  }
  if (Array.isArray(raw.background_tasks)) e.background_tasks = raw.background_tasks.length;
  return e;
}
