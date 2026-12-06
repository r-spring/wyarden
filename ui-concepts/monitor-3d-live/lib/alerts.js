'use strict';
/**
 * The editor's alerts: an agent that starts waiting for its owner (a permission or a question), and two sessions
 * that wrote one file. The hub lists both in each `workspaces` message (lib/hub-core.js); this decides what one
 * window tells. Each alert is told by one window: one whose workspace owns the session, or, for a session in a
 * folder no window has open, the window that runs the hub. Nothing already waiting, or already clashing, when the
 * window first hears from the hub is told: a reload does not repeat what was told before it.
 */

const LABELS = { claude: 'Claude Code', codex: 'Codex', grok: 'Grok Build', antigravity: 'Antigravity' };
const list = value => (Array.isArray(value) ? value : []);
const text = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');

function createAlerts() {
  let waitingBefore = new Set(), clashesBefore = new Set(), first = true;
  /**
   * The alerts a `workspaces` message brings this window.
   *   context.own      this window's workspace key
   *   context.hub      true when this window runs the hub
   *   context.waiting  the owner wants waiting agents told
   *   context.clash    the owner wants clashes told
   * Returns [{ kind: 'waiting', key, agent, why, tool, title, folder } | { kind: 'clash', id, sessions, path }].
   */
  return function next(message, context) {
    if (!message || typeof message !== 'object' || !Array.isArray(message.waiting)) return [];
    const mine = owners => (list(owners).length ? list(owners).includes(context.own) : !!context.hub);
    const out = [], waitingNow = new Set(), clashesNow = new Set();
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
    waitingBefore = waitingNow;
    // A clash stays told while the hub still lists it; one that comes back after it left is told again.
    clashesBefore = clashesNow;
    first = false;
    return out;
  };
}

/** The sentence a notification shows. */
function sentence(alert) {
  if (alert.kind === 'clash') {
    const [a, b] = alert.sessions.map(key => LABELS[key.slice(0, key.indexOf(':'))] || 'An agent');
    return (a === b ? 'Two ' + a + ' sessions' : a + ' and ' + b) + ' both wrote ' + (alert.path || 'one file') + '.';
  }
  const who = (LABELS[alert.agent] || 'An agent') + (alert.folder ? ' in ' + alert.folder : '') + (alert.title ? ' (' + alert.title + ')' : '');
  return alert.why === 'permission'
    ? who + ' is waiting for your permission' + (alert.tool ? ' to use ' + alert.tool : '') + '.'
    : who + ' is waiting for your answer.';
}

module.exports = { createAlerts, sentence };
