// @ts-check
'use strict';

const LABELS = Object.freeze(Object.assign(Object.create(null), {
  claude: 'Claude Code', codex: 'Codex', grok: 'Grok Build', antigravity: 'Antigravity', gemini: 'Gemini CLI'
}));
const list = v => (Array.isArray(v) ? v : []);
const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const SETTLE_MS = 20000;
const KEYS = ['waiting', 'clashes', 'highContext', 'failing', 'longDone'];

const formatTokens = n => (n >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M' : n >= 1000 ? Math.round(n / 1000) + 'k' : String(Math.round(n)));
function formatDuration(ms) {
  if (ms >= 3600000) {
    const h = Math.floor(ms / 3600000), m = Math.round((ms % 3600000) / 60000);
    return m === 60 ? `${h + 1} hr` : m > 0 ? `${h} hr ${m} min` : `${h} hr`;
  }
  return ms >= 60000 ? `${Math.round(ms / 60000)} min` : `${Math.max(1, Math.round(ms / 1000))} s`;
}

function createAlerts(options = {}) {
  const now = typeof options.now === 'function' ? options.now : Date.now;
  const before = Object.fromEntries(KEYS.map(k => [k, new Set()]));
  let first = true, settleUntil = 0;

  function next(message, context) {
    if (!message || typeof message !== 'object' || !KEYS.some(k => Array.isArray(message[k]))) return [];
    const settling = now() < settleUntil;
    if (settling) first = true;
    const mine = owners => (list(owners).length ? list(owners).includes(context.own) : !!context.hub);
    const out = [], cur = Object.fromEntries(KEYS.map(k => [k, new Set()]));
    const visit = (bucket, items, pref, idOf, build) => {
      for (const item of list(items)) {
        const id = idOf(item);
        if (!id) continue;
        cur[bucket].add(id);
        if (!first && !before[bucket].has(id) && context[pref] && mine(item.owners)) out.push(build(item));
      }
    };
    const meta = x => ({ key: x.key, agent: text(x.agent, 20), title: text(x.title, 80), folder: text(x.folder, 80) });
    visit('waiting', message.waiting, 'waiting', w => (typeof w?.key === 'string' ? `${w.key}|${Number.isFinite(w.since) ? w.since : ''}` : ''),
      w => ({ kind: 'waiting', ...meta(w), why: w.why === 'permission' ? 'permission' : 'question', tool: text(w.tool, 80) }));
    visit('clashes', message.clashes, 'clash', c => (typeof c?.id === 'string' && list(c.sessions).length === 2 ? c.id : ''),
      c => ({ kind: 'clash', id: c.id, sessions: c.sessions.map(k => text(k, 200)), path: text(c.path, 300) }));
    visit('highContext', message.highContext, 'context', h => (typeof h?.key === 'string' ? h.key : ''), h => {
      const ctx = Number.isFinite(h.context) && h.context > 0 ? Math.round(h.context) : 0;
      const max = Number.isFinite(h.contextMax) && h.contextMax > 0 ? Math.round(h.contextMax) : 0;
      return { kind: 'context', ...meta(h), context: ctx, contextMax: max, pct: Number.isFinite(h.pct) ? Math.round(h.pct) : (ctx && max ? Math.round(ctx * 100 / max) : 0) };
    });
    visit('failing', message.failing, 'failures', f => (typeof f?.key === 'string' ? `${f.key}|${Number.isFinite(f.since) ? f.since : ''}` : ''),
      f => ({ kind: 'failures', ...meta(f), count: Number.isFinite(f.count) && f.count > 0 ? Math.round(f.count) : 0, tool: text(f.tool, 80) }));
    visit('longDone', message.longDone, 'done', d => (typeof d?.key === 'string' ? `${d.key}|${Number.isFinite(d.at) ? d.at : ''}` : ''),
      d => ({ kind: 'done', ...meta(d), durationMs: Number.isFinite(d.durationMs) && d.durationMs >= 0 ? Math.round(d.durationMs) : 0 }));

    for (const k of KEYS) {
      if (settling) for (const id of before[k]) cur[k].add(id);
      before[k] = cur[k];
    }
    first = false;
    return out;
  }
  next.hello = () => { settleUntil = now() + SETTLE_MS; };
  return next;
}

function sentence(a) {
  if (a.kind === 'clash') {
    const [x, y] = a.sessions.map(k => { const i = k.indexOf(':'); return (i > 0 && LABELS[k.slice(0, i)]) || 'An agent'; });
    return `${x === y ? `Two ${x} sessions` : `${x} and ${y}`} both wrote ${a.path || 'one file'}.`;
  }
  const who = (LABELS[a.agent] || 'An agent') + (a.folder ? ` in ${a.folder}` : '') + (a.title ? ` (${a.title})` : '');
  if (a.kind === 'context') {
    const tok = a.context > 0 && a.contextMax > 0 ? ` (${formatTokens(a.context)} of ${formatTokens(a.contextMax)} tokens)` : '';
    return `${who} is using ${a.pct} % of its context${tok}.`;
  }
  if (a.kind === 'failures') {
    const n = a.count || 3;
    return `${who} had ${n} failed tool ${n === 1 ? 'call' : 'calls'} in a row${a.tool ? ` (last: ${a.tool})` : ''}.`;
  }
  if (a.kind === 'done') return a.durationMs > 0 ? `${who} finished after ${formatDuration(a.durationMs)}.` : `${who} finished.`;
  return a.why === 'permission' ? `${who} is waiting for your permission${a.tool ? ` to use ${a.tool}` : ''}.` : `${who} is waiting for your answer.`;
}

module.exports = { createAlerts, sentence, SETTLE_MS };
