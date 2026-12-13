#!/usr/bin/env node
// Instala (ou remove) os hooks do painel no settings.json do Claude Code.
//
//   node scripts/install-hooks.mjs --url https://painel.empresa --token XYZ [--user ana@empresa] [--scope user|project] [--project /caminho]
//   node scripts/install-hooks.mjs --uninstall [--scope user|project]
//
// scope "user" (padrão) grava em ~/.claude/settings.json e vale para todos os projetos da pessoa.
// scope "project" grava em <projeto>/.claude/settings.json e vale para quem usa o repositório.
// A URL, o token e o nome ficam em ~/.claude-agent-panel/config.json, fora do repositório.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const EVENTS = [
  'SessionStart', 'SessionEnd', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure',
  'SubagentStart', 'SubagentStop', 'TaskCreated', 'TaskCompleted', 'Notification', 'Stop', 'StopFailure',
];
export const MARK = '# claude-code-agent-panel';

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : def;
};
const flag = (name) => args.includes('--' + name);

export function mergeHooks(settings, command) {
  const out = { ...settings, hooks: { ...(settings.hooks || {}) } };
  for (const ev of EVENTS) {
    const groups = (out.hooks[ev] || []).map((g) => ({ ...g, hooks: (g.hooks || []).filter((h) => !String(h.command || '').includes(MARK)) }))
      .filter((g) => g.hooks.length);
    if (command) groups.push({ hooks: [{ type: 'command', command, async: true, timeout: 15 }] });
    if (groups.length) out.hooks[ev] = groups; else delete out.hooks[ev];
  }
  if (!Object.keys(out.hooks).length) delete out.hooks;
  return out;
}

function main() {
  const scope = opt('scope', 'user');
  const projectDir = path.resolve(opt('project', process.cwd()));
  const settingsFile = scope === 'project'
    ? path.join(projectDir, '.claude', 'settings.json')
    : path.join(os.homedir(), '.claude', 'settings.json');

  let settings = {};
  try { settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8')); } catch (e) {
    if (e.code !== 'ENOENT') { console.error(`Não consegui ler ${settingsFile}: ${e.message}`); process.exit(1); }
  }

  if (flag('uninstall')) {
    fs.writeFileSync(settingsFile, JSON.stringify(mergeHooks(settings, null), null, 2) + '\n');
    console.log(`Hooks do painel removidos de ${settingsFile}`);
    return;
  }

  const hook = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'hooks', 'send.mjs');
  const command = `node "${hook}" ${MARK}`;
  fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
  if (fs.existsSync(settingsFile)) fs.copyFileSync(settingsFile, settingsFile + '.bak');
  fs.writeFileSync(settingsFile, JSON.stringify(mergeHooks(settings, command), null, 2) + '\n');

  const cfgDir = path.join(os.homedir(), '.claude-agent-panel');
  const cfgFile = path.join(cfgDir, 'config.json');
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8')); } catch {}
  for (const k of ['url', 'token', 'user', 'capture']) { const v = opt(k); if (v) cfg[k] = v; }
  cfg.url ||= 'http://localhost:4317';
  fs.mkdirSync(cfgDir, { recursive: true });
  fs.writeFileSync(cfgFile, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });

  console.log(`Hooks instalados em ${settingsFile} (cópia anterior em .bak).`);
  console.log(`Configuração em ${cfgFile}: coletor ${cfg.url}, modo ${cfg.capture || 'metadata'}.`);
  console.log('Abra uma nova sessão do Claude Code para os hooks valerem.');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main();
