/* Wyarden: replay host (browser stand-in for extension host) + shared redaction/marker core. */
(() => {
  'use strict';
  const isNode = typeof module === 'object' && !!module.exports;
  const M = isNode ? require('./model.js') : window.MonitorModel;

  const BUNDLE_VERSION = 1, BUNDLE_KIND = 'wyarden-replay', MAX_EVENTS = 20000, MAX_BYTES = 32 * 1024 * 1024;
  const MAX_MARKERS = 200, TITLE_MAX = 80, WRITER_CAP = 2000, CALL_CAP = 2000;
  const CONTROL = new RegExp('[' + String.fromCharCode(0) + '-' + String.fromCharCode(0x1f) +
    String.fromCharCode(0x7f) + '-' + String.fromCharCode(0x9f) + String.fromCharCode(0x2028, 0x2029) + ']', 'g');
  const cleanText = (v, max) => String(v == null ? '' : v).replace(CONTROL, ' ').trim().slice(0, max).trimEnd();
  const AGENTS = new Set(M.AGENT_KINDS), EVENTS = new Set(M.EVENTS);
  const CLASSES = new Set(['read', 'edit', 'search', 'execute', 'fetch', 'agent', 'ask', 'mcp', 'other']);
  const TOUCH_KINDS = new Set(M.TOUCH_KINDS), OPS = new Set(M.OPS), WHYS = new Set(M.WHYS);
  const ANSWERS = new Set(['unknown', 'refused', 'answered', 'allowed']), ERRORS = new Set(['tool_error', 'interrupted', 'denied']);
  const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
  const MARKER_PRIO = { clash: 0, failed: 1, wait: 2, subagent: 3 };
  const SESSION_RE = /^[A-Za-z0-9_-]{1,128}$/, ID_RE = /^[A-Za-z0-9_.:-]{1,80}$/;
  const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.:[\] -]{0,79}$/, WS_RE = /^[A-Za-z0-9_-]{0,80}$/;
  const HASH_RE = /^[0-9a-f]{8}$/, SCHEME_RE = /^[a-z][a-z0-9+.-]{0,31}$/, SRC_KIND_RE = /^[a-z]{2,20}$/;

  const isPlain = v => v !== null && typeof v === 'object' && !Array.isArray(v) &&
    (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
  const hasForbidden = v => !!v && typeof v === 'object' && Object.getOwnPropertyNames(v).some(k => FORBIDDEN_KEYS.has(k));
  const isAbsPath = p => typeof p === 'string' && (/^[A-Za-z]:[\\/]/.test(p) || /^\\\\[^\\]/.test(p) || p.startsWith('/'));
  const defaultSafeId = v => (typeof v === 'string' && ID_RE.test(v) ? v : '');
  const defaultSafeName = v => {
    if (typeof v !== 'string') return '';
    const t = cleanText(v, 80);
    return t && v.trim().length <= 80 && NAME_RE.test(t) && t.split(' ').length <= 4 && !t.includes('  ') ? t : '';
  };
  const cleanUrl = v => {
    if (typeof v !== 'string') return null;
    try { const u = new URL(v.trim()); return u.protocol === 'http:' || u.protocol === 'https:' ? cleanText(u.protocol + '//' + u.host + u.pathname, 400) : null; }
    catch { return null; }
  };
  const mapToken = (map, prefix, raw) => { let tok = map.get(raw); if (!tok) { tok = prefix + '-' + (map.size + 1); map.set(raw, tok); } return tok; };

  function hasForbiddenKeysDeep(root) {
    const stack = [root], seen = new Set();
    let steps = 0;
    while (stack.length && steps++ < 100000) {
      const cur = stack.pop();
      if (!cur || typeof cur !== 'object' || seen.has(cur)) continue;
      seen.add(cur);
      if (Array.isArray(cur)) { for (const v of cur) if (v !== null && typeof v === 'object') stack.push(v); continue; }
      if (hasForbidden(cur)) return true;
      for (const k of Object.keys(cur)) { const v = cur[k]; if (v !== null && typeof v === 'object') stack.push(v); }
    }
    return stack.length > 0;
  }

  const THEME_ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
  const AGENT_LABEL = { claude: 'Claude Code', codex: 'Codex', grok: 'Grok Build', antigravity: 'Antigravity', gemini: 'Gemini CLI' };

  function sanitizePath(v, strictOutside) {
    if (typeof v === 'string') {
      return v === cleanText(v, 400) && !isAbsPath(v) && !v.startsWith('~') && !/^[A-Za-z]:/.test(v) && !v.includes('\\') && !v.split('/').includes('..') ? v : null;
    }
    if (!isPlain(v) || hasForbidden(v) || v.outside !== true || typeof v.name !== 'string') return null;
    const name = cleanText(v.name, 80);
    if (!name || name !== v.name || /[\\/:]/.test(name) || name === '.' || name === '..' || (strictOutside && v.path !== undefined)) return null;
    return { outside: true, name };
  }

  function sanitizeSrc(v, safeNameFn) {
    if (typeof v !== 'string' || !v || v.length > 100) return null;
    const cut = v.indexOf(':');
    if (cut < 1 || cut === v.length - 1) return safeNameFn(v) === v ? v : null;
    const kind = v.slice(0, cut), rest = v.slice(cut + 1);
    return SRC_KIND_RE.test(kind) && safeNameFn(rest) === rest ? v : null;
  }

  function sanitizeEvent(raw, opts = {}) {
    if (!isPlain(raw) || hasForbidden(raw)) return null;
    try { M.validate(raw); } catch { return null; }
    if (raw.v !== BUNDLE_VERSION || !EVENTS.has(raw.ev) || !Number.isFinite(raw.t) || raw.t < 0) return null;
    if (!AGENTS.has(raw.agent) || typeof raw.session !== 'string' || !SESSION_RE.test(raw.session)) return null;
    if (raw.grade !== 'exact' && raw.grade !== 'derived') return null;
    if (raw.ws !== undefined && (typeof raw.ws !== 'string' || !WS_RE.test(raw.ws))) return null;
    if (raw.at !== undefined && !Number.isFinite(raw.at)) return null;
    if (raw.seq !== undefined && (!Number.isSafeInteger(raw.seq) || raw.seq < 0)) return null;

    const maps = opts.maps || null;
    const safeIdFn = opts.safeId || (v => defaultSafeId(v) || (maps ? mapToken(maps.ids, 'id', v) : ''));
    const safeNameFn = opts.safeName || (v => defaultSafeName(v) || (maps ? mapToken(maps.names, 'unnamed', v) : ''));
    const clean = { v: BUNDLE_VERSION, t: raw.t, agent: raw.agent, session: raw.session, ws: typeof raw.ws === 'string' ? raw.ws : '', ev: raw.ev, grade: raw.grade };
    if (raw.at !== undefined) clean.at = raw.at;
    if (raw.seq !== undefined) clean.seq = raw.seq;
    if (raw.src !== undefined) { const src = sanitizeSrc(raw.src, opts.safeName || defaultSafeName); if (!src) return null; clean.src = src; }
    for (const k of ['turn', 'by', 'call', 'sub', 'parentCall']) {
      if (raw[k] === undefined) continue;
      if (typeof raw[k] !== 'string') return null;
      if (!raw[k]) continue;
      if (k === 'by' && raw[k] === '?') { clean.by = '?'; continue; }
      const safe = safeIdFn(raw[k]);
      if (!safe) return null;
      clean[k] = safe;
    }
    for (const k of ['tool', 'server', 'serverSource', 'type', 'source', 'model', 'reason', 'effort']) {
      if (typeof raw[k] !== 'string' || !raw[k]) continue;
      if ((k === 'model' || k === 'effort') && raw.ev !== 'session.start' && raw.ev !== 'session.info') continue;
      const safe = safeNameFn(raw[k]);
      if (safe) clean[k] = safe;
    }
    if (typeof raw.class === 'string' && CLASSES.has(raw.class)) clean.class = raw.class;
    if (typeof raw.hash === 'string' && HASH_RE.test(raw.hash)) clean.hash = raw.hash;
    if (raw.ev === 'session.start' || raw.ev === 'session.info') {
      if (raw.ev === 'session.start' && raw.root !== undefined) {
        if (!isPlain(raw.root) || hasForbidden(raw.root) || typeof raw.root.name !== 'string') return null;
        const name = cleanText(raw.root.name, 80);
        if (name) {
          clean.root = { name };
          const card = typeof raw.root.card === 'string' ? cleanText(raw.root.card, TITLE_MAX) : '';
          if (card) clean.root.card = card;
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
      if (raw.path !== undefined) { const p = sanitizePath(raw.path, !!opts.strictOutside); if (!p) return null; clean.path = p; }
      if (raw.url !== undefined) { const u = cleanUrl(raw.url); if (!u) return null; clean.url = u; }
      if (typeof raw.scheme === 'string' && SCHEME_RE.test(raw.scheme)) clean.scheme = raw.scheme;
    }
    try { M.validate(clean); } catch { return null; }
    return clean;
  }

  function cleanExportedAt(v) {
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 8.64e15) return new Date(v).toISOString();
    if (typeof v === 'string' && v.length > 0 && v.length <= 40) {
      const p = Date.parse(v);
      if (Number.isFinite(p) && Math.abs(p) <= 8.64e15) return new Date(p).toISOString();
    }
    return null;
  }

  function boundMarkers(raw, limit = MAX_MARKERS) {
    if (raw.length <= limit) return raw;
    const picked = [];
    for (const tier of ['clash', 'failed', 'wait', 'subagent']) {
      const bucket = raw.filter(m => m.kind === tier), room = limit - picked.length;
      if (room <= 0) break;
      if (bucket.length <= room) picked.push(...bucket);
      else { for (let i = 0; i < room; i++) picked.push(bucket[Math.floor((i * bucket.length) / room)]); break; }
    }
    return picked.sort((a, b) => a.index - b.index || (MARKER_PRIO[a.kind] - MARKER_PRIO[b.kind]));
  }

  function extractMarkers(list, options = {}) {
    if (!Array.isArray(list) || !list.length) return [];
    const maxMarkers = Number.isSafeInteger(options?.maxMarkers) && options.maxMarkers > 0 ? options.maxMarkers : MAX_MARKERS;
    const raw = [], openCalls = new Map(), writers = new Map();
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      if (!e || typeof e !== 'object' || typeof e.ev !== 'string') continue;
      const t = Number.isFinite(e.t) ? e.t : 0, index = i + 1;
      const sessionKey = (typeof e.agent === 'string' ? e.agent : '') + ':' + (typeof e.session === 'string' ? e.session : '');
      if ((e.ev === 'tool.start' || e.ev === 'mcp.start') && typeof e.call === 'string' && e.call) {
        if (openCalls.size >= CALL_CAP) openCalls.delete(openCalls.keys().next().value);
        openCalls.set(sessionKey + '\0' + e.call, { tool: typeof e.tool === 'string' ? e.tool : '', server: typeof e.server === 'string' ? e.server : '' });
      } else if (e.ev === 'tool.end' || e.ev === 'mcp.end') {
        const key = typeof e.call === 'string' && e.call ? sessionKey + '\0' + e.call : '';
        const started = key ? openCalls.get(key) : undefined;
        if (key) openCalls.delete(key);
        if (e.ok === false) {
          const tool = (typeof e.tool === 'string' && e.tool) || started?.tool || 'tool';
          const server = (typeof e.server === 'string' && e.server) || started?.server || '';
          raw.push({ index, t, kind: 'failed', label: cleanText('Failed: ' + (e.ev === 'mcp.end' && server ? server + ' / ' + tool : tool), TITLE_MAX) });
        }
      } else if (e.ev === 'wait.start') {
        const tool = typeof e.tool === 'string' && e.tool ? ': ' + e.tool : '';
        const label = e.why === 'permission' ? 'Waiting for permission' + tool : e.why === 'question' ? 'Waiting for answer' + tool : 'Waiting (idle)';
        raw.push({ index, t, kind: 'wait', label: cleanText(label, TITLE_MAX) });
      } else if (e.ev === 'subagent.start') {
        raw.push({ index, t, kind: 'subagent', label: cleanText('Subagent: ' + ((typeof e.type === 'string' && e.type) || (typeof e.sub === 'string' && e.sub) || 'subagent'), TITLE_MAX) });
      } else if (e.ev === 'resource.touch' && e.kind === 'file' && e.op === 'write') {
        const rawPath = typeof e.path === 'string' ? e.path : (e.path && typeof e.path.path === 'string' ? e.path.path : '');
        const outside = typeof e.path !== 'string';
        if (!rawPath || (!outside && (!e.ws || typeof e.ws !== 'string'))) continue;
        const filePath = outside ? rawPath : rawPath.replace(/\\/g, '/').replace(/^\.\//, '');
        const clashKey = (outside ? '(outside)' : e.ws) + '|' + filePath;
        let who = writers.get(clashKey);
        if (!who) { if (writers.size >= WRITER_CAP) writers.delete(writers.keys().next().value); writers.set(clashKey, who = new Set()); }
        if (who.size > 0 && !who.has(sessionKey)) {
          const shown = outside ? cleanText(e.path?.name || 'outside file', 60) : (filePath.length > 60 ? '...' + filePath.slice(-57) : filePath);
          raw.push({ index, t, kind: 'clash', label: cleanText('File clash: ' + (shown || 'file'), TITLE_MAX) });
        }
        who.add(sessionKey);
      } else if (e.ev === 'clash') {
        const safeLabel = typeof e.path === 'string' && !isAbsPath(e.path) && !e.path.startsWith('~') && !/^[A-Za-z]:/.test(e.path) ? e.path : 'file';
        raw.push({ index, t, kind: 'clash', label: cleanText('File clash: ' + safeLabel, TITLE_MAX) });
      }
    }
    return boundMarkers(raw, maxMarkers);
  }

  function buildBundle(events, meta = {}, opts = {}) {
    if (!Array.isArray(events)) throw new TypeError('replay events must be an array');
    if (meta != null && (!isPlain(meta) || hasForbidden(meta))) throw new TypeError('replay metadata must be a plain object');
    const clean = [];
    const sanitizeOpts = opts.safeId || opts.safeName ? opts : { ...opts, maps: { ids: new Map(), names: new Map() } };
    for (const raw of events) { const e = sanitizeEvent(raw, sanitizeOpts); if (e) clean.push(e); }
    const truncated = clean.length > MAX_EVENTS, bounded = truncated ? clean.slice(-MAX_EVENTS) : clean;
    const exportedAt = cleanExportedAt(meta?.exportedAt) || new Date().toISOString();
    let agent;
    if (meta?.agent !== undefined) {
      if (typeof meta.agent !== 'string' || !AGENTS.has(meta.agent)) {
        if (!opts.lenientAgent) throw new Error('unknown agent "' + String(meta.agent) + '"');
      } else agent = meta.agent;
    }
    if (!agent && bounded.length > 0 && bounded.every(e => e.agent === bounded[0].agent)) agent = bounded[0].agent;
    const title = typeof meta?.title === 'string' ? cleanText(meta.title, TITLE_MAX) : '';
    const hasCut = typeof meta?.cut === 'boolean' || truncated;
    return {
      v: BUNDLE_VERSION, kind: BUNDLE_KIND, exportedAt,
      ...(agent && { agent }), ...(title && { title }), ...(hasCut && { cut: Boolean(meta?.cut) || truncated }),
      events: bounded
    };
  }

  function defaultFilename(bundle) {
    const base = (typeof bundle?.title === 'string' && bundle.title) || (typeof bundle?.agent === 'string' && bundle.agent) || 'session';
    const slug = base.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'session';
    return (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(slug) ? 'session-' + slug : slug) + '.wyarden-replay.json';
  }

  if (isNode) {
    module.exports = {
      BUNDLE_VERSION, BUNDLE_KIND, MAX_EVENTS, MAX_BYTES, MAX_MARKERS, TITLE_MAX, AGENTS, FORBIDDEN_KEYS,
      isPlain, hasForbidden, hasForbiddenKeysDeep, cleanText, cleanExportedAt, sanitizeEvent, boundMarkers, extractMarkers, buildBundle, defaultFilename
    };
    return;
  }

  /* ---------- browser replay host ---------- */

  const hostApi = typeof window.acquireVsCodeApi === 'function' ? window.acquireVsCodeApi() : null;
  const $ = id => document.getElementById(id), send = msg => window.Monitor3D.feed.handle(Object.assign({ v: 1 }, msg));
  const SCOPE = 'all', JUMP = 200, STEP_MIN = 40, STEP_MAX = 1200, SPEEDS = [1, 4, 16];

  let data = {};
  try {
    const parsed = JSON.parse($('replay-data').textContent, (k, v) => (FORBIDDEN_KEYS.has(k) ? undefined : v));
    if (isPlain(parsed)) data = parsed;
  } catch {}
  const events = Array.isArray(data.events) ? data.events.filter(e => e && typeof e === 'object' && typeof e.ev === 'string') : [];
  let saved = { v: 1, look: 'nexus', themes: {}, kind: data.kind === 'light' ? 'light' : 'dark', motion: !matchMedia('(prefers-reduced-motion: reduce)').matches };
  let ready = false, cursor = 0, playing = false, timer = 0, speed = 0;
  let replayThemes = data.themes && typeof data.themes === 'object' ? Object.assign({}, data.themes) : {};
  const markers = extractMarkers(events);

  const buildRedactedBundle = () => buildBundle(events, { agent: data.agent, title: data.title, cut: data.cut }, { lenientAgent: true });

  function rebuild(n) {
    const model = M.create({ trackView: false });
    for (let i = 0; i < n; i++) try { model.apply(events[i]); } catch {}
    cursor = n;
    send({ type: 'records', scope: SCOPE, records: [{ ctl: 'snapshot', scope: SCOPE, state: model.serialize() }] });
  }
  function seek(n) {
    n = Math.max(0, Math.min(events.length, Math.round(n)));
    if (n < cursor || n - cursor > JUMP) rebuild(n);
    else if (n > cursor) { send({ type: 'records', scope: SCOPE, records: events.slice(cursor, n) }); cursor = n; }
    show();
  }
  const jumpMarker = dir => {
    const m = dir < 0 ? [...markers].reverse().find(x => x.index < cursor) : markers.find(x => x.index > cursor);
    if (m) { stop(); seek(m.index); }
    return m || null;
  };
  const prevMarker = () => jumpMarker(-1), nextMarker = () => jumpMarker(1);

  function exportReplay() {
    const bundle = buildRedactedBundle();
    if (hostApi && typeof hostApi.postMessage === 'function') { hostApi.postMessage({ v: 1, type: 'exportReplay', bundle }); return bundle; }
    const url = URL.createObjectURL(new Blob([JSON.stringify(bundle, null, 2) + '\n'], { type: 'application/json' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: defaultFilename(bundle), hidden: true });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('Exported redacted replay (' + bundle.events.length + ' events).');
    return bundle;
  }

  function gap() {
    const a = events[cursor - 1], b = events[cursor];
    return Math.max(STEP_MIN, Math.min(STEP_MAX, (a && b && Number.isFinite(a.t) && Number.isFinite(b.t) ? b.t - a.t : STEP_MIN) / SPEEDS[speed]));
  }
  function tick() {
    timer = 0;
    if (!playing) return;
    seek(cursor + 1);
    if (cursor >= events.length) return stop();
    timer = setTimeout(tick, gap());
  }
  function play() { if (cursor >= events.length) rebuild(0); playing = true; clearTimeout(timer); timer = setTimeout(tick, STEP_MIN); show(); }
  function stop() { playing = false; clearTimeout(timer); timer = 0; show(); }

  const two = n => String(n).padStart(2, '0'), validTime = t => Number.isFinite(t) && Math.abs(t) <= 8.64e15;
  const clock = t => { const d = new Date(t); return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`; };
  const day = t => new Date(t).toLocaleDateString(undefined, { dateStyle: 'medium' });
  const el = (tag, props, attrs, on) => {
    const node = Object.assign(document.createElement(tag), props || {});
    for (const [k, v] of Object.entries(attrs || {})) node.setAttribute(k, v);
    if (on) for (const [k, fn] of Object.entries(on)) node.addEventListener(k, fn);
    return node;
  };
  let bar = null, playButton = null, speedButton = null, prevMarkButton = null, nextMarkButton = null, slider = null, readout = null;
  const markerButtons = [];

  function build() {
    bar = el('div', { className: 'replay-bar' }, { role: 'group', 'aria-label': 'Replay' });
    const first = events[0], when = first && validTime(first.t) ? ' on ' + day(first.t) : '';
    const fallbackTitle = typeof data.agent === 'string' && Object.prototype.hasOwnProperty.call(AGENT_LABEL, data.agent)
      ? 'a ' + AGENT_LABEL[data.agent] + ' session' : 'a session';
    const note = el('p', {
      className: 'replay-note',
      textContent: 'Replay of “' + (typeof data.title === 'string' && data.title ? data.title : fallbackTitle) + '”' + when +
        ', from its record. Nothing here reaches your agents.' + (data.cut ? ' The record was too long to read whole: the replay starts part way in.' : '')
    });
    playButton = el('button', { type: 'button', id: 'replay-play' }, null, { click: () => (playing ? stop() : play()) });
    speedButton = el('button', { type: 'button', id: 'replay-speed' }, null, { click: () => { speed = (speed + 1) % SPEEDS.length; show(); } });
    prevMarkButton = el('button', { type: 'button', id: 'replay-prev-mark', textContent: '‹ Mark', title: 'Jump to previous timeline marker' }, { 'aria-label': 'Previous timeline marker' }, { click: prevMarker });
    const scrubber = el('div', { className: 'replay-scrubber' });
    const markersBar = el('div', { id: 'replay-markers', className: 'replay-markers' }, { role: 'group', 'aria-label': 'Timeline markers' });
    markerButtons.length = 0;
    for (const m of markers) {
      const btn = el('button', {
        type: 'button', className: 'replay-marker replay-marker-' + m.kind,
        title: (validTime(m.t) ? clock(m.t) + ' · ' : '') + m.label + ' (step ' + m.index + ')'
      }, { 'aria-label': m.label + ' at step ' + m.index, 'aria-pressed': 'false' }, { click: () => { stop(); seek(m.index); } });
      btn.dataset.kind = m.kind; btn.dataset.index = String(m.index);
      btn.style.left = (events.length > 0 ? (m.index / events.length) * 100 : 0).toFixed(3) + '%';
      markersBar.append(btn); markerButtons.push(btn);
    }
    slider = el('input', { type: 'range', id: 'replay-at', min: '0', max: String(events.length), step: '1' }, { 'aria-label': 'Step through the session' }, { input: () => { stop(); seek(Number(slider.value)); } });
    scrubber.append(markersBar, slider);
    nextMarkButton = el('button', { type: 'button', id: 'replay-next-mark', textContent: 'Mark ›', title: 'Jump to next timeline marker' }, { 'aria-label': 'Next timeline marker' }, { click: nextMarker });
    readout = el('output', { id: 'replay-time' }, { for: 'replay-at' });
    const exportButton = el('button', { type: 'button', id: 'replay-export', textContent: 'Export', title: 'Export redacted replay bundle (.wyarden-replay.json)' }, null, { click: exportReplay });
    const controls = el('div', { className: 'replay-controls' });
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
    for (const btn of markerButtons) btn.setAttribute('aria-pressed', String(Number(btn.dataset.index) === cursor));
    slider.value = String(cursor);
    const at = events[cursor - 1];
    readout.textContent = (at && validTime(at.t) ? clock(at.t) + ' · ' : '') + cursor + ' of ' + events.length;
  }

  function workspaces() {
    const start = events.find(e => e.ev === 'session.start') || events[0];
    const key = typeof start?.ws === 'string' ? start.ws : '';
    const name = (typeof start?.root?.name === 'string' ? start.root.name : typeof start?.space === 'string' ? start.space : '') || 'Replay';
    send({ type: 'workspaces', list: key ? [{ key, name, windows: 0, sessions: 1, needs: 0 }] : [], scope: SCOPE, hidden: 0, here: [], total: 1, totalNeeds: 0 });
  }
  function begin() {
    ready = true;
    send({ type: 'hub', mode: 'entomatica', connected: true, status: 'connected', state: 'up', role: 'hub', collectors: {} });
    send({ type: 'look', kind: saved.kind });
    if (data.themes && typeof data.themes === 'object') send({ type: 'themes', themes: data.themes });
    workspaces(); build(); rebuild(events.length); show();
  }
  let toastBox = null, toastTimer = 0;
  function toast(text) {
    if (!toastBox) {
      const stage = document.querySelector('.stage');
      if (!stage) return;
      toastBox = el('p', { className: 'wy-toast' }, { role: 'status' });
      stage.append(toastBox);
    }
    toastBox.textContent = text; toastBox.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { toastBox.hidden = true; }, 4200);
  }
  function respond(m) {
    if (!m || typeof m !== 'object') return;
    if (m.type === 'ready') { if (!ready) begin(); else { rebuild(cursor); workspaces(); show(); } }
    else if (m.type === 'scope') { rebuild(cursor); workspaces(); }
    else if (m.type === 'thinking') {
      const id = typeof m.target?.id === 'string' ? m.target.id : '';
      if (!id) return;
      send({ type: 'session-content', id, messages: [], commands: [], tools: [], whole: true });
      send({ type: 'thinking', id, state: 'none', thoughts: [], recorded: 0, unrecorded: 0, more: 0, whole: true });
    } else if (m.type === 'call-details' && m.request != null) send({ type: 'call-details', request: m.request });
    else if (m.type === 'file-history' && m.request != null) send({ type: 'file-history', request: m.request, edits: null });
    else if (m.type === 'theme-colours' && typeof m.theme === 'string' && THEME_ID_RE.test(m.theme) && isPlain(m.colours) && !hasForbiddenKeysDeep(m.colours)) {
      const prev = Object.prototype.hasOwnProperty.call(replayThemes, m.theme) && isPlain(replayThemes[m.theme]) ? replayThemes[m.theme] : {}, next = { ...prev };
      for (const [k, v] of Object.entries(m.colours)) {
        if (FORBIDDEN_KEYS.has(k)) continue;
        next[k] = isPlain(v) ? { ...(isPlain(prev[k]) ? prev[k] : {}), ...v } : v;
      }
      replayThemes = { ...replayThemes, [m.theme]: next };
      send({ type: 'themes', themes: replayThemes });
    } else if (m.type === 'theme-reset' && typeof m.theme === 'string' && THEME_ID_RE.test(m.theme)) {
      const next = { ...replayThemes }; delete next[m.theme]; replayThemes = next;
      send({ type: 'themes', themes: replayThemes });
    } else if (m.type === 'settings-open') toast('Replay mode: open Entomatica Settings → Add-ons to configure Wyarden.');
    else if (m.type === 'act' || m.type === 'theme-edit') toast('This is a replay of a session that has ended: open the live monitor for active sessions.');
  }

  document.documentElement.dataset.replay = 'on';
  let acquired = false;
  window.acquireVsCodeApi = () => {
    if (acquired) throw new Error('The replay host was already acquired.');
    acquired = true;
    return { getState: () => saved, setState: next => { saved = next; },
      postMessage: message => queueMicrotask(() => { try { respond(message); } catch (e) { console.warn(e); } }) };
  };
  window.WyReplay = { seek, play, stop, prevMarker, nextMarker, exportBundle: buildRedactedBundle,
    get at() { return cursor; }, get length() { return events.length; }, get markers() { return markers.slice(); } };
})();
