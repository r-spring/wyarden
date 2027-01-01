/* Wyarden: demo stand-in for the extension host (editor demo tab & website stage remote). */
(() => {
  'use strict';
  const S = window.WyScenario, I = window.WyInspection, M = window.MonitorModel;
  const editor = typeof window.acquireVsCodeApi === 'function';
  const params = new URLSearchParams(editor ? '' : location.search);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const PREROLL = 9.4, HOLD = 2.6, TICK = 80, WS_LIST = Object.values(S.WS), SIM_EPOCH = 1795689600000;
  const $ = id => document.getElementById(id), page = () => window.Monitor3D, send = m => page().feed.handle({ v: 1, ...m });

  const SAFE_ID = /^[a-z0-9][a-z0-9-]{0,39}$/, FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);
  const safeId = (v, fallback) => (typeof v === 'string' && SAFE_ID.test(v) && !FORBIDDEN.has(v) ? v : fallback);
  const isPlain = v => v !== null && typeof v === 'object' && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
  const hasBadKeys = v => isPlain(v) && Object.getOwnPropertyNames(v).some(k => FORBIDDEN.has(k) || (isPlain(v[k]) && Object.getOwnPropertyNames(v[k]).some(sk => FORBIDDEN.has(sk))));

  let saved = { v: 1, look: safeId(params.get('look'), 'nexus'), themes: {}, kind: 'dark', motion: !reduced };
  const initTheme = safeId(params.get('theme'), '');
  if (initTheme) saved.themes[saved.look] = initTheme;

  let ready = false, wired = false, mode = 'story', scope = 'all', T = 0, cursor = 0, dropCursor = 0, base = Date.now(), seq = 0;
  let playing = false, speed = 1, timer = 0, shotTimer = 0, lastWall = 0, asleep = false, world = null;
  let watch = '', fileWatch = null, lastContent = '', lastThinking = '', lastFiles = '';
  let auto = !editor && !reduced && params.get('auto') !== '0', chapter = '', camTween = 0, driftFrame = 0;
  let simFeed = null, simOptions = { seed: 11, agents: 4, load: 'busy' }, simGen = 0, injSeq = 0, demoOwn = {}, simCount = 0, simLog = [];
  const injTimers = new Set(), listeners = { event: new Set(), state: new Set(), ready: new Set() };
  const out = (kind, payload) => { for (const fn of listeners[kind]) try { fn(payload); } catch (e) { console.warn(e); } };

  const stamp = item => { const w = S.WHO[item.who]; return { v: 1, agent: w.agent, session: w.session, ws: S.WS[w.ws].key, t: base + Math.round(item.at * 1000), seq: ++seq, ...item.e }; };
  const shown = ws => scope === 'all' || ws === scope;
  const snapshot = model => send({ type: 'records', scope, records: [{ ctl: 'snapshot', scope, state: model.serialize() }] });

  function rebuild(to) {
    const model = M.create({ trackView: false }); world = M.create({ trackView: false }); seq = cursor = dropCursor = 0;
    for (; cursor < S.timeline.length && S.timeline[cursor].at <= to; cursor++) { const e = stamp(S.timeline[cursor]); world.apply(e); if (shown(e.ws)) model.apply(e); }
    for (; dropCursor < S.drops.length && S.drops[dropCursor].at <= to; dropCursor++) { const k = S.key(S.drops[dropCursor].who); world.drop(k); model.drop(k); }
    T = to; snapshot(model); workspaces(); readouts(true);
  }
  function advance(to) {
    let structure = false;
    for (; cursor < S.timeline.length && S.timeline[cursor].at <= to; cursor++) {
      const item = S.timeline[cursor], e = stamp(item);
      world.apply(e); if (shown(e.ws)) send({ type: 'records', scope, records: [e] });
      if (/^(session|wait|turn)\./.test(e.ev)) structure = true;
      if (e.ev === 'session.start' && auto && !chapter) shot({ wide: true }, 900);
      tape(e, S.WHO[item.who]);
    }
    for (; dropCursor < S.drops.length && S.drops[dropCursor].at <= to; dropCursor++) {
      const key = S.key(S.drops[dropCursor].who); world.drop(key); structure = true;
      send({ type: 'records', scope, records: [{ ctl: 'drop', key, why: 'ended' }] });
    }
    if (structure) workspaces();
    readouts(false);
  }
  function workspaces() {
    const count = new Map(WS_LIST.map(w => [w.key, { sessions: 0, needs: 0 }]));
    const idleByScope = { all: 0 };
    for (const s of world.sessions.values()) {
      const n = world.nodes.get(s.agentId), c = n && count.get(n.ws);
      if (!c) continue;
      c.sessions++;
      if (n.status === 'needs') c.needs++;
      if (!s.ended && M.isIdleParent(n)) { idleByScope.all++; idleByScope[n.ws] = (idleByScope[n.ws] || 0) + 1; }
    }
    const list = WS_LIST.map(w => ({ key: w.key, name: w.name, windows: 1, apps: w.apps, folders: w.folders, ...count.get(w.key) }));
    send({ type: 'workspaces', list, scope, idleByScope, hidden: 0, own: S.WS.store.key, here: [S.WS.store.key], total: list.reduce((n, w) => n + w.sessions, 0), totalNeeds: list.reduce((n, w) => n + w.needs, 0) });
  }
  const AGENT_NAMES = { claude: 'Claude Code', codex: 'Codex', grok: 'Grok Build', antigravity: 'Antigravity', gemini: 'Gemini CLI' };
  function tape(e, w) {
    if (!listeners.event.size) return;
    const line = { agent: e.agent, name: w ? w.name : (Object.prototype.hasOwnProperty.call(AGENT_NAMES, e.agent) ? AGENT_NAMES[e.agent] : e.agent), ev: e.ev, t: e.t };
    if (e.ev === 'tool.start') { line.verb = e.tool; line.kind = e.class || 'other'; }
    else if (e.ev === 'tool.end') { line.verb = e.tool; line.ok = e.ok; line.ms = e.ms; }
    else if (e.ev === 'mcp.start') { line.verb = e.server + ' / ' + e.tool; line.kind = 'mcp'; }
    else if (e.ev === 'mcp.end') { line.verb = e.server + ' / ' + e.tool; line.ok = e.ok; line.ms = e.ms; }
    else if (e.ev === 'resource.touch') { line.verb = e.op; line.what = typeof e.path === 'string' ? e.path : e.url || (e.kind === 'search' ? 'web search' : ''); }
    else if (e.ev === 'subagent.start' || e.ev === 'subagent.stop') { line.verb = 'subagent ' + (e.type || ''); if (e.ev === 'subagent.stop') line.ok = true; }
    else if (e.ev === 'wait.start' && e.why !== 'idle') { line.verb = e.why === 'permission' ? 'needs approval' : 'asks a question'; line.needs = true; }
    else if (e.ev === 'session.start' || e.ev === 'session.end') line.verb = e.ev === 'session.start' ? 'session started' : 'session ended';
    else if (e.ev === 'turn.end') line.verb = 'turn ' + e.outcome;
    else return;
    out('event', line);
  }

  const whoOf = sk => Object.keys(S.WHO).find(who => S.key(who) === sk) || '';
  function sessionContent(id) {
    const [, a, s, sub = ''] = id.split(':'), who = whoOf(a + ':' + s);
    if (mode !== 'story' || !who) return { messages: [], commands: [], tools: [], whole: true };
    const messages = (S.talk[sub || who] || []).filter(m => m[0] <= T).map(m => ({ role: m[1], text: m[2], at: base + Math.round(m[0] * 1000) })).reverse(), commands = [];
    for (const [call, c] of S.calls) {
      const r = S.recorded[call];
      if (c.who !== who || c.by !== sub || c.start > T || !r?.shell) continue;
      commands.unshift({ call, command: r.command, output: c.end <= T ? r.output : undefined, at: base + Math.round(c.start * 1000), ...(c.end <= T ? { end: base + Math.round(c.end * 1000) } : {}) });
    }
    return { messages, commands, tools: [], whole: true };
  }
  function thinkingOf(id) {
    const [, a, s, sub = ''] = id.split(':'), who = whoOf(a + ':' + s), none = { state: 'none', thoughts: [], recorded: 0, unrecorded: 0, more: 0, whole: true };
    if (mode !== 'story' || !who || sub) return none;
    if (who === 'codex') { const n = [...S.calls.values()].filter(c => c.who === 'codex' && c.start <= T).length; return n ? { ...none, state: 'unrecorded', unrecorded: n } : none; }
    const thoughts = (S.thinking[who] || []).filter(x => x[0] <= T).map(x => ({ at: base + Math.round(x[0] * 1000), text: x[1] })).reverse();
    return thoughts.length ? { ...none, state: 'recorded', thoughts, recorded: thoughts.length } : none;
  }
  const fileHistory = id => (mode !== 'story' ? [] : S.edits.filter(x => S.resourceId(x.who, x.path) === id && S.calls.get(x.call).end <= T).map(x => ({ label: x.label, at: base + Math.round(S.calls.get(x.call).end * 1000), diff: x.diff })).reverse());
  function callDetails(m) {
    const r = mode === 'story' && S.recorded[m.call], c = S.calls.get(m.call);
    if (!r || !c || c.start > T) return {};
    const fields = { input: r.shell ? { command: r.command } : r.input, shell: r.shell, command: r.command, ...(c.end <= T ? { output: r.output, ...(r.native && { native: r.native }) } : {}) };
    return { presentation: I.presentation(fields, m.tool || c.tool), ...(fields.input !== undefined && { input: I.displayText(fields.input) }), ...(fields.output !== undefined && { output: I.displayText(fields.output) }) };
  }
  function readouts(force) {
    if (watch) {
      const content = sessionContent(watch), a = JSON.stringify(content);
      if (force || a !== lastContent) { lastContent = a; send({ type: 'session-content', id: watch, ...content }); }
      const thinking = thinkingOf(watch), b = JSON.stringify(thinking);
      if (force || b !== lastThinking) { lastThinking = b; send({ type: 'thinking', id: watch, ...thinking }); }
    }
    if (fileWatch) {
      const edits = fileHistory(fileWatch.id), c = JSON.stringify(edits);
      if (force || c !== lastFiles) { lastFiles = c; send({ type: 'file-history', request: fileWatch.request, edits }); }
    }
  }

  let toastBox = null, toastTimer = 0;
  function toast(text) {
    if (!toastBox) {
      const stage = document.querySelector('.stage');
      if (!stage) return;
      toastBox = document.createElement('p'); toastBox.className = 'wy-toast'; toastBox.setAttribute('role', 'status'); stage.append(toastBox);
    }
    toastBox.textContent = text; toastBox.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { toastBox.hidden = true; }, 4200);
  }
  function respond(m) {
    if (m.type === 'ready') return begin();
    if (m.type === 'scope') { scope = typeof m.scope === 'string' ? m.scope : 'all'; if (mode === 'story') rebuild(T); else simSnapshot(); return state(); }
    if (m.type === 'thinking') { watch = m.target ? m.target.id : ''; lastContent = lastThinking = ''; return readouts(true); }
    if (m.type === 'file-history') { fileWatch = m.target ? { id: m.target, request: m.request } : null; lastFiles = ''; return readouts(true); }
    if (m.type === 'call-details') { if (m.target) send({ type: 'call-details', request: m.request, ...callDetails(m) }); return; }
    if (m.type === 'act') return toast((editor ? 'This is a demo. For a real session, this ' : 'In Entomatica, this ') + (m.action === 'open' ? (m.diff ? 'opens the file diff beside the monitor.' : 'opens the file beside the monitor.') : 'focuses the session in Entomatica.'));
    if (m.type === 'theme-edit') return toast(editor ? 'This is a demo: open the live monitor to edit theme files.' : 'In Entomatica, this saves custom theme colours in your Wyarden add-on data.');
    if (m.type === 'session-older') { if (watch) send({ type: 'session-older', id: watch, more: false, messages: [], commands: [], tools: [] }); return; }
    if (m.type === 'demo') return backToStory();
    if (m.type === 'settings-open') return toast('This is a demo: open Entomatica Settings → Add-ons to configure Wyarden.');
    if (m.type === 'theme-colours' && safeId(m.theme, '') && isPlain(m.colours) && !hasBadKeys(m.colours)) {
      const prev = Object.prototype.hasOwnProperty.call(demoOwn, m.theme) && isPlain(demoOwn[m.theme]) ? demoOwn[m.theme] : {}, next = { ...prev };
      for (const [k, v] of Object.entries(m.colours)) {
        if (FORBIDDEN.has(k)) continue;
        next[k] = isPlain(v) ? { ...(isPlain(prev[k]) ? prev[k] : {}), ...v } : v;
      }
      demoOwn = { ...demoOwn, [m.theme]: next }; send({ type: 'themes', themes: demoOwn });
    } else if (m.type === 'theme-reset' && safeId(m.theme, '')) {
      const next = { ...demoOwn }; delete next[m.theme]; demoOwn = next; send({ type: 'themes', themes: demoOwn });
    } else if (m.type === 'select') state();
  }

  /* ---------- clock & camera ---------- */

  const clearShot = () => { clearTimeout(shotTimer); shotTimer = 0; };
  const deferShot = (what, ms, delay) => { clearShot(); shotTimer = setTimeout(() => { shotTimer = 0; if (auto && !asleep && !document.hidden) shot(what, ms); }, delay); };

  function begin() {
    ready = true;
    send({ type: 'hub', mode: 'entomatica', connected: true, status: 'connected', state: 'up', role: 'hub', boardsCount: WS_LIST.length, collectors: { claude: { state: 'installed', folders: 1, installed: 1 }, codex: { state: 'installed', folders: 1 }, grok: { state: 'installed', folders: 1 }, antigravity: { state: 'installed', folders: 1 }, gemini: { state: 'installed', folders: 1 } } });
    if (params.get('mode') === 'sim') startSim({});
    else {
      const at = Number(params.get('t'));
      rebuild(Number.isFinite(at) && params.has('t') ? Math.max(0, Math.min(S.DURATION, at)) : PREROLL);
      if (params.get('play') !== '0') play();
      if (auto) deferShot({ wide: true }, 0, 60);
    }
    if (!wired) {
      wired = true;
      for (const type of ['pointerdown', 'wheel', 'keydown']) $('scene')?.addEventListener(type, () => setAuto(false), { passive: true });
      document.addEventListener('visibilitychange', wake);
    }
    out('ready', api); state();
  }
  const running = () => playing && !asleep && !document.hidden;
  function wake() {
    clearTimeout(timer); timer = 0;
    if (simFeed) { if (running()) simFeed.start(); else simFeed.pause(); }
    if (running()) { lastWall = performance.now(); timer = setTimeout(pump, TICK); drift(); }
    else {
      clearShot(); cancelAnimationFrame(camTween);
      if (auto && chapter && !asleep && !document.hidden) drift(); else cancelAnimationFrame(driftFrame);
    }
  }
  function pump() {
    timer = 0; if (!running()) return;
    const now = performance.now();
    if (mode === 'story') { T += (now - lastWall) / 1000 * speed; advance(Math.min(T, S.DURATION)); if (T >= S.DURATION + HOLD) { base = Date.now(); rebuild(0); if (auto) shot({ wide: true }, 0); } }
    lastWall = now; state(); timer = setTimeout(pump, TICK);
  }
  const play = () => { playing = true; chapter = ''; wake(); state(); }, pause = () => { playing = false; wake(); state(); };
  function seek(to) { if (!Number.isFinite(to)) return; if (mode !== 'story') story(); rebuild(Math.max(0, Math.min(S.DURATION, to))); state(); }
  function setSpeed(v) { speed = [.5, 1, 2, 4].includes(v) ? v : 1; if (simFeed) simFeed.setSpeed(speed); state(); }
  const sleep = on => { asleep = !!on; wake(); };

  const cameraNow = () => { const c = page().view.camera; return { yaw: c.yaw, pitch: c.pitch, distance: c.distance, target: c.target.slice() }; };
  function tween(to, ms) {
    cancelAnimationFrame(camTween);
    const view = page().view, from = cameraNow(), start = performance.now();
    const turn = ((to.yaw - from.yaw + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
    if (!ms || reduced) { Object.assign(view.camera, to, { target: to.target.slice() }); view.redraw.request('input'); return; }
    const step = now => {
      const p = Math.min(1, (now - start) / ms), k = p < .5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2, c = view.camera;
      c.yaw = from.yaw + turn * k; c.pitch = from.pitch + (to.pitch - from.pitch) * k;
      c.distance = Math.exp(Math.log(from.distance) + (Math.log(to.distance) - Math.log(from.distance)) * k);
      c.target = from.target.map((v, i) => v + (to.target[i] - v) * k);
      view.redraw.request('input'); if (p < 1) camTween = requestAnimationFrame(step);
    };
    camTween = requestAnimationFrame(step);
  }
  function shot(what, ms) {
    const view = page().view, model = page().model;
    if (view.isolated != null) return;
    const ids = what.nodes || (what.node ? [what.node] : []), found = [...new Set(ids.map(id => model.nodes.get(id)).filter(n => n && n.col >= 0).map(n => n.col))];
    const cols = found.length ? found : undefined, keep = { ...view.camera, target: view.camera.target.slice() };
    if (cols) view.frame(cols, false); else view.frame();
    const want = cameraNow(); view.camera = keep;
    want.distance *= cols ? 1.18 : .84; tween(want, ms);
  }
  function drift() {
    cancelAnimationFrame(driftFrame);
    let last = performance.now();
    const moving = () => auto && !asleep && !document.hidden && (playing || !!chapter);
    const step = now => {
      if (!moving()) return;
      const dt = Math.min(.1, (now - last) / 1000); last = now;
      if (!page().view.canvas.classList.contains('dragging')) page().view.orbit(.045 * dt * (chapter ? .4 : 1), 0);
      driftFrame = requestAnimationFrame(step);
    };
    if (moving()) driftFrame = requestAnimationFrame(step);
  }
  function setAuto(on) {
    if (auto === !!on) return;
    auto = !!on && !reduced;
    if (auto) { shot({ wide: true }, 700); drift(); } else { clearShot(); cancelAnimationFrame(driftFrame); cancelAnimationFrame(camTween); }
    state();
  }

  /* ---------- tour & sandbox ---------- */

  const press = (id, on) => { const b = $(id); if (b && !b.disabled && (b.getAttribute('aria-pressed') === 'true') !== on) b.click(); };
  function select(id, tab) {
    if (!id || !page().model.nodes.has(id)) { page().select('', 'keys'); return false; }
    const before = cameraNow(); page().select(id, 'scene'); Object.assign(page().view.camera, before);
    if (tab) document.querySelector('#inspector [data-inspector-control="' + tab + '"]')?.click();
    return true;
  }
  function show(key) {
    const c = S.chapters.find(x => x.key === key);
    if (!c || !ready) return;
    if (mode !== 'story') story();
    scope = 'all'; playing = false; wake(); press('isolate', false); press('spread', false);
    rebuild(c.at); chapter = key;
    const id = c.node || (c.find && c.find(page().model)) || '';
    select(id, c.tab);
    if (c.thinking) queueMicrotask(() => { const box = $('thinking'); if (box && chapter === key) box.open = true; });
    if (c.isolate) press('isolate', true); else if (c.spread) press('spread', true);
    else shot(c.pair ? { nodes: c.pair } : c.wide || !id ? { wide: true } : { node: id }, 850);
    drift(); state();
  }
  function free() { if (!ready) return; chapter = ''; press('isolate', false); press('spread', false); page().select('', 'keys'); play(); if (auto) shot({ wide: true }, 700); }

  const SIM_WS = { w1: S.WS.store, w2: S.WS.app, w3: S.WS.docs };
  const SIM_MODEL = { claude: ['claude-opus-5-5', 'xhigh'], codex: ['gpt-6.2-astra', 'high'], grok: ['grok-4.7-build-fast', 'high'], antigravity: ['gemini-4-carbon-high', ''], gemini: ['gemini-4-carbon-high', ''] };
  const SIM_TITLES = ['Fix the checkout total', 'Add dark mode to settings', 'Rewrite the install guide', 'Retry failed jobs once', 'Speed up the search index', 'Migrate auth to sessions',
    'Tidy the release script', 'Cover the queue with tests', 'Trace the flaky login test', 'Update the API reference', 'Cache the theme tokens', 'Rename the events module'];
  function decorate(e) {
    const w = SIM_WS[e.ws] || S.WS.store; e.ws = w.key;
    if (e.ev === 'session.start') { const [model, effort] = SIM_MODEL[e.agent] || ['claude-opus-5-5', '']; Object.assign(e, { root: { name: w.name }, space: w.name, title: SIM_TITLES[simCount++ % SIM_TITLES.length], model }, effort && { effort }); }
    return e;
  }
  function deliver(e) {
    try { world.apply(e); } catch { return; }
    simLog.push(e); if (simLog.length > 20000) simLog.splice(0, 5000);
    if (shown(e.ws)) send({ type: 'records', scope, records: [e] });
    if (/^(session|wait|turn)\./.test(e.ev)) workspaces();
    tape(e, null);
  }
  function simSnapshot() {
    const model = M.create({ trackView: false });
    for (const e of simLog) if (shown(e.ws)) try { model.apply(e); } catch {}
    snapshot(model); workspaces();
  }
  function clearInjected() { simGen++; for (const h of injTimers) clearTimeout(h); injTimers.clear(); }
  function later(fn, ms) { const gen = simGen, h = setTimeout(() => { injTimers.delete(h); if (gen === simGen && simFeed && mode === 'sim') fn(); }, ms); injTimers.add(h); }
  function startSim(options) {
    clearInjected(); simOptions = { ...simOptions, ...options }; mode = 'sim'; chapter = ''; watch = ''; fileWatch = null;
    clearTimeout(timer); simFeed?.pause(); press('isolate', false); press('spread', false);
    world = M.create({ trackView: false }); simLog = []; simCount = 0; scope = 'all';
    simFeed = window.MonitorFeed.create({ speed, ...simOptions }); simFeed.subscribe(e => deliver(decorate(e)));
    snapshot(world); workspaces(); playing = true; simFeed.start(); simFeed.warm(5000); wake();
    if (auto) deferShot({ wide: true }, 600, 60);
    state();
  }
  function story() { clearInjected(); simFeed?.pause(); simFeed = null; mode = 'story'; base = Date.now(); }
  const backToStory = () => { story(); rebuild(PREROLL); play(); if (auto) shot({ wide: true }, 600); };
  function inject(kind) {
    if (mode !== 'sim' || !world || !simFeed) return;
    const live = [...world.sessions.values()].filter(s => !s.ended); if (!live.length) return;
    const s = live[Math.floor(Math.random() * live.length)], agent = world.nodes.get(s.agentId);
    const e = extra => ({ v: 1, t: SIM_EPOCH + Math.round(simFeed.simTime()), agent: s.kind, session: s.session, ws: agent.ws, grade: 'exact', src: 'hook:PreToolUse', ...extra });
    const id = 'inj_' + Date.now().toString(36) + '_' + (++injSeq);
    const shell = { claude: 'Bash', codex: 'Bash', grok: 'run_terminal_command', antigravity: 'run_command', gemini: 'run_shell_command' }[s.kind] || 'Bash';
    if (kind === 'fail') { deliver(e({ ev: 'tool.start', call: id, tool: shell, class: 'execute' })); later(() => deliver(e({ ev: 'tool.end', src: 'hook:PostToolUseFailure', call: id, tool: shell, ok: false, error: 'exit 1', ms: 900, msGrade: 'exact' })), 900); }
    else if (kind === 'approval') { deliver(e({ ev: 'wait.start', src: 'hook:PermissionRequest', why: 'permission', tool: shell })); later(() => deliver(e({ ev: 'wait.end', grade: 'derived', src: 'hook:PostToolUse', why: 'permission', answer: 'allowed' })), 6000); }
    else if (kind === 'subagent') {
      const sub = 'a-' + injSeq, read = { claude: 'Read', codex: 'Bash', grok: 'read_file', antigravity: 'view_file', gemini: 'read_file' }[s.kind] || 'Read';
      deliver(e({ ev: 'subagent.start', src: 'hook:SubagentStart', sub, type: 'Explore' }));
      ['src/app/router.ts', 'src/app/store.ts', 'test/router.test.ts'].forEach((path, i) => {
        later(() => { deliver(e({ ev: 'tool.start', call: id + '_' + i, tool: read, class: 'read', by: sub })); deliver(e({ ev: 'resource.touch', grade: 'derived', call: id + '_' + i, kind: 'file', op: 'read', path, by: sub })); }, 400 + i * 900);
        later(() => deliver(e({ ev: 'tool.end', src: 'hook:PostToolUse', call: id + '_' + i, tool: read, ok: true, ms: 700, msGrade: 'exact', by: sub })), 1100 + i * 900);
      });
      later(() => deliver(e({ ev: 'subagent.stop', src: 'hook:SubagentStop', sub, type: 'Explore', calls: 3, ms: 3300 })), 3600);
    }
    return agent.id;
  }

  let lastState = '';
  function snapshotState() {
    const p = page(), model = p.model, counts = model.classCounts(), look = p.view.look, pal = look.palette;
    let open = 0, needs = 0, failed = 0;
    for (const s of model.sessions.values()) { open += s.calls.size; const n = model.nodes.get(s.agentId); if (n) { if (n.status === 'needs') needs++; failed += n.failed || 0; } }
    return { mode, playing, asleep, t: T, duration: S.DURATION, speed, auto, chapter, scope, selected: p.state.selected,
      look: p.state.look, theme: look.themeId, themeName: look.themeName, kind: look.theme,
      palette: { bg: pal.bg, panel: pal.panel, line: pal.line, ink: pal.ink, accent: pal.accent },
      counts: { agent: model.sessions.size, subagent: counts.subagent || 0, tool: counts.tool || 0, resource: counts.resource || 0, mcp: counts.mcp || 0, open, needs, failed, events: world ? world.counts.events : 0 }, sim: simOptions };
  }
  function state() { if (!ready || !listeners.state.size) return; const s = snapshotState(), tx = JSON.stringify(s); if (tx !== lastState) { lastState = tx; out('state', s); } }
  function locate(id) {
    const view = page().view, hit = view.hit.find(h => h.id === id);
    if (!hit) return null;
    const r = view.canvas.getBoundingClientRect();
    return hit.x < 4 || hit.y < 4 || hit.x > r.width - 4 || hit.y > r.height - 4 ? null : { x: r.left + hit.x, y: r.top + hit.y };
  }
  function find(what) {
    const nodes = [...page().model.nodes.values()];
    if (what === 'agent') return S.agentId('claude');
    const hit = nodes.find(n => (what === 'call' && n.cls === 'tool' && n.open && !n.folded) || (what === 'file' && n.cls === 'resource' && n.file && n.open && !n.folded) || (what === 'mcp' && n.cls === 'mcp') || (what === 'needs' && n.cls === 'agent' && n.status === 'needs'))
      || nodes.find(n => (what === 'call' && n.cls === 'tool' && !n.folded) || (what === 'file' && n.cls === 'resource' && n.file && !n.folded));
    return hit ? hit.id : '';
  }

  const api = {
    on(kind, fn) { listeners[kind].add(fn); if (kind === 'ready' && ready) fn(api); if (kind === 'state' && ready) { lastState = ''; state(); } return () => listeners[kind].delete(fn); },
    get ready() { return ready; }, state: () => (ready ? snapshotState() : null),
    play, pause, toggle: () => (playing ? pause() : play()), seek, setSpeed, sleep, show, free, select, locate, find,
    look: id => { page().chooseLook(id); if (auto) deferShot({ wide: true }, 0, 30); state(); },
    theme: id => { page().chooseTheme(id); state(); }, setAuto, scopeTo: key => respond({ type: 'scope', scope: key }),
    sim: startSim, story: backToStory, inject, chrome: v => { document.documentElement.dataset.chrome = v; page().view.resize(); },
    chapters: S.chapters.map(c => c.key), workspaces: WS_LIST
  };
  window.WyStage = api;
  if (params.get('chrome')) document.documentElement.dataset.chrome = params.get('chrome');
  if (editor) {
    document.documentElement.dataset.demo = 'on';
    const b = document.createElement('p'); b.className = 'demo-banner'; b.setAttribute('role', 'note');
    b.textContent = 'Demo: invented sessions, played in this tab only. Nothing here comes from your agents or reaches them.';
    document.querySelector('.stage')?.append(b);
  }
  let acquired = false;
  window.acquireVsCodeApi = () => {
    if (acquired) throw new Error('The demo host was already acquired.');
    acquired = true;
    return {
      getState: () => saved,
      setState: next => { const moved = saved.look !== next.look || JSON.stringify(saved.themes) !== JSON.stringify(next.themes); saved = next; if (moved && ready) queueMicrotask(state); },
      postMessage: m => queueMicrotask(() => { try { respond(m); } catch (e) { console.warn(e); } })
    };
  };
})();
