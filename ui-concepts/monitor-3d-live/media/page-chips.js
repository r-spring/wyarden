/* Wyarden 3D monitor, the page: the workspace chips. A chip for each open editor window's workspace, one for all of
 * them, and one for the sessions in folders that no window has open. A chip asks the host for a scope and nothing
 * else; the scene changes when the hub's next snapshot comes.
 *
 * Split from page.js, which calls MonitorPageChips once, where this section stood, with P, what the page's parts share;
 * it gives back what the page calls. Nothing here runs before that call.
 */
window.MonitorPageChips = function (P) {
  'use strict';
  const { el, plural, setText, state, feed, chips, ELSEWHERE } = P;
  const SWITCH_MS = 10000;          // how long a chip says "switching…" when the hub does not answer

  /* ---------- workspace chips: a filter on what is shown, chosen by the hub's next snapshot ---------- */

  /* A chip stands for one open editor window's workspace (0.1.1); a 0.1.0 hub listed one per folder.
     Every field the 0.1.1 hub added (folders, total, totalNeeds, own, watching) may be missing. */
  const chipOf = new Map();     // scope -> { button, count, needs, note }
  const countOrNull = value => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null);
  function workspaceList() {
    const m = state.workspaces, here = new Set(m && Array.isArray(m.here) ? m.here : []);
    const own = m && typeof m.own === 'string' ? m.own : '';
    // This window's own workspace: `own` alone when the hub names it (0.1.1); else `here`, which is what a 0.1.0 hub needs.
    const mine = key => (own ? key === own : here.has(key));
    const list = m ? m.list.filter(w => w && typeof w.key === 'string' && w.key) : [];
    const name = w => (typeof w.name === 'string' && w.name ? w.name : w.key);
    return list.slice().sort((a, b) => (mine(b.key) - mine(a.key)) || name(a).localeCompare(name(b), undefined, { sensitivity: 'base' }) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
      .map(w => ({ key: w.key, name: name(w), here: mine(w.key), sessions: Number(w.sessions) || 0, needs: Number(w.needs) || 0, windows: Number(w.windows) || 0,
        apps: Array.isArray(w.apps) ? w.apps.filter(a => typeof a === 'string' && a) : [], folders: Array.isArray(w.folders) ? w.folders.filter(f => typeof f === 'string' && f) : [] }));
  }
  /** The hover text: the full name; the folders when they say more than the name; the editors that have it open. */
  function chipTitle(w) {
    if (w.key === 'all') return 'Every live session, each counted once';
    if (w.key === ELSEWHERE) return 'Sessions that work in a folder no editor window has open';
    const lines = [w.name];
    if (w.folders.length > 1 || (w.folders.length === 1 && w.folders[0] !== w.name)) lines.push('Folders: ' + w.folders.join(', ') + '.');
    lines.push('Open in ' + (w.apps.length ? w.apps.join(', ') : 'a window') + (w.here ? ' (this window).' : '.'));
    return lines.join('\n');
  }
  function renderChips() {
    const list = workspaceList(), m = state.workspaces || {};
    // A session can belong to two windows, so the hub's own totals win over the sums when it sends them.
    const total = countOrNull(m.total), totalNeeds = countOrNull(m.totalNeeds);
    const all = { key: 'all', name: 'All', here: false, apps: [], folders: [], windows: 0,
      sessions: total !== null ? total : list.reduce((s, w) => s + w.sessions, 0), needs: totalNeeds !== null ? totalNeeds : list.reduce((s, w) => s + w.needs, 0) };
    const entries = [all].concat(list);
    // The sessions no window owns (a hub of 0.6.9 shows them): a chip of their own, last, while there is one or it is the scope shown.
    const elsewhere = m.elsewhere && typeof m.elsewhere === 'object' ? { sessions: countOrNull(m.elsewhere.sessions) || 0, needs: countOrNull(m.elsewhere.needs) || 0 } : null;
    if (elsewhere && (elsewhere.sessions > 0 || m.scope === ELSEWHERE)) {
      entries.push({ key: ELSEWHERE, name: 'Other folders', here: false, apps: [], folders: [], windows: 0, sessions: elsewhere.sessions, needs: elsewhere.needs });
    }
    // Rebuilt only when the chips themselves change (key, name, order), so a count, a hover text or
    // `watching` that moves never takes the focus away.
    const signature = JSON.stringify(entries.map(w => [w.key, w.name, w.here]));
    if (signature !== state.chipsSignature) {
      const focused = chips.contains(document.activeElement) ? document.activeElement.dataset.scope : undefined;
      state.chipsSignature = signature; chipOf.clear();
      const buttons = entries.map(w => {
        const button = el('button', 'chip'); button.type = 'button'; button.dataset.scope = w.key;
        const name = el('span', 'chip-name', w.name), count = el('span', 'chip-count'), needs = el('span', 'chip-needs'), note = el('span', 'chip-note');
        button.append(name, count, needs, note);
        button.addEventListener('click', () => chooseScope(w.key));
        chipOf.set(w.key, { button, count, needs, note });
        return button;
      });
      chips.replaceChildren(...buttons);
      if (focused && chipOf.has(focused)) chipOf.get(focused).button.focus();
    }
    const shown = state.workspaces && typeof state.workspaces.scope === 'string' ? state.workspaces.scope : state.scope;
    for (const w of entries) {
      const chip = chipOf.get(w.key), known = !!state.workspaces;
      setText(chip.count, known ? String(w.sessions) : '');
      chip.count.hidden = !known;
      setText(chip.needs, w.needs ? '▲ ' + (w.needs === 1 ? 'needs you' : w.needs + ' need you') : '');
      chip.needs.hidden = !w.needs;
      const switching = state.pending === w.key;
      setText(chip.note, switching ? 'switching…' : '');
      chip.note.hidden = !switching;
      chip.button.setAttribute('aria-pressed', String(shown === w.key));
      if (switching) chip.button.setAttribute('aria-busy', 'true'); else chip.button.removeAttribute('aria-busy');
      const label = w.name + (known ? ', ' + plural(w.sessions, 'live session', 'live sessions') : '') + (w.needs ? ', ' + w.needs + ' waiting for you' : '') + (switching ? ', switching' : '');
      if (chip.button.getAttribute('aria-label') !== label) chip.button.setAttribute('aria-label', label);
      const title = chipTitle(w);
      if (chip.button.title !== title) chip.button.title = title;
    }
    rovingTabs();
    renderEnvBadge();
  }
  /* Subtle pill beside the workspace chips when the extension runs on a remote host (WSL, SSH, Container, etc.).
     Omitted completely on local windows so the bar stays unchanged. */
  let envBadge = null;
  function renderEnvBadge() {
    const raw = state.hub && state.hub.hostEnv && typeof state.hub.hostEnv.label === 'string' ? state.hub.hostEnv.label.trim() : '';
    const label = raw.slice(0, 40);
    if (!label) {
      if (envBadge) { envBadge.remove(); envBadge = null; }
      return;
    }
    const parent = chips.parentElement;
    if (!envBadge) {
      envBadge = el('span', 'env-badge');
      envBadge.setAttribute('role', 'note');
    }
    if (parent) {
      if (envBadge.parentElement !== parent) parent.insertBefore(envBadge, chips.nextSibling);
    } else if (envBadge.parentElement !== chips) {
      chips.appendChild(envBadge);
    }
    setText(envBadge, label);
    const tip = 'Running in ' + label + ' — shows sessions on this remote host. Local editor windows use a separate hub.';
    if (envBadge.title !== tip) envBadge.title = tip;
    if (envBadge.getAttribute('aria-label') !== tip) envBadge.setAttribute('aria-label', tip);
  }
  /** One tab stop for the whole toolbar: the chip shown, else the first. Arrow keys move between chips. */
  function rovingTabs() {
    const buttons = [...chips.querySelectorAll('.chip')];
    const current = buttons.find(b => b === document.activeElement) || buttons.find(b => b.getAttribute('aria-pressed') === 'true') || buttons[0];
    for (const b of buttons) { const want = b === current ? '0' : '-1'; if (b.getAttribute('tabindex') !== want) b.setAttribute('tabindex', want); }
  }
  chips.addEventListener('keydown', e => {
    const buttons = [...chips.querySelectorAll('.chip')], at = buttons.indexOf(document.activeElement);
    if (at < 0) return;
    const to = { ArrowRight: (at + 1) % buttons.length, ArrowLeft: (at - 1 + buttons.length) % buttons.length, Home: 0, End: buttons.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault(); buttons[to].focus(); rovingTabs();
  });
  chips.addEventListener('focusin', rovingTabs);
  /** A chip asks the host for a scope and nothing else. The scene changes when the hub's snapshot comes. */
  function chooseScope(key) {
    const shown = state.workspaces && typeof state.workspaces.scope === 'string' ? state.workspaces.scope : state.scope;
    if (key === shown && !state.pending) return;
    feed.post({ type: 'scope', scope: key });
    clearPending();
    state.pending = key;
    state.pendingTimer = setTimeout(() => { state.pendingTimer = null; state.pending = ''; renderChips(); }, SWITCH_MS);
    renderChips();
  }
  function clearPending() {
    if (state.pendingTimer !== null) clearTimeout(state.pendingTimer);
    state.pendingTimer = null; state.pending = '';
  }

  return { renderChips, clearPending, workspaceList, renderEnvBadge };
};
