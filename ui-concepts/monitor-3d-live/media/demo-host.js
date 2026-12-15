/* Wyarden: the demo's stand-in for the extension host, in the editor's demo tab and on the website.
 *
 * The demo page is the extension's own webview page (media/page.html) with its own scripts, unchanged. For a live
 * monitor the extension host answers that page; for the demo this file does, with the demo story (demo-scenario.js)
 * or, on the website, the project's seeded feed simulator (sim-feed.js). Every record goes through the page's normal
 * feed, MonitorHostFeed, so what is drawn is what the extension draws for the same events.
 *
 * In the editor (Wyarden 3D Monitor: Show Demo) this file takes the page's line to the host for itself: nothing the
 * demo page says reaches the extension or the hub, and nothing of the hub reaches the demo. A banner says it is a demo.
 *
 * It also gives the website a small remote control, window.WyStage: play, pause, seek, choose a look, show a
 * chapter of the tour. The remote only presses the page's own buttons and calls its own select().
 */
(() => {
  'use strict';
  const S = window.WyScenario, I = window.WyInspection, M = window.MonitorModel;
  // An editor's webview has its own acquireVsCodeApi; the website has none.
  const editor = typeof window.acquireVsCodeApi === 'function';
  const params = new URLSearchParams(editor ? '' : location.search);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const PREROLL = 9.4, HOLD = 2.6, TICK = 80;
  const WS_LIST = Object.values(S.WS);
  const SIM_EPOCH = 1795689600000;
  const $ = id => document.getElementById(id);
  const page = () => window.Monitor3D;
  const send = message => page().feed.handle(Object.assign({ v: 1 }, message));

  let saved = { v: 1, look: params.get('look') || 'nexus', themes: {}, kind: 'dark', motion: !reduced };
  if (params.get('theme')) saved.themes[saved.look] = params.get('theme');

  let ready = false, mode = 'story', scope = 'all';
  let T = 0, cursor = 0, dropCursor = 0, base = Date.now(), seq = 0;
  let playing = false, speed = 1, timer = 0, lastWall = 0, asleep = false;
  let world = null;                       // every session, whatever the scope: the chips count from it
  let watch = '', fileWatch = null, lastContent = '', lastThinking = '', lastFiles = '';
  // The website's camera drifts and glides on its own; the editor's stays where its owner puts it.
  let auto = !editor && !reduced && params.get('auto') !== '0', chapter = '', camTween = 0, driftFrame = 0;
  let simFeed = null, simOptions = { seed: 11, agents: 4, load: 'busy' }, simGen = 0, injSeq = 0;
  const injTimers = new Set();
  let demoOwn = {};
  const listeners = { event: new Set(), state: new Set(), ready: new Set() };
  const out = (kind, payload) => { for (const fn of listeners[kind]) { try { fn(payload); } catch (error) { console.warn(error); } } };

  /* ---------- records ---------- */

  const stamp = item => {
    const w = S.WHO[item.who];
    return Object.assign({ v: 1, agent: w.agent, session: w.session, ws: S.WS[w.ws].key, t: base + Math.round(item.at * 1000), seq: ++seq }, item.e);
  };
  const shown = ws => scope === 'all' || ws === scope;
  function snapshot(model) {
    send({ type: 'records', scope, records: [{ ctl: 'snapshot', scope, state: model.serialize() }] });
  }
  /** Rebuild the story as it stood at second `to`: one snapshot, as a hub sends when a tab opens. */
  function rebuild(to) {
    const model = M.create({ trackView: false });
    world = M.create({ trackView: false });
    seq = 0; cursor = 0; dropCursor = 0;
    for (; cursor < S.timeline.length && S.timeline[cursor].at <= to; cursor++) {
      const e = stamp(S.timeline[cursor]);
      world.apply(e);
      if (shown(e.ws)) model.apply(e);
    }
    for (; dropCursor < S.drops.length && S.drops[dropCursor].at <= to; dropCursor++) {
      world.drop(S.key(S.drops[dropCursor].who)); model.drop(S.key(S.drops[dropCursor].who));
    }
    T = to;
    snapshot(model);
    workspaces();
    readouts(true);
  }
  function advance(to) {
    let structure = false;
    for (; cursor < S.timeline.length && S.timeline[cursor].at <= to; cursor++) {
      const item = S.timeline[cursor], e = stamp(item);
      world.apply(e);
      if (shown(e.ws)) send({ type: 'records', scope, records: [e] });
      if (/^(session|wait|turn)\./.test(e.ev)) structure = true;
      if (e.ev === 'session.start' && auto && !chapter) shot({ wide: true }, 900);
      tape(e, S.WHO[item.who]);
    }
    for (; dropCursor < S.drops.length && S.drops[dropCursor].at <= to; dropCursor++) {
      const key = S.key(S.drops[dropCursor].who);
      world.drop(key); structure = true;
      send({ type: 'records', scope, records: [{ ctl: 'drop', key, why: 'ended' }] });
    }
    if (structure) workspaces();
    readouts(false);
  }
  function workspaces() {
    const count = new Map(WS_LIST.map(w => [w.key, { sessions: 0, needs: 0 }]));
    for (const s of world.sessions.values()) {
      const n = world.nodes.get(s.agentId), c = n && count.get(n.ws);
      if (!c) continue;
      c.sessions++; if (n.status === 'needs') c.needs++;
    }
    const list = WS_LIST.map(w => Object.assign({ key: w.key, name: w.name, windows: 1, apps: w.apps, folders: w.folders }, count.get(w.key)));
    send({ type: 'workspaces', list, scope, hidden: 0, own: S.WS.store.key, here: [S.WS.store.key],
      total: list.reduce((n, w) => n + w.sessions, 0), totalNeeds: list.reduce((n, w) => n + w.needs, 0) });
  }

  /* ---------- the tape: one line for each call, for the website's ticker ---------- */

  function tape(e, w) {
    if (!listeners.event.size) return;
    const name = w ? w.name : ({ claude: 'Claude Code', codex: 'Codex', grok: 'Grok Build', antigravity: 'Antigravity' })[e.agent];
    const line = { agent: e.agent, name, ev: e.ev, t: e.t };
    if (e.ev === 'tool.start') { line.verb = e.tool; line.kind = e.class || 'other'; }
    else if (e.ev === 'tool.end') { line.verb = e.tool; line.ok = e.ok; line.ms = e.ms; }
    else if (e.ev === 'mcp.start') { line.verb = e.server + ' / ' + e.tool; line.kind = 'mcp'; }
    else if (e.ev === 'mcp.end') { line.verb = e.server + ' / ' + e.tool; line.ok = e.ok; line.ms = e.ms; }
    else if (e.ev === 'resource.touch') { line.verb = e.op; line.what = typeof e.path === 'string' ? e.path : e.url || (e.kind === 'search' ? 'web search' : ''); }
    else if (e.ev === 'subagent.start') line.verb = 'subagent ' + (e.type || '');
    else if (e.ev === 'subagent.stop') { line.verb = 'subagent ' + (e.type || ''); line.ok = true; }
    else if (e.ev === 'wait.start' && e.why !== 'idle') { line.verb = e.why === 'permission' ? 'needs approval' : 'asks a question'; line.needs = true; }
    else if (e.ev === 'session.start') line.verb = 'session started';
    else if (e.ev === 'session.end') line.verb = 'session ended';
    else if (e.ev === 'turn.end') line.verb = 'turn ' + e.outcome;
    else return;
    out('event', line);
  }

  /* ---------- the inspector's readouts: answered as the host answers them ---------- */

  const whoOf = sessionKey => Object.keys(S.WHO).find(who => S.key(who) === sessionKey) || '';
  function sessionContent(id) {
    const parts = id.split(':'), who = whoOf(parts[1] + ':' + parts[2]), sub = parts[3] || '';
    if (mode !== 'story' || !who) return { messages: [], commands: [], tools: [], whole: true };
    const messages = (S.talk[sub || who] || []).filter(m => m[0] <= T).map(m => ({ role: m[1], text: m[2], at: base + Math.round(m[0] * 1000) })).reverse();
    const commands = [];
    for (const [call, c] of S.calls) {
      const r = S.recorded[call];
      if (c.who !== who || c.by !== sub || c.start > T || !r || !r.shell) continue;
      commands.unshift({ call, command: r.command, output: c.end <= T ? r.output : undefined, at: base + Math.round(c.start * 1000),
        ...(c.end <= T ? { end: base + Math.round(c.end * 1000) } : {}) });
    }
    return { messages, commands, tools: [], whole: true };
  }
  function thinkingOf(id) {
    const parts = id.split(':'), who = whoOf(parts[1] + ':' + parts[2]), sub = parts[3] || '';
    const none = { state: 'none', thoughts: [], recorded: 0, unrecorded: 0, more: 0, whole: true };
    if (mode !== 'story' || !who || sub) return none;
    if (who === 'codex') {
      const times = [...S.calls.values()].filter(c => c.who === 'codex' && c.start <= T).length;
      return times ? Object.assign({}, none, { state: 'unrecorded', unrecorded: times }) : none;
    }
    const thoughts = (S.thinking[who] || []).filter(x => x[0] <= T).map(x => ({ at: base + Math.round(x[0] * 1000), text: x[1] })).reverse();
    return thoughts.length ? Object.assign({}, none, { state: 'recorded', thoughts, recorded: thoughts.length }) : none;
  }
  function fileHistory(id) {
    if (mode !== 'story') return [];
    return S.edits.filter(x => S.resourceId(x.who, x.path) === id && S.calls.get(x.call).end <= T)
      .map(x => ({ label: x.label, at: base + Math.round(S.calls.get(x.call).end * 1000), diff: x.diff })).reverse();
  }
  function callDetails(message) {
    const r = mode === 'story' && S.recorded[message.call], c = S.calls.get(message.call);
    if (!r || !c || c.start > T) return {};
    const ended = c.end <= T;
    const fields = { input: r.shell ? { command: r.command } : r.input, shell: r.shell, command: r.command };
    if (ended) { fields.output = r.output; if (r.native) fields.native = r.native; }
    const result = { presentation: I.presentation(fields, message.tool || c.tool) };
    if (fields.input !== undefined) result.input = I.displayText(fields.input);
    if (fields.output !== undefined) result.output = I.displayText(fields.output);
    return result;
  }
  /** Send the watched selection's readouts again when the story has moved them on. */
  function readouts(force) {
    if (watch) {
      const content = sessionContent(watch), a = JSON.stringify(content);
      if (force || a !== lastContent) { lastContent = a; send(Object.assign({ type: 'session-content', id: watch }, content)); }
      const thinking = thinkingOf(watch), b = JSON.stringify(thinking);
      if (force || b !== lastThinking) { lastThinking = b; send(Object.assign({ type: 'thinking', id: watch }, thinking)); }
    }
    if (fileWatch) {
      const edits = fileHistory(fileWatch.id), c = JSON.stringify(edits);
      if (force || c !== lastFiles) { lastFiles = c; send({ type: 'file-history', request: fileWatch.request, edits }); }
    }
  }

  /* ---------- the page's messages ---------- */

  function respond(m) {
    switch (m.type) {
      case 'ready': begin(); break;
      case 'scope':
        scope = typeof m.scope === 'string' ? m.scope : 'all';
        if (mode === 'story') rebuild(T); else simSnapshot();
        state();
        break;
      case 'thinking':
        watch = m.target ? m.target.id : ''; lastContent = lastThinking = '';
        readouts(true);
        break;
      case 'file-history':
        fileWatch = m.target ? { id: m.target, request: m.request } : null; lastFiles = '';
        readouts(true);
        break;
      case 'call-details':
        if (m.target) send(Object.assign({ type: 'call-details', request: m.request }, callDetails(m)));
        break;
      case 'act':
        toast((editor ? 'This is a demo. For a real session, this ' : 'In your editor, this ') + (m.action === 'open'
          ? 'opens the file beside the monitor.'
          : 'brings the session’s window forward and shows its terminal or chat.'));
        break;
      case 'theme-edit':
        toast((editor ? 'This is a demo: open the monitor itself to edit a theme.' : 'In your editor, this copies the theme into wyardenMonitor.themes in your settings, ready to edit.'));
        break;
      case 'theme-colours':
        if (typeof m.theme === 'string' && m.colours && typeof m.colours === 'object') {
          const prev = demoOwn[m.theme] && typeof demoOwn[m.theme] === 'object' ? demoOwn[m.theme] : {};
          const next = Object.assign({}, prev);
          for (const [k, v] of Object.entries(m.colours)) next[k] = v && typeof v === 'object' && !Array.isArray(v) ? Object.assign({}, prev[k], v) : v;
          demoOwn = Object.assign({}, demoOwn, { [m.theme]: next });
          send({ type: 'themes', themes: demoOwn });
        }
        break;
      case 'theme-reset':
        if (typeof m.theme === 'string') {
          const next = Object.assign({}, demoOwn);
          delete next[m.theme];
          demoOwn = next;
          send({ type: 'themes', themes: demoOwn });
        }
        break;
      case 'settings-open':
        toast((editor ? 'This is a demo: open the monitor itself to change settings.' : 'In your editor, this opens Wyarden Monitor settings.'));
        break;
      case 'select': state(); break;
    }
  }
  let toastBox = null, toastTimer = 0;
  function toast(text) {
    if (!toastBox) { toastBox = document.createElement('p'); toastBox.className = 'wy-toast'; toastBox.setAttribute('role', 'status'); document.querySelector('.stage').append(toastBox); }
    toastBox.textContent = text; toastBox.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { toastBox.hidden = true; }, 4200);
  }

  /* ---------- the clock ---------- */

  function begin() {
    ready = true;
    send({ type: 'hub', state: 'up', role: 'hub', collectors: { claude: { state: 'installed', folders: 1, installed: 1 },
      codex: { state: 'installed', folders: 1 }, grok: { state: 'installed', folders: 1 }, antigravity: { state: 'installed', folders: 1 } } });
    if (params.get('mode') === 'sim') startSim({});
    else {
      const at = Number(params.get('t'));
      rebuild(Number.isFinite(at) && params.has('t') ? Math.max(0, Math.min(S.DURATION, at)) : PREROLL);
      if (params.get('play') !== '0') play();
      if (auto) setTimeout(() => shot({ wide: true }, 0), 60);
    }
    for (const type of ['pointerdown', 'wheel', 'keydown']) $('scene').addEventListener(type, () => setAuto(false), { passive: true });
    document.addEventListener('visibilitychange', wake);
    out('ready', api);
    state();
  }
  function running() { return playing && !asleep && !document.hidden; }
  function wake() {
    clearTimeout(timer); timer = 0;
    if (simFeed) { if (running()) simFeed.start(); else simFeed.pause(); }
    if (running()) { lastWall = performance.now(); timer = setTimeout(pump, TICK); drift(); }
    else cancelAnimationFrame(driftFrame);
  }
  function pump() {
    timer = 0;
    if (!running()) return;
    const now = performance.now();
    if (mode === 'story') {
      T += (now - lastWall) / 1000 * speed;
      advance(Math.min(T, S.DURATION));
      if (T >= S.DURATION + HOLD) { base = Date.now(); rebuild(0); if (auto) shot({ wide: true }, 0); }
    }
    lastWall = now;
    state();
    timer = setTimeout(pump, TICK);
  }
  function play() { playing = true; chapter = ''; wake(); state(); }
  function pause() { playing = false; wake(); state(); }
  function seek(to) {
    if (!Number.isFinite(to)) return;
    if (mode !== 'story') story();
    rebuild(Math.max(0, Math.min(S.DURATION, to)));
    state();
  }
  function setSpeed(value) { speed = [.5, 1, 2, 4].includes(value) ? value : 1; if (simFeed) simFeed.setSpeed(speed); state(); }
  function sleep(on) { asleep = !!on; wake(); }

  /* ---------- the camera: moved here only while the visitor has not taken it ---------- */

  const cameraNow = () => { const c = page().view.camera; return { yaw: c.yaw, pitch: c.pitch, distance: c.distance, target: c.target.slice() }; };
  /** Where one of the view's own framings would put the camera, without moving it. */
  function cameraFor(move) {
    const view = page().view, keep = Object.assign({}, view.camera, { target: view.camera.target.slice() });
    move(view);
    const want = cameraNow();
    view.camera = keep;
    return want;
  }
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
      view.redraw.request('input');
      if (p < 1) camTween = requestAnimationFrame(step);
    };
    camTween = requestAnimationFrame(step);
  }
  /** Frame everything, or one session's column, keeping the turn the camera has. */
  function shot(what, ms) {
    const view = page().view, model = page().model;
    if (view.isolated != null) return;
    const ids = what.nodes || (what.node ? [what.node] : []);
    const found = [...new Set(ids.map(id => model.nodes.get(id)).filter(n => n && n.col >= 0).map(n => n.col))];
    const cols = found.length ? found : undefined;
    const want = cameraFor(v => { if (cols) v.frame(cols, false); else v.frame(); });
    if (cols) want.distance *= 1.18;                     // a little air round one column
    else want.distance *= .84;                           // every session, a little nearer than "Frame all" stands
    tween(want, ms);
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
    if (auto) { shot({ wide: true }, 700); drift(); } else { cancelAnimationFrame(driftFrame); cancelAnimationFrame(camTween); }
    state();
  }

  /* ---------- the tour ---------- */

  const press = (id, on) => { const b = $(id); if (b && !b.disabled && (b.getAttribute('aria-pressed') === 'true') !== on) b.click(); };
  function select(id, tab) {
    const model = page().model;
    if (!id || !model.nodes.has(id)) { page().select('', 'keys'); return false; }
    const before = cameraNow();
    page().select(id, 'scene');
    Object.assign(page().view.camera, before);          // the look's own jump is replaced by the glide below
    if (tab) document.querySelector('#inspector [data-inspector-control="' + tab + '"]')?.click();
    return true;
  }
  function show(key) {
    const c = S.chapters.find(x => x.key === key);
    if (!c || !ready) return;
    if (mode !== 'story') story();
    if (scope !== 'all') { scope = 'all'; }
    playing = false; wake();
    press('isolate', false); press('spread', false);
    rebuild(c.at);
    chapter = key;
    const id = c.node || (c.find && c.find(page().model)) || '';
    select(id, c.tab);
    if (c.thinking) queueMicrotask(() => { const box = $('thinking'); if (box && chapter === key) box.open = true; });
    if (c.isolate) press('isolate', true);
    else if (c.spread) press('spread', true);
    else shot(c.pair ? { nodes: c.pair } : c.wide || !id ? { wide: true } : { node: id }, 850);
    drift();
    state();
  }
  /** Leave the tour: nothing selected, every session in view, the story running again. */
  function free() {
    if (!ready) return;
    chapter = '';
    press('isolate', false); press('spread', false);
    page().select('', 'keys');
    play();
    if (auto) shot({ wide: true }, 700);
  }

  /* ---------- the sandbox: the project's own seeded simulator ---------- */

  const SIM_WS = { w1: S.WS.store, w2: S.WS.app, w3: S.WS.docs };
  const SIM_MODEL = { claude: ['claude-opus-5-5', 'xhigh'], codex: ['gpt-6.2-astra', 'high'], grok: ['grok-4.7-build-fast', 'high'], antigravity: ['gemini-4-carbon-high', ''], gemini: ['gemini-4-carbon-high', ''] };
  const SIM_TITLES = ['Fix the checkout total', 'Add dark mode to settings', 'Rewrite the install guide', 'Retry failed jobs once', 'Speed up the search index', 'Migrate auth to sessions',
    'Tidy the release script', 'Cover the queue with tests', 'Trace the flaky login test', 'Update the API reference', 'Cache the theme tokens', 'Rename the events module'];
  let simCount = 0;
  function decorate(e) {
    const w = SIM_WS[e.ws] || S.WS.store;
    e.ws = w.key;
    if (e.ev === 'session.start') {
      const [model, effort] = SIM_MODEL[e.agent] || ['claude-opus-5-5', ''];
      Object.assign(e, { root: { name: w.name }, space: w.name, title: SIM_TITLES[simCount++ % SIM_TITLES.length], model }, effort && { effort });
    }
    return e;
  }
  let simLog = [];
  function deliver(e) {
    try { world.apply(e); } catch (error) { return; }
    simLog.push(e); if (simLog.length > 20000) simLog.splice(0, 5000);
    if (shown(e.ws)) send({ type: 'records', scope, records: [e] });
    if (/^(session|wait|turn)\./.test(e.ev)) workspaces();
    tape(e, null);
  }
  /** A chip was chosen in the sandbox: the same events again, those of that window alone. */
  function simSnapshot() {
    const model = M.create({ trackView: false });
    for (const e of simLog) if (shown(e.ws)) { try { model.apply(e); } catch (error) { /* an event the model refuses is left out, as in the page */ } }
    snapshot(model);
    workspaces();
  }
  function clearInjected() {
    simGen++;
    for (const h of injTimers) clearTimeout(h);
    injTimers.clear();
  }
  function later(fn, ms) {
    const gen = simGen;
    const h = setTimeout(() => {
      injTimers.delete(h);
      if (gen !== simGen || !simFeed || mode !== 'sim') return;
      fn();
    }, ms);
    injTimers.add(h);
  }
  function startSim(options) {
    clearInjected();
    simOptions = Object.assign({}, simOptions, options);
    mode = 'sim'; chapter = ''; watch = ''; fileWatch = null;
    clearTimeout(timer);
    if (simFeed) simFeed.pause();
    press('isolate', false); press('spread', false);
    world = M.create({ trackView: false }); simLog = []; simCount = 0; scope = 'all';
    simFeed = window.MonitorFeed.create(Object.assign({ speed }, simOptions));
    simFeed.subscribe(e => deliver(decorate(e)));
    snapshot(world); workspaces();
    playing = true;
    simFeed.start(); simFeed.warm(5000);
    wake();
    if (auto) setTimeout(() => shot({ wide: true }, 600), 60);
    state();
  }
  function story() {
    clearInjected();
    if (simFeed) { simFeed.pause(); simFeed = null; }
    mode = 'story'; base = Date.now();
  }
  function backToStory() { story(); rebuild(PREROLL); play(); if (auto) shot({ wide: true }, 600); }
  /** One thing made to happen now, in the sandbox: a failure, a wait for approval, or a subagent. */
  function inject(kind) {
    if (mode !== 'sim' || !world || !simFeed) return;
    const live = [...world.sessions.values()].filter(s => !s.ended);
    if (!live.length) return;
    const s = live[Math.floor(Math.random() * live.length)], agent = world.nodes.get(s.agentId);
    const t = () => SIM_EPOCH + Math.round(simFeed.simTime());
    const e = extra => Object.assign({ v: 1, t: t(), agent: s.kind, session: s.session, ws: agent.ws, grade: 'exact', src: 'hook:PreToolUse' }, extra);
    const id = 'inj_' + Date.now().toString(36) + '_' + (++injSeq);
    const shell = { claude: 'Bash', codex: 'Bash', grok: 'run_terminal_command', antigravity: 'run_command', gemini: 'run_shell_command' }[s.kind] || 'Bash';
    if (kind === 'fail') {
      deliver(e({ ev: 'tool.start', call: id, tool: shell, class: 'execute' }));
      later(() => deliver(e({ ev: 'tool.end', src: 'hook:PostToolUseFailure', call: id, tool: shell, ok: false, error: 'exit 1', ms: 900, msGrade: 'exact' })), 900);
    } else if (kind === 'approval') {
      deliver(e({ ev: 'wait.start', src: 'hook:PermissionRequest', why: 'permission', tool: shell }));
      later(() => deliver(e({ ev: 'wait.end', grade: 'derived', src: 'hook:PostToolUse', why: 'permission', answer: 'allowed' })), 6000);
    } else if (kind === 'subagent') {
      const sub = 'a-' + injSeq, read = { claude: 'Read', codex: 'Bash', grok: 'read_file', antigravity: 'view_file', gemini: 'read_file' }[s.kind] || 'Read';
      deliver(e({ ev: 'subagent.start', src: 'hook:SubagentStart', sub, type: 'Explore' }));
      [0, 1, 2].forEach(i => {
        later(() => {
          deliver(e({ ev: 'tool.start', call: id + '_' + i, tool: read, class: 'read', by: sub }));
          deliver(e({ ev: 'resource.touch', grade: 'derived', call: id + '_' + i, kind: 'file', op: 'read', path: ['src/app/router.ts', 'src/app/store.ts', 'test/router.test.ts'][i], by: sub }));
        }, 400 + i * 900);
        later(() => deliver(e({ ev: 'tool.end', src: 'hook:PostToolUse', call: id + '_' + i, tool: read, ok: true, ms: 700, msGrade: 'exact', by: sub })), 1100 + i * 900);
      });
      later(() => deliver(e({ ev: 'subagent.stop', src: 'hook:SubagentStop', sub, type: 'Explore', calls: 3, ms: 3300 })), 3600);
    }
    return agent.id;
  }

  /* ---------- what the website reads ---------- */

  let lastState = '';
  function snapshotState() {
    const p = page(), model = p.model, counts = model.classCounts();
    let open = 0, needs = 0, failed = 0;
    for (const s of model.sessions.values()) {
      open += s.calls.size;
      const n = model.nodes.get(s.agentId);
      if (n) { if (n.status === 'needs') needs++; failed += n.failed || 0; }
    }
    const look = p.view.look, pal = look.palette;
    return { mode, playing, asleep, t: T, duration: S.DURATION, speed, auto, chapter, scope, selected: p.state.selected,
      look: p.state.look, theme: look.themeId, themeName: look.themeName, kind: look.theme,
      palette: { bg: pal.bg, panel: pal.panel, line: pal.line, ink: pal.ink, accent: pal.accent },
      counts: { agent: model.sessions.size, subagent: counts.subagent || 0, tool: counts.tool || 0, resource: counts.resource || 0, mcp: counts.mcp || 0, open, needs, failed, events: world ? world.counts.events : 0 },
      sim: simOptions };
  }
  function state() {
    if (!ready || !listeners.state.size) return;
    const s = snapshotState(), text = JSON.stringify(s);
    if (text === lastState) return;
    lastState = text;
    out('state', s);
  }
  /** Where a node is drawn, in this frame's own pixels, or null when it is not on screen. */
  function locate(id) {
    const view = page().view, hit = view.hit.find(h => h.id === id);
    if (!hit) return null;
    const r = view.canvas.getBoundingClientRect();
    if (hit.x < 4 || hit.y < 4 || hit.x > r.width - 4 || hit.y > r.height - 4) return null;
    return { x: r.left + hit.x, y: r.top + hit.y };
  }
  /** The first node that fits, for the website's callouts: by class, provider or state. */
  function find(what) {
    const model = page().model;
    if (what === 'agent') return S.agentId('claude');
    for (const n of model.nodes.values()) {
      if (what === 'call' && n.cls === 'tool' && n.open && !n.folded) return n.id;
      if (what === 'file' && n.cls === 'resource' && n.file && n.open && !n.folded) return n.id;
      if (what === 'mcp' && n.cls === 'mcp') return n.id;
      if (what === 'needs' && n.cls === 'agent' && n.status === 'needs') return n.id;
    }
    for (const n of model.nodes.values()) {
      if (what === 'call' && n.cls === 'tool' && !n.folded) return n.id;
      if (what === 'file' && n.cls === 'resource' && n.file && !n.folded) return n.id;
    }
    return '';
  }

  const api = {
    on(kind, fn) { listeners[kind].add(fn); if (kind === 'ready' && ready) fn(api); if (kind === 'state' && ready) { lastState = ''; state(); } return () => listeners[kind].delete(fn); },
    get ready() { return ready; },
    state: () => (ready ? snapshotState() : null),
    play, pause, toggle: () => (playing ? pause() : play()), seek, setSpeed, sleep,
    show, free, select, locate, find,
    look: id => { page().chooseLook(id); if (auto) setTimeout(() => shot({ wide: true }, 0), 30); state(); },
    theme: id => { page().chooseTheme(id); state(); },
    setAuto, scopeTo: key => respond({ type: 'scope', scope: key }),
    sim: startSim, story: backToStory, inject,
    chrome: value => { document.documentElement.dataset.chrome = value; page().view.resize(); },
    chapters: S.chapters.map(c => c.key), workspaces: WS_LIST
  };
  window.WyStage = api;
  if (params.get('chrome')) document.documentElement.dataset.chrome = params.get('chrome');
  // In the editor the tab says what it is, and the page knows not to offer the demo inside the demo.
  if (editor) {
    document.documentElement.dataset.demo = 'on';
    const banner = document.createElement('p');
    banner.className = 'demo-banner'; banner.setAttribute('role', 'note');
    banner.textContent = 'Demo: invented sessions, played in this tab only. Nothing here comes from your agents or reaches them.';
    document.querySelector('.stage')?.append(banner);
  }

  let acquired = false;
  window.acquireVsCodeApi = () => {
    if (acquired) throw new Error('The demo host was already acquired.');
    acquired = true;
    return {
      getState: () => saved,
      setState: next => { const moved = saved.look !== next.look || JSON.stringify(saved.themes) !== JSON.stringify(next.themes); saved = next; if (moved && ready) queueMicrotask(state); },
      postMessage: message => queueMicrotask(() => { try { respond(message); } catch (error) { console.warn(error); } })
    };
  };
})();
