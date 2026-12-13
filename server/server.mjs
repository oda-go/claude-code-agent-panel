// Coletor e painel: recebe os eventos dos hooks, guarda em SQLite e serve o dashboard.
//   PANEL_TOKEN        token que os hooks enviam (obrigatório em produção)
//   PANEL_VIEW_TOKEN   se definido, o painel pede essa chave para abrir (?key=...)
//   PANEL_PORT         porta (padrão 4317)
//   PANEL_DB           arquivo do banco (padrão ./data/panel.db)
//   PANEL_TZ           fuso para "hoje" e para os dias (padrão America/Sao_Paulo)
//   PANEL_PRICING      arquivo de preços por modelo para estimar custo (opcional)
//   PANEL_RETENTION_DAYS  quantos dias de eventos guardar (padrão 90)

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { timingSafeEqual } from 'node:crypto';
import { Store } from './store.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

const safeEq = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

export function createServer(store, { token = '', viewToken = '' } = {}) {
  const clients = new Set();
  let pending = false;
  const notify = () => {
    if (pending) return;
    pending = true;
    setTimeout(() => {
      pending = false;
      for (const res of clients) res.write('event: changed\ndata: {}\n\n');
    }, 400);
  };

  const send = (res, code, body, type = 'application/json; charset=utf-8') => {
    res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' });
    res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
  };

  const canView = (req, url) => !viewToken || safeEq(url.searchParams.get('key') || req.headers['x-panel-key'] || '', viewToken);

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://local');
    try {
      if (req.method === 'POST' && url.pathname === '/events') {
        const auth = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
        if (token && !safeEq(auth, token)) return send(res, 401, { error: 'token inválido' });
        const chunks = [];
        let size = 0;
        for await (const c of req) {
          size += c.length;
          if (size > 5 * 1024 * 1024) return send(res, 413, { error: 'muito grande' });
          chunks.push(c);
        }
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '[]');
        const list = Array.isArray(body) ? body : [body];
        let n = 0;
        for (const e of list.slice(0, 2000)) if (e && typeof e === 'object' && store.ingest(e)) n++;
        if (n) notify();
        return send(res, 200, { ok: true, received: n });
      }
      if (req.method === 'GET' && url.pathname === '/health') return send(res, 200, { ok: true });
      if (req.method === 'GET' && url.pathname.startsWith('/api/')) {
        if (!canView(req, url)) return send(res, 401, { error: 'chave do painel inválida' });
        if (url.pathname === '/api/state') return send(res, 200, store.state());
        if (url.pathname === '/api/metrics') {
          const days = Math.min(Math.max(parseInt(url.searchParams.get('days') || '14', 10) || 14, 1), 90);
          return send(res, 200, store.metrics(days));
        }
        if (url.pathname === '/api/stream') {
          res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
          res.write('retry: 3000\n\n');
          clients.add(res);
          const ping = setInterval(() => res.write(': ping\n\n'), 25000);
          req.on('close', () => { clearInterval(ping); clients.delete(res); });
          return;
        }
        return send(res, 404, { error: 'não encontrado' });
      }
      if (req.method === 'GET') {
        const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
        const file = path.join(PUBLIC, path.normalize(rel));
        if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, 'não encontrado', 'text/plain');
        return send(res, 200, fs.readFileSync(file), TYPES[path.extname(file)] || 'application/octet-stream');
      }
      return send(res, 405, { error: 'método não permitido' });
    } catch (err) {
      return send(res, 400, { error: String(err.message || err) });
    }
  });
  server.on('close', () => { for (const r of clients) r.end(); });
  return server;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const dbFile = process.env.PANEL_DB || path.join(ROOT, 'data', 'panel.db');
  fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  let pricing = null;
  if (process.env.PANEL_PRICING) pricing = JSON.parse(fs.readFileSync(process.env.PANEL_PRICING, 'utf8'));
  const store = new Store(dbFile, { tz: process.env.PANEL_TZ || 'America/Sao_Paulo', pricing });
  const retention = parseInt(process.env.PANEL_RETENTION_DAYS || '90', 10);
  store.prune(retention);
  setInterval(() => store.prune(retention), 6 * 3600_000).unref();
  const token = process.env.PANEL_TOKEN || '';
  if (!token) console.warn('Aviso: PANEL_TOKEN vazio, qualquer um na rede pode enviar eventos.');
  const port = parseInt(process.env.PANEL_PORT || '4317', 10);
  createServer(store, { token, viewToken: process.env.PANEL_VIEW_TOKEN || '' })
    .listen(port, () => console.log(`Painel dos agentes em http://localhost:${port}`));
}
