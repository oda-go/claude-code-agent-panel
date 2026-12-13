// Soma o uso de tokens de um transcript (.jsonl) do Claude Code, por modelo.
// Cada mensagem do assistente traz message.usage; a mesma mensagem pode aparecer
// em várias linhas (streaming), então contamos cada message.id uma vez só.

import fs from 'node:fs';

export function usageFromLines(lines) {
  const seen = new Set();
  const byModel = {};
  for (const line of lines) {
    if (!line || line[0] !== '{') continue;
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    const m = d && d.message;
    if (!m || typeof m !== 'object' || !m.usage) continue;
    if (d.type && d.type !== 'assistant') continue;
    const id = m.id || d.uuid;
    if (id) {
      if (seen.has(id)) continue;
      seen.add(id);
    }
    const u = m.usage;
    const model = m.model || 'desconhecido';
    if (model === '<synthetic>') continue;
    const t = (byModel[model] ||= { input: 0, output: 0, cache_create: 0, cache_read: 0, messages: 0 });
    t.input += u.input_tokens || 0;
    t.output += u.output_tokens || 0;
    t.cache_create += u.cache_creation_input_tokens || 0;
    t.cache_read += u.cache_read_input_tokens || 0;
    t.messages += 1;
  }
  return byModel;
}

export function usageFromTranscript(file, maxBytes = 50 * 1024 * 1024) {
  if (!file) return null;
  const p = file.startsWith('~') ? file.replace('~', process.env.HOME || '') : file;
  try {
    const st = fs.statSync(p);
    if (!st.isFile() || st.size > maxBytes) return null;
    return usageFromLines(fs.readFileSync(p, 'utf8').split('\n'));
  } catch {
    return null;
  }
}
