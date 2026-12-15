// @ts-check
'use strict';
/**
 * The editor's opt-in alerts: an agent waiting for its owner (permission or question), two sessions that wrote
 * one file, an agent nearing its context limit, repeated failed tool/MCP calls, and a long turn finishing.
 * The hub lists all five in each `workspaces` message (lib/hub-core.js); this decides what one window tells.
 * Each alert is told by one window: one whose workspace owns the session, or, for a session in a folder no
 * window has open, the window that runs the hub. Nothing already active when the window first hears from the
 * hub is told: a reload does not repeat what was told before it.
 */

const LABELS = Object.freeze(Object.assign(Object.create(null), {
  claude: 'Claude Code', codex: 'Codex', grok: 'Grok Build', antigravity: 'Antigravity', gemini: 'Gemini CLI'
}));
const list = value => (Array.isArray(value) ? value : []);
const text = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');

// A new hub (the old one's window closed, or it handed over) rebuilds its sessions from their records over a few
// discovery rounds: what it lists in that time is what was there already, and is not told again.
const SETTLE_MS = 20000;

function formatTokens(n) {
  if (n >= 1000000) return (n / 1000000).toFixed(1).replace(/\.0$/, '') + 'M';
  if (n >= 1000) return Math.round(n / 1000) + 'k';
  return String(Math.round(n));
}

function formatDuration(ms) {
  if (ms >= 3600000) {
    const hours = Math.floor(ms / 3600000);
    const mins = Math.round((ms % 3600000) / 60000);
    if (mins === 60) return (hours + 1) + ' hr';
    return mins > 0 ? hours + ' hr ' + mins + ' min' : hours + ' hr';
  }
  if (ms >= 60000) return Math.round(ms / 60000) + ' min';
  return Math.max(1, Math.round(ms / 1000)) + ' s';
}

function createAlerts(options = {}) {
  const now = typeof options.now === 'function' ? options.now : Date.now;
  let waitingBefore = new Set(), clashesBefore = new Set();
  let highContextBefore = new Set(), failingBefore = new Set(), longDoneBefore = new Set();
  let first = true, settleUntil = 0;
  /**
   * The alerts a `workspaces` message brings this window.
   *   context.own       this window's workspace key
   *   context.hub       true when this window runs the hub
   *   context.waiting   the owner wants waiting agents told
   *   context.clash     the owner wants clashes told
   *   context.context   the owner wants high context usage told (default false)
   *   context.failures  the owner wants repeated tool/MCP failures told (default false)
   *   context.done      the owner wants long finished turns told (default false)
   */
  function next(message, context) {
    const hasAlerts = !!message && typeof message === 'object' && (
      Array.isArray(message.waiting) || Array.isArray(message.clashes) || Array.isArray(message.highContext) ||
      Array.isArray(message.failing) || Array.isArray(message.longDone)
    );
    if (!hasAlerts) return [];
    const settling = now() < settleUntil;
    if (settling) first = true;                       // this message only adds to what was there
    const mine = owners => (list(owners).length ? list(owners).includes(context.own) : !!context.hub);
    const out = [], waitingNow = new Set(), clashesNow = new Set();
    const highContextNow = new Set(), failingNow = new Set(), longDoneNow = new Set();
    for (const w of list(message.waiting)) {
      if (!w || typeof w.key !== 'string') continue;
      const id = w.key + '|' + (Number.isFinite(w.since) ? w.since : '');
      waitingNow.add(id);
      if (first || waitingBefore.has(id) || !context.waiting || !mine(w.owners)) continue;
      out.push({ kind: 'waiting', key: w.key, agent: text(w.agent, 20), why: w.why === 'permission' ? 'permission' : 'question',
        tool: text(w.tool, 80), title: text(w.title, 80), folder: text(w.folder, 80) });
    }
    for (const c of list(message.clashes)) {
      if (!c || typeof c.id !== 'string' || list(c.sessions).length !== 2) continue;
      clashesNow.add(c.id);
      if (first || clashesBefore.has(c.id) || !context.clash || !mine(c.owners)) continue;
      out.push({ kind: 'clash', id: c.id, sessions: c.sessions.map(k => text(k, 200)), path: text(c.path, 300) });
    }
    for (const h of list(message.highContext)) {
      if (!h || typeof h.key !== 'string') continue;
      const id = h.key;
      highContextNow.add(id);
      if (first || highContextBefore.has(id) || !context.context || !mine(h.owners)) continue;
      const ctx = Number.isFinite(h.context) && h.context > 0 ? Math.round(h.context) : 0;
      const max = Number.isFinite(h.contextMax) && h.contextMax > 0 ? Math.round(h.contextMax) : 0;
      const pct = Number.isFinite(h.pct) ? Math.round(h.pct) : (ctx && max ? Math.round(ctx * 100 / max) : 0);
      out.push({ kind: 'context', key: h.key, agent: text(h.agent, 20), context: ctx, contextMax: max, pct,
        title: text(h.title, 80), folder: text(h.folder, 80) });
    }
    for (const f of list(message.failing)) {
      if (!f || typeof f.key !== 'string') continue;
      const id = f.key + '|' + (Number.isFinite(f.since) ? f.since : '');
      failingNow.add(id);
      if (first || failingBefore.has(id) || !context.failures || !mine(f.owners)) continue;
      const count = Number.isFinite(f.count) && f.count > 0 ? Math.round(f.count) : 0;
      out.push({ kind: 'failures', key: f.key, agent: text(f.agent, 20), count, tool: text(f.tool, 80),
        title: text(f.title, 80), folder: text(f.folder, 80) });
    }
    for (const d of list(message.longDone)) {
      if (!d || typeof d.key !== 'string') continue;
      const id = d.key + '|' + (Number.isFinite(d.at) ? d.at : '');
      longDoneNow.add(id);
      if (first || longDoneBefore.has(id) || !context.done || !mine(d.owners)) continue;
      const durationMs = Number.isFinite(d.durationMs) && d.durationMs >= 0 ? Math.round(d.durationMs) : 0;
      out.push({ kind: 'done', key: d.key, agent: text(d.agent, 20), durationMs,
        title: text(d.title, 80), folder: text(d.folder, 80) });
    }
    // While settling, what was there before is kept too: a session the new hub has not found again yet is not new when it does.
    if (settling) {
      for (const id of waitingBefore) waitingNow.add(id);
      for (const id of clashesBefore) clashesNow.add(id);
      for (const id of highContextBefore) highContextNow.add(id);
      for (const id of failingBefore) failingNow.add(id);
      for (const id of longDoneBefore) longDoneNow.add(id);
    }
    waitingBefore = waitingNow;
    // A clash or high-context condition stays told while the hub still lists it; one that comes back after it left is told again.
    clashesBefore = clashesNow;
    highContextBefore = highContextNow;
    failingBefore = failingNow;
    longDoneBefore = longDoneNow;
    first = false;
    return out;
  }
  /** A hello from a hub, the first or a new one: for SETTLE_MS, what it lists is taken as already there. */
  next.hello = () => { settleUntil = now() + SETTLE_MS; };
  return next;
}

/** The sentence a notification shows. */
function sentence(alert) {
  if (alert.kind === 'clash') {
    const [a, b] = alert.sessions.map(key => { const cut = key.indexOf(':'); return (cut > 0 && LABELS[key.slice(0, cut)]) || 'An agent'; });
    return (a === b ? 'Two ' + a + ' sessions' : a + ' and ' + b) + ' both wrote ' + (alert.path || 'one file') + '.';
  }
  const who = (LABELS[alert.agent] || 'An agent') + (alert.folder ? ' in ' + alert.folder : '') + (alert.title ? ' (' + alert.title + ')' : '');
  if (alert.kind === 'context') {
    const tokens = alert.context > 0 && alert.contextMax > 0
      ? ' (' + formatTokens(alert.context) + ' of ' + formatTokens(alert.contextMax) + ' tokens)'
      : '';
    return who + ' is using ' + alert.pct + ' % of its context' + tokens + '.';
  }
  if (alert.kind === 'failures') {
    const n = alert.count || 3;
    return who + ' had ' + n + ' failed tool ' + (n === 1 ? 'call' : 'calls') + ' in a row' + (alert.tool ? ' (last: ' + alert.tool + ')' : '') + '.';
  }
  if (alert.kind === 'done') {
    return alert.durationMs > 0 ? who + ' finished after ' + formatDuration(alert.durationMs) + '.' : who + ' finished.';
  }
  return alert.why === 'permission'
    ? who + ' is waiting for your permission' + (alert.tool ? ' to use ' + alert.tool : '') + '.'
    : who + ' is waiting for your answer.';
}

module.exports = { createAlerts, sentence, SETTLE_MS };
