#!/usr/bin/env node
// Hook do Claude Code: recebe o evento no stdin, reduz a metadados e envia ao coletor do painel.
// Instalado como hook "command" com async: true, então nunca atrasa o trabalho do agente.
// Se o coletor estiver fora do ar, o evento vai para uma fila local e é reenviado na próxima vez.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { sanitize } from '../lib/sanitize.mjs';
import { usageFromTranscript } from '../lib/usage.mjs';

const HOME_DIR = path.join(os.homedir(), '.claude-agent-panel');
const SPOOL = path.join(HOME_DIR, 'spool.jsonl');
const SPOOL_MAX = 5 * 1024 * 1024;

function loadConfig() {
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(path.join(HOME_DIR, 'config.json'), 'utf8')); } catch {}
  return {
    url: process.env.PANEL_URL || cfg.url || 'http://localhost:4317',
    token: process.env.PANEL_TOKEN || cfg.token || '',
    user: process.env.PANEL_USER || cfg.user || '',
    capture: process.env.PANEL_CAPTURE || cfg.capture || 'metadata',
  };
}

function whoAmI(cfg) {
  if (cfg.user) return cfg.user;
  try {
    const email = execFileSync('git', ['config', '--global', 'user.email'], { encoding: 'utf8', timeout: 1500 }).trim();
    if (email) return email;
  } catch {}
  return os.userInfo().username;
}

// Raiz do git, nome do repositório (pelo remote origin) e branch, sem chamar o git.
export function gitInfo(cwd) {
  let dir = cwd;
  for (let i = 0; i < 40 && dir; i++) {
    const dotgit = path.join(dir, '.git');
    let st;
    try { st = fs.statSync(dotgit); } catch { st = null; }
    if (st) {
      let gitdir = dotgit;
      if (st.isFile()) {
        const m = fs.readFileSync(dotgit, 'utf8').match(/gitdir:\s*(.+)/);
        if (m) gitdir = path.resolve(dir, m[1].trim());
      }
      let common = gitdir;
      try { common = path.resolve(gitdir, fs.readFileSync(path.join(gitdir, 'commondir'), 'utf8').trim()); } catch {}
      let branch;
      try {
        const head = fs.readFileSync(path.join(gitdir, 'HEAD'), 'utf8').trim();
        branch = head.startsWith('ref: ') ? head.replace('ref: refs/heads/', '') : head.slice(0, 8);
      } catch {}
      let repo = path.basename(dir);
      try {
        const conf = fs.readFileSync(path.join(common, 'config'), 'utf8');
        const m = conf.match(/\[remote "origin"\][^[]*?url\s*=\s*(\S+)/);
        if (m) repo = path.basename(m[1]).replace(/\.git$/, '');
        else repo = path.basename(path.dirname(common));
      } catch {}
      return { root: dir, repo, branch };
    }
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return { root: cwd, repo: cwd ? path.basename(cwd) : 'sem-repo', branch: undefined };
}

async function post(cfg, body) {
  const res = await fetch(cfg.url.replace(/\/$/, '') + '/events', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.token}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(4000),
  });
  if (!res.ok) throw new Error(`coletor respondeu ${res.status}`);
}

function spool(events) {
  try {
    fs.mkdirSync(HOME_DIR, { recursive: true });
    let size = 0;
    try { size = fs.statSync(SPOOL).size; } catch {}
    if (size > SPOOL_MAX) return;
    fs.appendFileSync(SPOOL, events.map((e) => JSON.stringify(e)).join('\n') + '\n');
  } catch {}
}

function takeSpool() {
  try {
    const tmp = SPOOL + '.' + process.pid;
    fs.renameSync(SPOOL, tmp);
    const lines = fs.readFileSync(tmp, 'utf8').split('\n').filter(Boolean);
    fs.unlinkSync(tmp);
    return lines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch {
    return [];
  }
}

async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}

export function buildEvent(raw, cfg, user) {
  const g = gitInfo(raw.cwd || process.cwd());
  const e = sanitize(raw, { mode: cfg.capture, root: g.root });
  e._ts = Date.now();
  e.user = user;
  e.repo = g.repo;
  if (g.branch) e.branch = g.branch;
  const ev = raw.hook_event_name;
  if (ev === 'Stop' || ev === 'SessionEnd') {
    const u = usageFromTranscript(raw.transcript_path);
    if (u) e.usage = u;
  }
  if (ev === 'SubagentStop') {
    const u = usageFromTranscript(raw.agent_transcript_path);
    if (u) e.usage = u;
  }
  return e;
}

async function main() {
  const text = await readStdin();
  let raw;
  try { raw = JSON.parse(text); } catch { return; }
  const cfg = loadConfig();
  const event = buildEvent(raw, cfg, whoAmI(cfg));
  const pending = takeSpool().slice(-500);
  const batch = [...pending, event];
  try {
    await post(cfg, batch);
  } catch {
    spool(batch);
  }
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('send.mjs')) {
  main().catch(() => {}).finally(() => process.exit(0));
}
