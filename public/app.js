// Painel dos agentes: busca o estado no coletor e redesenha ao receber eventos (SSE).
(() => {
  const params = new URLSearchParams(location.search);
  const key = params.get('key') || localStorage.getItem('panelKey') || '';
  if (params.get('key')) localStorage.setItem('panelKey', key);
  const q = (p) => p + (key ? (p.includes('?') ? '&' : '?') + 'key=' + encodeURIComponent(key) : '');
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1).replace('.', ',') + ' mi' : n >= 1e4 ? Math.round(n / 1e3) + ' mil' : Number(n || 0).toLocaleString('pt-BR'));
  const hhmm = (ts) => new Date(ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  const ago = (ts) => {
    const s = Math.max(0, (Date.now() - ts) / 1000);
    if (s < 60) return 'agora';
    if (s < 3600) return `há ${Math.floor(s / 60)} min`;
    return `há ${Math.floor(s / 3600)} h`;
  };
  const dur = (ms) => (ms < 60000 ? Math.round(ms / 1000) + ' s' : (ms / 60000).toFixed(1).replace('.', ',') + ' min');
  const short = (u) => String(u || '?').split('@')[0];
  const initials = (u) => short(u).split(/[._\-\s]+/).filter(Boolean).slice(0, 2).map((p) => p[0].toUpperCase()).join('') || '?';
  const STATUS = { trabalhando: 'Trabalhando', aguardando: 'Aguardando você', ocioso: 'Ocioso', erro: 'Com erro', inativa: 'Inativa', encerrada: 'Encerrada' };

  let tab = 'live';
  let days = 14;

  document.querySelectorAll('.tab').forEach((b) => b.addEventListener('click', () => {
    tab = b.dataset.tab;
    document.querySelectorAll('.tab').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-selected', x === b); });
    $('live').hidden = tab !== 'live';
    $('metrics').hidden = tab !== 'metrics';
    refresh();
  }));
  document.querySelectorAll('.chip').forEach((b) => b.addEventListener('click', () => {
    days = Number(b.dataset.days);
    document.querySelectorAll('.chip').forEach((x) => x.classList.toggle('on', x === b));
    loadMetrics();
  }));

  const kpi = (v, l, cls = '') => `<div class="kpi ${cls}"><div class="v">${v}</div><div class="l">${esc(l)}</div></div>`;

  function renderLive(s) {
    const k = s.kpis;
    $('kpis').innerHTML = [
      kpi(k.live, 'agentes trabalhando agora'),
      kpi(k.waiting, 'aguardando alguém', k.waiting ? 'warn' : ''),
      kpi(k.sessions || 0, 'sessões hoje'),
      kpi(k.users || 0, 'pessoas usando hoje'),
      kpi(k.prompts || 0, 'pedidos hoje'),
      kpi(fmt(k.tokens || 0), 'tokens hoje'),
    ].join('');

    const active = s.sessions.filter((x) => x.status !== 'encerrada');
    const rooms = {};
    for (const x of active) (rooms[x.repo || 'sem repositório'] ||= []).push(x);
    const order = { trabalhando: 0, aguardando: 1, erro: 2, ocioso: 3, inativa: 4 };
    $('map').innerHTML = Object.keys(rooms).length ? Object.entries(rooms)
      .sort((a, b) => b[1].length - a[1].length)
      .map(([repo, list]) => {
        list.sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9));
        const working = list.filter((x) => x.status === 'trabalhando').length;
        return `<div class="room"><div class="room-h"><b>${esc(repo)}</b><span>${list.length} sessão(ões) · ${working} trabalhando</span></div>
          <div class="desks">${list.map(desk).join('')}</div></div>`;
      }).join('') : '<div class="empty">Nenhuma sessão ativa nas últimas 24 horas.</div>';

    $('feed').innerHTML = s.feed.map((e) => `<li><time>${hhmm(e.ts)}</time><div>
      <div class="${e.ok === 0 || /falhou|erro/i.test(e.label) ? 'bad' : ''}">${esc(e.label)}</div>
      <div class="who">${esc(short(e.user))} · ${esc(e.repo || '')}${e.agent_type ? ' · ' + esc(e.agent_type) : ''}</div></div></li>`).join('')
      || '<li class="empty">Sem atividade ainda.</li>';

    const cols = [['trabalhando', 'Trabalhando'], ['aguardando', 'Aguardando você'], ['ocioso', 'Ocioso'], ['encerrada', 'Encerradas (24h)']];
    $('board').innerHTML = cols.map(([st, title]) => {
      const list = s.sessions.filter((x) => (st === 'ocioso' ? ['ocioso', 'inativa', 'erro'].includes(x.status) : x.status === st));
      return `<div class="col"><h3><span>${title}</span><span>${list.length}</span></h3>${list.slice(0, 30).map(card).join('')}</div>`;
    }).join('');
  }

  function desk(x) {
    const running = x.agents.filter((a) => a.status === 'trabalhando');
    const done = x.agents.filter((a) => a.status !== 'trabalhando').slice(-4);
    const minions = [...running, ...done].map((a) =>
      `<span class="minion ${a.status !== 'trabalhando' ? 'done' : ''}" title="${esc(a.agent_type)}${a.description ? ': ' + esc(a.description) : ''}${a.current ? ' · ' + esc(a.current) : ''}">${esc((a.agent_type || '?')[0].toUpperCase())}</span>`).join('');
    const now = running.length && running[0].current ? `${running[0].agent_type}: ${running[0].current}` : x.current || STATUS[x.status];
    return `<div class="desk st-${x.status}" title="${esc(x.user)} · ${esc(STATUS[x.status])}">
      <div class="bubble">${esc(now)}</div>
      <div class="station"><div class="monitor"><div class="screen"></div></div><div class="table"></div>
        <div class="avatar">${esc(initials(x.user))}</div>${x.status === 'aguardando' ? '<div class="alert">!</div>' : ''}</div>
      <div class="name">${esc(short(x.user))}</div>
      <div class="sub">${esc(x.branch || '')}${x.branch ? ' · ' : ''}${ago(x.last_seen)}</div>
      <div class="minions">${minions}</div></div>`;
  }

  function card(x) {
    const todos = x.tasks || [];
    const doneN = todos.filter((t) => t.status === 'completed').length;
    const doing = todos.find((t) => t.status === 'in_progress');
    const pending = todos.filter((t) => t.status === 'pending').slice(0, 2);
    const tokens = (x.tokens?.input || 0) + (x.tokens?.output || 0);
    const kinds = [...new Set(x.agents.map((a) => a.agent_type))];
    return `<div class="card st-${x.status}">
      <div class="t">${esc(x.title || short(x.user))}</div>
      <div class="m">${esc(short(x.user))} · ${esc(x.repo || '')}${x.branch ? ' / ' + esc(x.branch) : ''} · ${ago(x.last_seen)}</div>
      ${x.status !== 'encerrada' && x.current ? `<div class="now">${esc(x.current)}</div>` : ''}
      ${todos.length ? `<div class="prog"><i style="width:${Math.round((doneN / todos.length) * 100)}%"></i></div>
        <div class="m">${doneN} de ${todos.length} tarefas</div>
        ${doing ? `<div class="todo doing">▸ ${esc(doing.subject)}</div>` : ''}
        ${pending.map((t) => `<div class="todo">○ ${esc(t.subject)}</div>`).join('')}` : ''}
      <div class="tags"><span class="tag">${x.prompts} pedido(s)</span><span class="tag">${x.tools} ferramentas</span>
        ${x.failures ? `<span class="tag">${x.failures} falha(s)</span>` : ''}${tokens ? `<span class="tag">${fmt(tokens)} tokens</span>` : ''}
        ${kinds.map((k) => `<span class="tag">${esc(k)}</span>`).join('')}</div></div>`;
  }

  function barChart(rows, series, { h = 220 } = {}) {
    const w = 640, pad = { l: 40, r: 10, t: 10, b: 28 };
    const max = Math.max(1, ...rows.flatMap((r) => series.map((s) => r[s.key] || 0)));
    const nice = Math.pow(10, Math.floor(Math.log10(max)));
    const top = Math.ceil(max / nice) * nice;
    const iw = w - pad.l - pad.r, ih = h - pad.t - pad.b;
    const gw = iw / rows.length, bw = Math.max(2, (gw * 0.7) / series.length);
    let out = '';
    for (let i = 0; i <= 4; i++) {
      const y = pad.t + ih - (ih * i) / 4;
      out += `<line x1="${pad.l}" x2="${w - pad.r}" y1="${y}" y2="${y}" stroke="#E4E6F0"/>` +
        `<text x="${pad.l - 6}" y="${y + 4}" text-anchor="end" font-size="11" fill="#5B6080">${fmt((top * i) / 4)}</text>`;
    }
    rows.forEach((r, i) => {
      series.forEach((s, j) => {
        const v = r[s.key] || 0, bh = (ih * v) / top;
        const x = pad.l + i * gw + gw * 0.15 + j * bw;
        out += `<rect x="${x}" y="${pad.t + ih - bh}" width="${bw - 1}" height="${bh}" rx="2" fill="${s.color}"><title>${esc(r.day)}: ${fmt(v)} ${esc(s.label)}</title></rect>`;
      });
      if (rows.length <= 16 || i % Math.ceil(rows.length / 10) === 0) {
        out += `<text x="${pad.l + i * gw + gw / 2}" y="${h - 8}" text-anchor="middle" font-size="11" fill="#5B6080">${r.day.slice(8)}/${r.day.slice(5, 7)}</text>`;
      }
    });
    return `<svg viewBox="0 0 ${w} ${h}" role="img">${out}</svg><div class="legend">${series.map((s) => `<span><i style="background:${s.color}"></i>${esc(s.label)}</span>`).join('')}</div>`;
  }

  const bars = (rows, label, value) => {
    const max = Math.max(1, ...rows.map(value));
    return rows.length ? rows.map((r) => `<div class="bar"><span title="${esc(label(r))}">${esc(label(r))}</span>
      <span class="track"><i style="width:${(value(r) / max) * 100}%"></i></span><b>${fmt(value(r))}</b></div>`).join('')
      : '<div class="empty">Sem dados no período.</div>';
  };

  const table = (cols, rows) => rows.length ? `<table><thead><tr>${cols.map((c) => `<th class="${c.n ? 'n' : ''}">${c.h}</th>`).join('')}</tr></thead>
    <tbody>${rows.map((r) => `<tr>${cols.map((c) => `<td class="${c.n ? 'n' : ''}">${c.f(r)}</td>`).join('')}</tr>`).join('')}</tbody></table>`
    : '<div class="empty">Sem dados no período.</div>';

  function renderMetrics(m) {
    const sum = (k) => m.daily.reduce((a, r) => a + (r[k] || 0), 0);
    const prompts = sum('prompts'), tools = sum('tools'), fails = sum('failures');
    $('mkpis').innerHTML = [
      kpi(fmt(prompts), 'pedidos aos agentes'),
      kpi(fmt(m.people.length), 'pessoas usando'),
      kpi(m.turns.count ? dur(m.turns.median_ms) : '–', 'tempo mediano por pedido'),
      kpi(m.turns.count ? m.turns.median_tools : '–', 'ferramentas por pedido (mediana)'),
      kpi(tools ? ((fails / tools) * 100).toFixed(1).replace('.', ',') + '%' : '–', 'ferramentas que falharam'),
      kpi(fmt(sum('subagents')), 'subagentes acionados'),
      kpi(fmt(sum('tokens')), 'tokens'),
      kpi(m.total_cost != null ? 'US$ ' + m.total_cost.toFixed(2).replace('.', ',') : '–', 'custo estimado'),
      kpi(fmt(m.permission_waits), 'pedidos de permissão', m.permission_waits ? 'warn' : ''),
    ].join('');
    $('chDaily').innerHTML = barChart(m.daily, [
      { key: 'prompts', label: 'pedidos', color: '#1A0DEA' }, { key: 'sessions', label: 'sessões', color: '#5CDDFF' }]);
    $('chTokens').innerHTML = barChart(m.daily, [{ key: 'tokens', label: 'tokens (entrada + saída)', color: '#F07C2E' }]);
    $('bSkills').innerHTML = bars(m.skills, (r) => r.skill || '—', (r) => r.n);
    $('bAgents').innerHTML = bars(m.subagents, (r) => r.agent_type || '—', (r) => r.n);
    $('bRepos').innerHTML = bars(m.repos, (r) => r.repo || '—', (r) => r.prompts);
    $('tPeople').innerHTML = table([
      { h: 'Pessoa', f: (r) => esc(short(r.user)) }, { h: 'Dias ativos', n: 1, f: (r) => r.active_days },
      { h: 'Sessões', n: 1, f: (r) => r.sessions }, { h: 'Pedidos', n: 1, f: (r) => r.prompts },
      { h: 'Ferramentas', n: 1, f: (r) => fmt(r.tools) }, { h: 'Tokens', n: 1, f: (r) => fmt(r.tokens) }], m.people);
    $('tTools').innerHTML = table([
      { h: 'Ferramenta', f: (r) => esc(r.tool) }, { h: 'Usos', n: 1, f: (r) => fmt(r.n) },
      { h: 'Falhas', n: 1, f: (r) => (r.n ? ((r.failures / r.n) * 100).toFixed(1).replace('.', ',') + '%' : '–') },
      { h: 'Tempo médio', n: 1, f: (r) => (r.avg_ms ? dur(r.avg_ms) : '–') }], m.tools);
    $('tModels').innerHTML = table([
      { h: 'Modelo', f: (r) => esc(r.model) }, { h: 'Mensagens', n: 1, f: (r) => fmt(r.messages) },
      { h: 'Entrada', n: 1, f: (r) => fmt(r.input) }, { h: 'Saída', n: 1, f: (r) => fmt(r.output) },
      { h: 'Cache lido', n: 1, f: (r) => fmt(r.cache_read) },
      { h: 'Custo estimado', n: 1, f: (r) => (r.cost != null ? 'US$ ' + r.cost.toFixed(2).replace('.', ',') : '–') }], m.models);
    $('costHint').textContent = m.total_cost == null ? 'Custo aparece quando o coletor tem uma tabela de preços (PANEL_PRICING).' : '';
  }

  async function get(p) {
    const r = await fetch(q(p));
    if (r.status === 401) throw new Error('chave');
    return r.json();
  }
  async function loadLive() { renderLive(await get('/api/state')); }
  async function loadMetrics() { renderMetrics(await get('/api/metrics?days=' + days)); }
  async function refresh() {
    try {
      await (tab === 'live' ? loadLive() : loadMetrics());
    } catch (e) {
      if (e.message === 'chave') {
        const k = prompt('Chave do painel');
        if (k) { localStorage.setItem('panelKey', k); location.reload(); }
      }
    }
  }

  function connect() {
    const es = new EventSource(q('/api/stream'));
    es.onopen = () => { $('conn').classList.add('ok'); $('connText').textContent = 'ao vivo'; };
    es.onerror = () => { $('conn').classList.remove('ok'); $('connText').textContent = 'reconectando…'; };
    es.addEventListener('changed', () => { if (tab === 'live') loadLive().catch(() => {}); });
  }

  refresh();
  connect();
  setInterval(refresh, 30000);
})();
