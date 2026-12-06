/* Wyarden: a replay's stand-in for the extension host (Wyarden 3D Monitor: Replay a Recent Session…).
 *
 * The extension reads an ended session's record (lib/replay.js), turns it into the hub's own events, and writes them
 * into this page as data (#replay-data). This file plays them through the page's normal feed, as demo-host.js plays
 * the demo, so what is drawn is what the live monitor draws for the same events. A bar under the scene steps through
 * them: forward, the events are sent as they came; back, the scene is rebuilt from the first event to that one.
 *
 * Nothing the page says reaches the extension or the hub: this file takes the page's line to the host for itself.
 */
(() => {
  'use strict';
  const M = window.MonitorModel;
  const $ = id => document.getElementById(id);
  const page = () => window.Monitor3D;
  const send = message => page().feed.handle(Object.assign({ v: 1 }, message));
  const SCOPE = 'all', JUMP = 200, STEP_MIN = 40, STEP_MAX = 1200, SPEEDS = [1, 4, 16];

  let data = {};
  try { data = JSON.parse($('replay-data').textContent) || {}; } catch { /* nothing to replay: an empty scene */ }
  const events = Array.isArray(data.events) ? data.events.filter(e => e && typeof e === 'object' && typeof e.ev === 'string') : [];
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let saved = { v: 1, look: 'nexus', themes: {}, kind: data.kind === 'light' ? 'light' : 'dark', motion: !reduced };
  let ready = false, cursor = 0, playing = false, timer = 0, speed = 0;

  /* ---------- the events, to a place in the list ---------- */

  /** The scene as it stood after the first `n` events: one snapshot, as a hub sends when a tab opens. */
  function rebuild(n) {
    const model = M.create();
    for (let i = 0; i < n; i++) { try { model.apply(events[i]); } catch { /* refused live as well: passed over */ } }
    cursor = n;
    send({ type: 'records', scope: SCOPE, records: [{ ctl: 'snapshot', scope: SCOPE, state: model.serialize() }] });
  }
  /** To after the first `n` events: forward a little, as records; back, or far forward, as a snapshot. */
  function seek(n) {
    n = Math.max(0, Math.min(events.length, Math.round(n)));
    if (n < cursor || n - cursor > JUMP) rebuild(n);
    else if (n > cursor) { send({ type: 'records', scope: SCOPE, records: events.slice(cursor, n) }); cursor = n; }
    show();
  }

  /* ---------- playing ---------- */

  /** The wait before the next event: the record's own gap, sped up, and never shorter or longer than a step may be. */
  function gap() {
    const a = events[cursor - 1], b = events[cursor];
    const ms = a && b && Number.isFinite(a.t) && Number.isFinite(b.t) ? b.t - a.t : STEP_MIN;
    return Math.max(STEP_MIN, Math.min(STEP_MAX, ms / SPEEDS[speed]));
  }
  function tick() {
    timer = 0;
    if (!playing) return;
    seek(cursor + 1);
    if (cursor >= events.length) { stop(); return; }
    timer = setTimeout(tick, gap());
  }
  function play() {
    if (cursor >= events.length) rebuild(0);
    playing = true; clearTimeout(timer); timer = setTimeout(tick, STEP_MIN); show();
  }
  function stop() { playing = false; clearTimeout(timer); timer = 0; show(); }

  /* ---------- the bar ---------- */

  const two = n => String(n).padStart(2, '0');
  const clock = t => { const d = new Date(t); return two(d.getHours()) + ':' + two(d.getMinutes()) + ':' + two(d.getSeconds()); };
  const day = t => new Date(t).toLocaleDateString(undefined, { dateStyle: 'medium' });
  let bar = null, playButton = null, speedButton = null, slider = null, readout = null;
  function build() {
    bar = document.createElement('div');
    bar.className = 'replay-bar'; bar.setAttribute('role', 'group'); bar.setAttribute('aria-label', 'Replay');
    const note = document.createElement('p');
    note.className = 'replay-note';
    const first = events[0], when = first && Number.isFinite(first.t) ? ' on ' + day(first.t) : '';
    note.textContent = 'Replay of “' + (typeof data.title === 'string' && data.title ? data.title : 'a Claude Code session') + '”' + when +
      ', from its record. Nothing here reaches your agents.' + (data.cut ? ' The record was too long to read whole: the replay starts part way in.' : '');
    playButton = document.createElement('button');
    playButton.type = 'button'; playButton.id = 'replay-play';
    playButton.addEventListener('click', () => (playing ? stop() : play()));
    speedButton = document.createElement('button');
    speedButton.type = 'button'; speedButton.id = 'replay-speed';
    speedButton.addEventListener('click', () => { speed = (speed + 1) % SPEEDS.length; show(); });
    slider = document.createElement('input');
    slider.type = 'range'; slider.id = 'replay-at'; slider.min = '0'; slider.max = String(events.length); slider.step = '1';
    slider.setAttribute('aria-label', 'Step through the session');
    slider.addEventListener('input', () => { stop(); seek(Number(slider.value)); });
    readout = document.createElement('output');
    readout.id = 'replay-time'; readout.setAttribute('for', 'replay-at');
    const controls = document.createElement('div');
    controls.className = 'replay-controls';
    controls.append(playButton, speedButton, slider, readout);
    bar.append(note, controls);
    document.querySelector('.stage')?.append(bar);
  }
  function show() {
    if (!bar) return;
    playButton.textContent = playing ? 'Pause' : 'Play';
    playButton.setAttribute('aria-pressed', String(playing));
    speedButton.textContent = SPEEDS[speed] + '×';
    speedButton.title = 'Speed: the record’s own pace, ' + SPEEDS[speed] + ' times faster';
    slider.value = String(cursor);
    const at = events[cursor - 1];
    readout.textContent = (at && Number.isFinite(at.t) ? clock(at.t) + ' · ' : '') + cursor + ' of ' + events.length;
  }

  /* ---------- the page's messages ---------- */

  function workspaces() {
    const start = events.find(e => e.ev === 'session.start') || events[0];
    const key = start && typeof start.ws === 'string' ? start.ws : '';
    const name = start && (start.root && typeof start.root.name === 'string' ? start.root.name : typeof start.space === 'string' ? start.space : '') || 'Replay';
    const list = key ? [{ key, name, windows: 0, sessions: 1, needs: 0 }] : [];
    send({ type: 'workspaces', list, scope: SCOPE, hidden: 0, here: [], total: 1, totalNeeds: 0 });
  }
  function begin() {
    ready = true;
    send({ type: 'hub', state: 'up', role: 'hub', collectors: {} });
    send({ type: 'look', kind: saved.kind });
    if (data.themes && typeof data.themes === 'object') send({ type: 'themes', themes: data.themes });
    workspaces();
    build();
    rebuild(events.length);                  // the whole session first; the bar goes back from there
    show();
  }
  let toastBox = null, toastTimer = 0;
  function toast(text) {
    if (!toastBox) { toastBox = document.createElement('p'); toastBox.className = 'wy-toast'; toastBox.setAttribute('role', 'status'); document.querySelector('.stage').append(toastBox); }
    toastBox.textContent = text; toastBox.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { toastBox.hidden = true; }, 4200);
  }
  function respond(m) {
    if (!m || typeof m !== 'object') return;
    if (m.type === 'ready') { if (!ready) begin(); else { rebuild(cursor); workspaces(); show(); } }
    else if (m.type === 'scope') { rebuild(cursor); workspaces(); }
    else if (m.type === 'act' || m.type === 'theme-edit') toast('This is a replay of a session that has ended: open the monitor for a live one.');
  }

  document.documentElement.dataset.replay = 'on';
  let acquired = false;
  window.acquireVsCodeApi = () => {
    if (acquired) throw new Error('The replay host was already acquired.');
    acquired = true;
    return {
      getState: () => saved,
      setState: next => { saved = next; },
      postMessage: message => queueMicrotask(() => { try { respond(message); } catch (error) { console.warn(error); } })
    };
  };
  window.WyReplay = { seek, play, stop, get at() { return cursor; }, get length() { return events.length; } };
})();
