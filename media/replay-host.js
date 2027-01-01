/* Wyarden: a replay's stand-in for the extension host (Wyarden 3D Monitor: Replay a Recent Session…).
 *
 * The extension reads an ended session's record (lib/replay.js), turns it into the hub's own events, and writes them
 * into this page as data (#replay-data). This file plays them through the page's normal feed, as demo-host.js plays
 * the demo, so what is drawn is what the live monitor draws for the same events. A bar under the scene steps through
 * them: forward, the events are sent as they came; back, the scene is rebuilt from the first event to that one.
 *
 * Nothing from the page's live monitor line reaches the extension or the hub: this file intercepts `acquireVsCodeApi`
 * for `page.js` and only uses the outer host channel (when present) for explicit user-triggered `exportReplay`.
 */
(() => {
  'use strict';
  const M = window.MonitorModel;
  const hostApi = typeof window.acquireVsCodeApi === 'function' ? window.acquireVsCodeApi() : null;
  const $ = id => document.getElementById(id);
  const page = () => window.Monitor3D;
  const send = message => page().feed.handle(Object.assign({ v: 1 }, message));
  const SCOPE = 'all', JUMP = 200, STEP_MIN = 40, STEP_MAX = 1200, SPEEDS = [1, 4, 16];
  const MAX_EVENTS = 20000, MAX_MARKERS = 200, TITLE_MAX = 80, WRITER_CAP = 2000, CALL_CAP = 2000;

  let data = {};
  try { data = JSON.parse($('replay-data').textContent) || {}; } catch { /* nothing to replay: an empty scene */ }
  const events = Array.isArray(data.events) ? data.events.filter(e => e && typeof e === 'object' && typeof e.ev === 'string') : [];
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let saved = { v: 1, look: 'nexus', themes: {}, kind: data.kind === 'light' ? 'light' : 'dark', motion: !reduced };
  let ready = false, cursor = 0, playing = false, timer = 0, speed = 0;

  /* ---------- text & privacy helpers (mirrors lib/replay-export.js) ---------- */

  const CONTROL = new RegExp('[' + String.fromCharCode(0) + '-' + String.fromCharCode(0x1f) +
    String.fromCharCode(0x7f) + '-' + String.fromCharCode(0x9f) + String.fromCharCode(0x2028, 0x2029) + ']', 'g');
  const cleanText = (value, max) => String(value == null ? '' : value).replace(CONTROL, ' ').trim().slice(0, max).trimEnd();
  const AGENTS = new Set(M.AGENT_KINDS);
  const EVENTS = new Set(M.EVENTS);
  const CLASSES = new Set(['read', 'edit', 'search', 'execute', 'fetch', 'agent', 'ask', 'mcp', 'other']);
  const TOUCH_KINDS = new Set(M.TOUCH_KINDS);
  const OPS = new Set(M.OPS);
  const WHYS = new Set(M.WHYS);
  const ANSWERS = new Set(['unknown', 'refused', 'answered', 'allowed']);
  const ERRORS = new Set(['tool_error', 'interrupted', 'denied']);
  const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
  const SESSION_RE = /^[A-Za-z0-9_-]{1,128}$/;
  const ID_RE = /^[A-Za-z0-9_.:-]{1,80}$/;
  const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.:[\] -]{0,79}$/;
  const WS_RE = /^[A-Za-z0-9_-]{0,80}$/;
  const HASH_RE = /^[0-9a-f]{8}$/;
  const SCHEME_RE = /^[a-z][a-z0-9+.-]{0,31}$/;
  const SRC_KIND_RE = /^[a-z]{2,20}$/;

  const isPlain = v => v !== null && typeof v === 'object' && !Array.isArray(v) &&
    (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
  const hasForbidden = v => !!v && typeof v === 'object' && Object.getOwnPropertyNames(v).some(k => FORBIDDEN_KEYS.has(k));
  const safeId = v => (typeof v === 'string' && ID_RE.test(v) ? v : '');
  const safeName = v => {
    if (typeof v !== 'string') return '';
    const t = cleanText(v, 80);
    return t && v.trim().length <= 80 && NAME_RE.test(t) && t.split(' ').length <= 4 && !t.includes('  ') ? t : '';
  };
  const isAbsPath = p => typeof p === 'string' && (/^[A-Za-z]:[\\/]/.test(p) || /^\\\\[^\\]/.test(p) || p.startsWith('/'));
  const cleanUrl = v => {
    if (typeof v !== 'string') return null;
    try {
      const u = new URL(v.trim());
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
      return cleanText(u.protocol + '//' + u.host + u.pathname, 400);
    } catch { return null; }
  };
  function sanitizePath(v) {
    if (typeof v === 'string') {
      return v === cleanText(v, 400) && !isAbsPath(v) && !v.includes('\\') && !v.split('/').includes('..') ? v : null;
    }
    if (!isPlain(v) || hasForbidden(v) || v.outside !== true || typeof v.name !== 'string') return null;
    const name = cleanText(v.name, 80);
    if (!name || name !== v.name) return null;
    const out = { outside: true, name };
    if (v.path !== undefined) {
      if (typeof v.path !== 'string' || v.path !== cleanText(v.path, 400) || v.path.includes('\\') || v.path.includes('\0')) return null;
      const parts = v.path.split('/');
      if (parts.includes('..')) return null;
      const validOutside = parts[0] === '~' || v.path.startsWith('/') || /^[A-Za-z]:\//.test(v.path) || /^\/\/[^/]/.test(v.path);
      if (!validOutside) return null;
      out.path = v.path;
    }
    return out;
  }
  function sanitizeSrc(v) {
    if (typeof v !== 'string' || !v || v.length > 100) return null;
    const cut = v.indexOf(':');
    if (cut < 1 || cut === v.length - 1) return safeName(v) === v ? v : null;
    const kind = v.slice(0, cut), rest = v.slice(cut + 1);
    return SRC_KIND_RE.test(kind) && safeName(rest) === rest ? v : null;
  }
  function sanitizeEvent(raw) {
    if (!isPlain(raw) || hasForbidden(raw)) return null;
    try { M.validate(raw); } catch { return null; }
    if (raw.v !== 1 || !EVENTS.has(raw.ev) || !Number.isFinite(raw.t) || raw.t < 0) return null;
    if (!AGENTS.has(raw.agent) || typeof raw.session !== 'string' || !SESSION_RE.test(raw.session)) return null;
    if (raw.ws !== undefined && (typeof raw.ws !== 'string' || !WS_RE.test(raw.ws))) return null;
    if (raw.at !== undefined && !Number.isFinite(raw.at)) return null;
    if (raw.seq !== undefined && (!Number.isSafeInteger(raw.seq) || raw.seq < 0)) return null;
    const clean = { v: 1, t: raw.t, agent: raw.agent, session: raw.session, ws: typeof raw.ws === 'string' ? raw.ws : '', ev: raw.ev, grade: raw.grade };
    if (raw.at !== undefined) clean.at = raw.at;
    if (raw.seq !== undefined) clean.seq = raw.seq;
    if (raw.src !== undefined) { const src = sanitizeSrc(raw.src); if (!src) return null; clean.src = src; }
    for (const k of ['turn', 'by', 'call', 'sub', 'parentCall']) {
      if (raw[k] !== undefined) {
        if (typeof raw[k] !== 'string') return null;
        if (!raw[k]) continue;
        const id = safeId(raw[k]);
        if (!id) return null;
        clean[k] = id;
      }
    }
    for (const k of ['tool', 'server', 'serverSource', 'type', 'source', 'model', 'reason', 'effort']) {
      if (raw[k] !== undefined) {
        if (typeof raw[k] !== 'string' || !raw[k]) continue;
        if ((k === 'model' || k === 'effort') && raw.ev !== 'session.start' && raw.ev !== 'session.info') continue;
        clean[k] = safeName(raw[k]) || 'redacted';
      }
    }
    if (typeof raw.class === 'string' && CLASSES.has(raw.class)) clean.class = raw.class;
    if (typeof raw.hash === 'string' && HASH_RE.test(raw.hash)) clean.hash = raw.hash;
    if (raw.ev === 'session.start' || raw.ev === 'session.info') {
      if (raw.ev === 'session.start' && raw.root !== undefined) {
        if (!isPlain(raw.root) || hasForbidden(raw.root) || typeof raw.root.name !== 'string') return null;
        const name = cleanText(raw.root.name, 80);
        if (name) {
          clean.root = { name };
          if (typeof raw.root.card === 'string') {
            const card = cleanText(raw.root.card, TITLE_MAX);
            if (card) clean.root.card = card;
          }
        }
      }
      for (const k of ['title', 'space']) if (typeof raw[k] === 'string') clean[k] = cleanText(raw[k], M.TITLE_MAX);
      for (const k of M.COUNTS) if (Number.isSafeInteger(raw[k]) && raw[k] > 0 && raw[k] < 1e9) clean[k] = raw[k];
      if (raw.ev === 'session.info' && !['title', 'space', 'model', 'effort', ...M.COUNTS].some(k => clean[k] !== undefined)) return null;
    }
    if (raw.ev === 'turn.start' && Number.isInteger(raw.chars) && raw.chars >= 0) clean.chars = raw.chars;
    if (raw.ev === 'turn.end') { clean.outcome = raw.outcome; if (typeof raw.asks === 'boolean') clean.asks = raw.asks; }
    if (raw.ev === 'wait.start') clean.why = raw.why;
    if (raw.ev === 'wait.end') {
      if (typeof raw.why === 'string' && WHYS.has(raw.why)) clean.why = raw.why;
      if (typeof raw.answer === 'string' && ANSWERS.has(raw.answer)) clean.answer = raw.answer;
    }
    if (raw.ev === 'tool.end' || raw.ev === 'mcp.end') {
      clean.ok = raw.ok;
      if (Number.isFinite(raw.ms) && raw.ms >= 0) clean.ms = Math.round(raw.ms);
      if (raw.msGrade === 'exact' || raw.msGrade === 'derived') clean.msGrade = raw.msGrade;
      if (raw.error !== undefined) {
        if (typeof raw.error === 'string' && ERRORS.has(raw.error)) clean.error = raw.error;
        else if (raw.ok === false) clean.error = 'tool_error';
      }
      if (typeof raw.interrupted === 'boolean') clean.interrupted = raw.interrupted;
    }
    if (raw.ev === 'subagent.stop') {
      if (Number.isSafeInteger(raw.calls) && raw.calls >= 0) clean.calls = raw.calls;
      if (Number.isFinite(raw.ms) && raw.ms >= 0) clean.ms = Math.round(raw.ms);
    }
    if (raw.ev === 'resource.touch') {
      if (!TOUCH_KINDS.has(raw.kind) || !OPS.has(raw.op)) return null;
      clean.kind = raw.kind; clean.op = raw.op;
      if (raw.path !== undefined) { const p = sanitizePath(raw.path); if (!p) return null; clean.path = p; }
      if (raw.url !== undefined) { const u = cleanUrl(raw.url); if (!u) return null; clean.url = u; }
      if (typeof raw.scheme === 'string' && SCHEME_RE.test(raw.scheme)) clean.scheme = raw.scheme;
    }
    try { M.validate(clean); } catch { return null; }
    return clean;
  }

  function buildRedactedBundle() {
    const clean = [];
    for (const raw of events) {
      const e = sanitizeEvent(raw);
      if (e) clean.push(e);
    }
    const truncated = clean.length > MAX_EVENTS;
    const bounded = truncated ? clean.slice(-MAX_EVENTS) : clean;
    const agent = typeof data.agent === 'string' && AGENTS.has(data.agent)
      ? data.agent
      : (bounded.length && bounded.every(e => e.agent === bounded[0].agent) ? bounded[0].agent : undefined);
    const title = typeof data.title === 'string' ? cleanText(data.title, TITLE_MAX) : '';
    const bundle = { v: 1, kind: 'wyarden-replay', exportedAt: new Date().toISOString() };
    if (agent) bundle.agent = agent;
    if (title) bundle.title = title;
    if (typeof data.cut === 'boolean' || truncated) bundle.cut = Boolean(data.cut) || truncated;
    bundle.events = bounded;
    return bundle;
  }

  /* ---------- timeline markers ---------- */

  function boundMarkers(raw) {
    if (raw.length <= MAX_MARKERS) return raw;
    const prio = { clash: 0, failed: 1, wait: 2, subagent: 3 };
    const picked = [];
    for (const tier of ['clash', 'failed', 'wait', 'subagent']) {
      const bucket = raw.filter(m => m.kind === tier);
      const room = MAX_MARKERS - picked.length;
      if (room <= 0) break;
      if (bucket.length <= room) picked.push(...bucket);
      else {
        for (let i = 0; i < room; i++) picked.push(bucket[Math.floor((i * bucket.length) / room)]);
        break;
      }
    }
    picked.sort((a, b) => a.index - b.index || (prio[a.kind] - prio[b.kind]));
    return picked;
  }

  function extractMarkers(list) {
    if (!Array.isArray(list) || !list.length) return [];
    const raw = [];
    const openCalls = new Map();
    const writers = new Map();
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      if (!e || typeof e !== 'object' || typeof e.ev !== 'string') continue;
      const t = Number.isFinite(e.t) ? e.t : 0;
      const sessionKey = (typeof e.agent === 'string' ? e.agent : '') + ':' + (typeof e.session === 'string' ? e.session : '');
      const index = i + 1;
      if ((e.ev === 'tool.start' || e.ev === 'mcp.start') && typeof e.call === 'string' && e.call) {
        if (openCalls.size >= CALL_CAP) openCalls.delete(openCalls.keys().next().value);
        openCalls.set(sessionKey + '\0' + e.call, { tool: typeof e.tool === 'string' ? e.tool : '', server: typeof e.server === 'string' ? e.server : '' });
      } else if (e.ev === 'tool.end' || e.ev === 'mcp.end') {
        const callKey = typeof e.call === 'string' && e.call ? sessionKey + '\0' + e.call : '';
        const started = callKey ? openCalls.get(callKey) : undefined;
        if (callKey) openCalls.delete(callKey);
        if (e.ok === false) {
          const tool = (typeof e.tool === 'string' && e.tool) || started?.tool || 'tool';
          const server = (typeof e.server === 'string' && e.server) || started?.server || '';
          const name = e.ev === 'mcp.end' && server ? server + ' / ' + tool : tool;
          raw.push({ index, t, kind: 'failed', label: cleanText('Failed: ' + name, TITLE_MAX) });
        }
      } else if (e.ev === 'wait.start') {
        const tool = typeof e.tool === 'string' && e.tool ? ': ' + e.tool : '';
        const label = e.why === 'permission' ? 'Waiting for permission' + tool
          : e.why === 'question' ? 'Waiting for answer' + tool : 'Waiting (idle)';
        raw.push({ index, t, kind: 'wait', label: cleanText(label, TITLE_MAX) });
      } else if (e.ev === 'subagent.start') {
        const name = (typeof e.type === 'string' && e.type) || (typeof e.sub === 'string' && e.sub) || 'subagent';
        raw.push({ index, t, kind: 'subagent', label: cleanText('Subagent: ' + name, TITLE_MAX) });
      } else if (e.ev === 'resource.touch' && e.kind === 'file' && e.op === 'write') {
        const filePath = typeof e.path === 'string' ? e.path : (e.path && typeof e.path.path === 'string' ? e.path.path : '');
        if (!filePath) continue;
        const clashKey = (typeof e.path === 'string' ? (typeof e.ws === 'string' ? e.ws : '') : '(outside)') + '|' + filePath;
        let who = writers.get(clashKey);
        if (!who) {
          if (writers.size >= WRITER_CAP) writers.delete(writers.keys().next().value);
          who = new Set();
          writers.set(clashKey, who);
        }
        if (who.size > 0 && !who.has(sessionKey)) {
          const shortPath = filePath.length > 60 ? '...' + filePath.slice(-57) : filePath;
          raw.push({ index, t, kind: 'clash', label: cleanText('File clash: ' + shortPath, TITLE_MAX) });
        }
        who.add(sessionKey);
      } else if (e.ev === 'clash') {
        const filePath = typeof e.path === 'string' ? e.path : 'file';
        raw.push({ index, t, kind: 'clash', label: cleanText('File clash: ' + filePath, TITLE_MAX) });
      }
    }
    return boundMarkers(raw);
  }
  const markers = extractMarkers(events);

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
    sendReadouts();
  }
  function prevMarker() {
    for (let i = markers.length - 1; i >= 0; i--) {
      if (markers[i].index < cursor) { stop(); seek(markers[i].index); return markers[i]; }
    }
    return null;
  }
  function nextMarker() {
    for (let i = 0; i < markers.length; i++) {
      if (markers[i].index > cursor) { stop(); seek(markers[i].index); return markers[i]; }
    }
    return null;
  }
  function exportFilename(bundle) {
    const base = bundle.title || bundle.agent || 'session';
    const slug = base.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'session';
    return slug + '.wyarden-replay.json';
  }
  function exportReplay() {
    const bundle = buildRedactedBundle();
    if (hostApi && typeof hostApi.postMessage === 'function') {
      hostApi.postMessage({ v: 1, type: 'exportReplay', bundle });
      return bundle;
    }
    const blob = new Blob([JSON.stringify(bundle, null, 2) + '\n'], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = exportFilename(bundle);
    a.hidden = true;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('Exported redacted replay (' + bundle.events.length + ' events).');
    return bundle;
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
  let bar = null, playButton = null, speedButton = null, prevMarkButton = null, nextMarkButton = null;
  let exportButton = null, markersBar = null, slider = null, readout = null;
  const markerButtons = [];
  const PROVIDER_SESSION_LABEL = { claude: 'Claude Code', codex: 'Codex', grok: 'Grok Build', antigravity: 'Antigravity', gemini: 'Gemini CLI' };
  function replayFallbackTitle() {
    const rawAgent = (typeof data.agent === 'string' && data.agent) || (events.find(e => typeof e.agent === 'string' && e.agent)?.agent) || '';
    const name = PROVIDER_SESSION_LABEL[rawAgent];
    return name ? 'a ' + name + ' session' : 'a recorded session';
  }
  function build() {
    bar = document.createElement('div');
    bar.className = 'replay-bar'; bar.setAttribute('role', 'group'); bar.setAttribute('aria-label', 'Replay');
    const note = document.createElement('p');
    note.className = 'replay-note';
    const first = events[0], when = first && Number.isFinite(first.t) ? ' on ' + day(first.t) : '';
    note.textContent = 'Replay of “' + (typeof data.title === 'string' && data.title ? data.title : replayFallbackTitle()) + '”' + when +
      ', from its record. Nothing here reaches your agents.' + (data.cut ? ' The record was too long to read whole: the replay starts part way in.' : '');
    playButton = document.createElement('button');
    playButton.type = 'button'; playButton.id = 'replay-play';
    playButton.addEventListener('click', () => (playing ? stop() : play()));
    speedButton = document.createElement('button');
    speedButton.type = 'button'; speedButton.id = 'replay-speed';
    speedButton.addEventListener('click', () => { speed = (speed + 1) % SPEEDS.length; show(); });
    prevMarkButton = document.createElement('button');
    prevMarkButton.type = 'button'; prevMarkButton.id = 'replay-prev-mark';
    prevMarkButton.textContent = '‹ Mark';
    prevMarkButton.title = 'Jump to previous timeline marker';
    prevMarkButton.setAttribute('aria-label', 'Previous timeline marker');
    prevMarkButton.addEventListener('click', prevMarker);

    const scrubber = document.createElement('div');
    scrubber.className = 'replay-scrubber';
    markersBar = document.createElement('div');
    markersBar.id = 'replay-markers';
    markersBar.className = 'replay-markers';
    markersBar.setAttribute('role', 'group');
    markersBar.setAttribute('aria-label', 'Timeline markers');
    markerButtons.length = 0;
    for (const marker of markers) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'replay-marker replay-marker-' + marker.kind;
      btn.dataset.kind = marker.kind;
      btn.dataset.index = String(marker.index);
      const pct = events.length > 0 ? (marker.index / events.length) * 100 : 0;
      btn.style.left = pct.toFixed(3) + '%';
      const atWhen = Number.isFinite(marker.t) ? clock(marker.t) + ' · ' : '';
      btn.title = atWhen + marker.label + ' (step ' + marker.index + ')';
      btn.setAttribute('aria-label', marker.label + ' at step ' + marker.index);
      btn.setAttribute('aria-pressed', 'false');
      btn.addEventListener('click', () => { stop(); seek(marker.index); });
      markersBar.append(btn);
      markerButtons.push(btn);
    }

    slider = document.createElement('input');
    slider.type = 'range'; slider.id = 'replay-at'; slider.min = '0'; slider.max = String(events.length); slider.step = '1';
    slider.setAttribute('aria-label', 'Step through the session');
    slider.addEventListener('input', () => { stop(); seek(Number(slider.value)); });
    scrubber.append(markersBar, slider);

    nextMarkButton = document.createElement('button');
    nextMarkButton.type = 'button'; nextMarkButton.id = 'replay-next-mark';
    nextMarkButton.textContent = 'Mark ›';
    nextMarkButton.title = 'Jump to next timeline marker';
    nextMarkButton.setAttribute('aria-label', 'Next timeline marker');
    nextMarkButton.addEventListener('click', nextMarker);

    readout = document.createElement('output');
    readout.id = 'replay-time'; readout.setAttribute('for', 'replay-at');

    exportButton = document.createElement('button');
    exportButton.type = 'button'; exportButton.id = 'replay-export';
    exportButton.textContent = 'Export';
    exportButton.title = 'Export redacted replay bundle (.wyarden-replay.json)';
    exportButton.addEventListener('click', exportReplay);

    const controls = document.createElement('div');
    controls.className = 'replay-controls';
    controls.append(playButton, speedButton, prevMarkButton, scrubber, nextMarkButton, readout, exportButton);
    bar.append(note, controls);
    document.querySelector('.stage')?.append(bar);
  }
  function show() {
    if (!bar) return;
    playButton.textContent = playing ? 'Pause' : 'Play';
    playButton.setAttribute('aria-pressed', String(playing));
    speedButton.textContent = SPEEDS[speed] + '×';
    speedButton.title = 'Speed: the record’s own pace, ' + SPEEDS[speed] + ' times faster';
    prevMarkButton.disabled = !markers.some(m => m.index < cursor);
    nextMarkButton.disabled = !markers.some(m => m.index > cursor);
    for (const btn of markerButtons) {
      btn.setAttribute('aria-pressed', String(Number(btn.dataset.index) === cursor));
    }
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
  let watch = '', fileWatch = null;
  function replayToolsFor(targetId) {
    if (typeof targetId !== 'string' || !targetId) return [];
    const parts = targetId.split(':');
    const agent = parts[1] || '', session = parts[2] || '', sub = parts[0] === 's' ? (parts[3] || '') : '';
    const byCall = new Map();
    const limit = Math.min(cursor, events.length);
    for (let i = 0; i < limit; i++) {
      const e = events[i];
      if (!e || e.agent !== agent || e.session !== session) continue;
      if (sub ? e.by !== sub : !!e.by) continue;
      if ((e.ev === 'tool.start' || e.ev === 'mcp.start') && typeof e.call === 'string' && e.call) {
        const name = e.ev === 'mcp.start' && e.server ? e.server + ' / ' + (e.tool || 'tool') : (e.tool || 'Tool');
        byCall.set(e.call, { call: e.call, tool: name, title: name, at: Number.isFinite(e.t) ? e.t : undefined, finished: false });
      } else if ((e.ev === 'tool.end' || e.ev === 'mcp.end') && typeof e.call === 'string' && e.call) {
        const prev = byCall.get(e.call);
        if (prev) prev.finished = true;
      }
    }
    return [...byCall.values()].reverse();
  }
  function replayFileHistory(targetId) {
    if (typeof targetId !== 'string' || !targetId.startsWith('r:')) return [];
    const edits = [];
    const limit = Math.min(cursor, events.length);
    for (let i = 0; i < limit; i++) {
      const e = events[i];
      if (!e || e.ev !== 'resource.touch' || e.kind !== 'file' || e.op !== 'write') continue;
      const key = (e.agent || '') + ':' + (e.session || '');
      const outside = !!(e.path && typeof e.path === 'object' && e.path.outside === true);
      const rawPath = typeof e.path === 'string' ? e.path : (outside ? (e.path.path || e.path.name || '') : '');
      const id = 'r:' + key + ':' + (outside ? 'outside:' : 'file:') + rawPath;
      if (id !== targetId) continue;
      edits.push({ label: (typeof e.tool === 'string' && e.tool ? e.tool : 'File write') + ' (replay)', at: Number.isFinite(e.t) ? e.t : null, diff: null });
    }
    return edits.reverse();
  }
  function sendReadouts() {
    if (watch) {
      send({ type: 'thinking', id: watch, state: 'none', thoughts: [], recorded: 0, unrecorded: 0, more: 0, whole: true });
      send({ type: 'session-content', id: watch, messages: [], commands: [], tools: replayToolsFor(watch), whole: true, more: false });
    }
    if (fileWatch) {
      send({ type: 'file-history', request: fileWatch.request, edits: replayFileHistory(fileWatch.id) });
    }
  }
  function begin() {
    ready = true;
    send({ type: 'hub', mode: 'entomatica', connected: true, status: 'connected', state: 'up', role: 'hub', collectors: {} });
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
    if (m.type === 'ready') { if (!ready) begin(); else { rebuild(cursor); workspaces(); show(); sendReadouts(); } }
    else if (m.type === 'scope') { rebuild(cursor); workspaces(); sendReadouts(); }
    else if (m.type === 'thinking') {
      watch = m.target && typeof m.target.id === 'string' ? m.target.id : '';
      if (watch) sendReadouts();
    } else if (m.type === 'session-older') {
      if (watch) send({ type: 'session-older', id: watch, more: false, messages: [], commands: [], tools: [] });
    } else if (m.type === 'call-details') {
      if (m.target && Number.isSafeInteger(m.request)) send({ type: 'call-details', request: m.request });
    } else if (m.type === 'file-history') {
      fileWatch = m.target && Number.isSafeInteger(m.request) ? { id: m.target, request: m.request } : null;
      if (fileWatch) send({ type: 'file-history', request: fileWatch.request, edits: replayFileHistory(fileWatch.id) });
    } else if (m.type === 'setting' || m.type === 'theme-colours') {
      // Applied locally inside the replay page; replay sessions do not modify live add-on preferences.
    } else if (m.type === 'theme-reset') {
      send({ type: 'themes', themes: null });
      toast('Reset replay theme colours.');
    } else if (m.type === 'settings-open') {
      toast('Replay mode: open Entomatica Settings → Add-ons to configure Wyarden.');
    } else if (m.type === 'act' || m.type === 'theme-edit') {
      toast('This is a replay of a session that has ended: open the live monitor for active sessions.');
    }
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
  window.WyReplay = {
    seek, play, stop, prevMarker, nextMarker, exportBundle: buildRedactedBundle,
    get at() { return cursor; },
    get length() { return events.length; },
    get markers() { return markers.slice(); }
  };
})();
