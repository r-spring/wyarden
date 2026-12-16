// @ts-check
'use strict';
const fs = require('node:fs');
const C = require('./contract.js');

const EVERY_MS = 3000, FIRST_MS = 200, SLOW_TICKS = 5, MAX_ID = 200, MAX_THOUGHTS = 40, DATE_MAX = 8.64e15;
const RECORD_AGENTS = ['codex', 'grok', 'antigravity', 'gemini'];
const AGENT_ID = /^a:[a-z]+:[A-Za-z0-9_-]{1,128}$/;
const SUBAGENT_ID = /^s:(?:claude|codex|grok|antigravity|gemini):[A-Za-z0-9_-]{1,128}:[A-Za-z0-9_-]{1,128}$/;
const STATES = ['recorded', 'unrecorded', 'none', 'not-yet', 'ended', 'gone', 'unreadable'];
const MISSING = 'missing';
const NOTHING = { kind: 'nothing' }, SAME = { kind: 'same' }, OTHER = { kind: 'other' }, REFUSED = { kind: 'refused' };

function checkThinking(message) {
  try {
    if (!message || typeof message !== 'object' || !Object.prototype.hasOwnProperty.call(message, 'target')) return undefined;
    const target = message.target;
    if (target === null) return { target: null };
    if (!C.isObject(target)) return undefined;
    const keys = Object.keys(target);
    if (keys.length !== 2 || !keys.includes('class') || !keys.includes('id')) return undefined;
    const cls = target.class, id = target.id;
    const pattern = cls === 'agent' ? AGENT_ID : cls === 'subagent' ? SUBAGENT_ID : null;
    if (typeof id !== 'string' || !pattern?.test(id) || (cls === 'agent' && id.length > MAX_ID)) return undefined;
    return { target: { class: cls, id } };
  } catch { return undefined; }
}

const count = v => (Number.isSafeInteger(v) && v >= 0 ? v : 0);
const keyOf = (s, m) => (Number.isFinite(s) && Number.isFinite(m) ? `${s}:${m}` : '');
const empty = state => ({ state, thoughts: [], recorded: 0, unrecorded: 0, more: 0, whole: true });
const isMissing = err => { try { return !!err && (err.code === 'ENOENT' || err.code === 'ENOTDIR'); } catch { return false; } };

function fromAnswer(answer) {
  try {
    if (!answer || typeof answer !== 'object') return null;
    if (answer.ok !== true) return answer.why === 'missing' ? MISSING : null;
    const key = keyOf(answer.size, answer.mtimeMs), list = answer.thoughts, thoughts = [];
    for (let i = 0, n = Array.isArray(list) ? Math.min(list.length, MAX_THOUGHTS) : 0; i < n; i++) {
      const x = list[i];
      if (!x || typeof x !== 'object') continue;
      const text = x.text, at = x.at;
      if (typeof text !== 'string' || !text) continue;
      thoughts.push({ at: typeof at === 'number' && Number.isFinite(at) && Math.abs(at) <= DATE_MAX ? at : null, text });
    }
    const unrecorded = count(answer.unrecorded);
    const state = thoughts.length ? 'recorded' : unrecorded > 0 ? 'unrecorded' : 'none';
    return { key, body: { state, thoughts, recorded: count(answer.recorded), unrecorded, more: count(answer.more), whole: answer.whole === true } };
  } catch { return null; }
}

const result = (body, key, slow) => ({
  kind: 'state', state: body.state, body, key, slow: slow === true,
  sig: body.state === 'recorded' ? 'recorded' : [body.state, body.recorded, body.unrecorded, body.more, body.whole].join(':')
});
const doubtful = (r, shown) => r.state === 'gone' || r.state === 'ended' || r.state === 'unreadable' ||
  (shown && (r.state === 'none' || r.state === 'unrecorded' || r.state === 'not-yet'));

function later(fn, ms) {
  const t = setTimeout(fn, ms);
  if (t.unref) t.unref();
  return () => clearTimeout(t);
}
const statOf = async file => {
  if (await C.hasNetworkLink(file)) { const e = new Error('network link'); /** @type {any} */ (e).code = 'ENOENT'; throw e; }
  const s = await fs.promises.stat(file);
  return { size: s.size, mtimeMs: s.mtimeMs };
};

function createWatch(deps = {}) {
  const fn = (k, fallback) => (typeof deps[k] === 'function' ? deps[k] : fallback);
  const resolve = fn('resolve', async () => null), session = fn('session', () => null);
  const record = fn('record', async () => null), read = fn('read', async () => null);
  const readContent = fn('readContent', null), stat = fn('stat', statOf);
  const post = fn('post', () => {}), schedule = fn('schedule', later);
  const everyMs = Number.isFinite(deps.everyMs) && deps.everyMs > 0 ? deps.everyMs : EVERY_MS;
  let now = null, reading = null;

  const live = w => now === w;
  function cancel(w) {
    const stopTimer = w.cancel;
    w.cancel = null;
    if (typeof stopTimer === 'function') try { stopTimer(); } catch {}
  }
  function send(w, b) {
    if (!live(w) || !STATES.includes(b.state)) return;
    try { post({ type: 'thinking', id: w.id, state: b.state, thoughts: b.thoughts, recorded: b.recorded, unrecorded: b.unrecorded, more: b.more, whole: b.whole }); } catch {}
  }
  function next(w, ms) {
    if (!live(w)) return;
    try { w.cancel = schedule(() => { w.cancel = null; if (live(w)) run(w); }, ms); } catch { if (live(w)) now = null; }
  }
  const run = w => tick(w).then(() => next(w, w.slow ? everyMs * SLOW_TICKS : everyMs), () => next(w, everyMs));

  async function tick(w) {
    let r;
    try { r = w.file && !w.child?.inline ? await again(w) : await begin(w); } catch { r = NOTHING; }
    if (live(w)) try { decide(w, r); } catch {}
  }

  async function begin(w) {
    let found, kind, agent, sessionId;
    try { found = await resolve({ id: w.id, ...(w.subagent && { class: 'subagent' }) }); } catch { return NOTHING; }
    if (!live(w) || !found || typeof found !== 'object') return NOTHING;
    try { ({ kind, agent, session: sessionId } = found); } catch { return NOTHING; }
    if (w.subagent) {
      if (kind !== 'subagent') return result(empty('gone'));
      let child = null;
      if (typeof deps.subagentRecord === 'function') try { child = await deps.subagentRecord(found); } catch {}
      if (!live(w)) return NOTHING;
      if (!child || typeof child !== 'object' || !C.isLocalAbs(child.file)) return result(empty('not-yet'), undefined, true);
      const changed = w.file !== child.file;
      Object.assign(w, { agent, session: child.session, file: child.file, format: child.format, child, slow: false });
      if (changed) { w.seen = ''; w.doubt = null; }
      return changed ? load(w) : again(w);
    }
    if (kind !== 'session' || !C.isSessionId(sessionId)) return result(empty('gone'));
    w.agent = agent; w.session = sessionId;
    if (RECORD_AGENTS.includes(agent)) return findRecord(w, agent, sessionId);
    if (agent !== 'claude') return OTHER;
    let entry, file;
    try { entry = await session(sessionId); } catch { return NOTHING; }
    if (!live(w)) return NOTHING;
    if (!entry && typeof deps.claudeRecord === 'function') {
      const rec = await deps.claudeRecord(sessionId, found.cwd);
      if (!live(w)) return NOTHING;
      if (rec) entry = { transcript: rec.file };
    }
    if (!entry || typeof entry !== 'object') return result(empty('ended'));
    try { file = entry.transcript; } catch { return NOTHING; }
    if (!C.isLocalAbs(file)) return REFUSED;
    w.file = file; w.slow = false;
    return load(w);
  }

  async function findRecord(w, agent, sessionId) {
    let found, file, format;
    try { found = await record(agent, sessionId); } catch { return NOTHING; }
    if (!live(w)) return NOTHING;
    try { if (found && typeof found === 'object') ({ file, format } = found); } catch { return NOTHING; }
    if (format !== agent || !C.isLocalAbs(file)) return result(empty('not-yet'), undefined, true);
    w.file = file; w.format = format; w.slow = false;
    return load(w);
  }

  async function again(w) {
    let st = null, missing = false;
    try { st = await stat(w.file); } catch (e) { missing = isMissing(e); }
    if (!live(w)) return NOTHING;
    if (missing) { if (w.child) w.file = ''; return result(empty('not-yet'), MISSING); }
    if (st && typeof st === 'object') {
      let key = '';
      try { key = keyOf(st.size, st.mtimeMs); } catch {}
      if (key && w.doubt && w.doubt.key === key) return w.doubt;
      if (key && key === w.seen) return SAME;
    }
    return load(w);
  }

  async function load(w) {
    let answer;
    try { answer = await readOne(w); } catch { answer = null; }
    if (!live(w)) return NOTHING;
    const got = fromAnswer(answer);
    return got === MISSING ? result(empty('not-yet'), MISSING) : got ? result(got.body, got.key) : result(empty('unreadable'), '');
  }

  async function readOne(w) {
    while (reading) {
      try { await reading; } catch {}
      if (!live(w)) return undefined;
    }
    const pending = Promise.resolve().then(async () => {
      const answer = w.child ? await read(w.file, w.child) : w.format ? await read(w.file, { format: w.format }) : await read(w.file);
      if (w.content && readContent && live(w)) {
        try {
          const opts = { agent: w.agent, session: w.session, sub: w.child?.sub, inline: w.child?.inline, ...(w.held !== undefined && { from: w.held }) };
          const content = await readContent(w.file, opts, w.abort?.signal);
          if (live(w) && content) {
            if (content.reset) { w.held = undefined; w.earlier = undefined; w.epoch = (w.epoch || 0) + 1; }
            w.start = Number.isSafeInteger(content.start) ? content.start : undefined;
            post({ type: 'session-content', id: w.id, ...content });
          }
        } catch {}
      }
      return answer;
    });
    reading = pending;
    try { return await pending; } finally { if (reading === pending) reading = null; }
  }

  function decide(w, r) {
    if (r === OTHER) { stop(); return; }
    if (r === REFUSED) { send(w, empty('not-yet')); if (live(w)) stop(); return; }
    if (r.kind !== 'state') { w.doubt = null; return; }
    if (doubtful(r, w.shownThoughts) && !(w.doubt && w.doubt.sig === r.sig)) { w.doubt = r; return; }
    w.doubt = null;
    if (r.state === 'unreadable' && w.said) { w.seen = ''; return; }
    if (r.key !== undefined) w.seen = r.key;
    w.slow = r.state === 'gone' || r.state === 'ended' || r.slow;
    if (r.state !== 'recorded' && r.sig === w.said) return;
    send(w, r.body);
    w.said = r.sig;
    if (r.state === 'recorded') w.shownThoughts = true;
  }

  function watch(id, content = false, immediate = false) {
    stop();
    if (typeof id !== 'string') return;
    const subagent = SUBAGENT_ID.test(id);
    const w = { id, content, subagent, abort: subagent ? new AbortController() : null, file: '', format: '', seen: '', doubt: null, said: '', shownThoughts: false, slow: false, epoch: 0, cancel: null };
    now = w;
    next(w, subagent && immediate ? 0 : FIRST_MS);
  }
  function stop() {
    const w = now;
    now = null;
    if (w) { w.abort?.abort(); cancel(w); }
  }
  const current = () => (now ? now.id : null);
  const childRecord = id => now?.child && now.id === id && now.child.file === now.file && !now.child.inline ? now.child : null;

  async function older() {
    const w = now;
    if (!w || !w.content || !readContent || w.olderBusy) return;
    const none = (more = false) => { try { post({ type: 'session-older', id: w.id, more, messages: [], commands: [], tools: [] }); } catch {} };
    if (w.child || w.subagent) { none(); return; }
    w.olderBusy = true;
    let epoch = 0, hadHeld = false;
    try {
      while (reading) {
        try { await reading; } catch {}
        if (!live(w)) return;
      }
      const end = w.earlier ?? w.start;
      if (!w.file || !Number.isSafeInteger(end)) { none(true); return; }
      if (end <= 0) { none(); return; }
      epoch = w.epoch || 0;
      hadHeld = w.held !== undefined;
      if (!hadHeld) w.held = end;
      const pending = Promise.resolve().then(() => readContent(w.file, { agent: w.agent, session: w.session, end }, w.abort?.signal));
      reading = pending;
      let content;
      try { content = await pending; } finally { if (reading === pending) reading = null; }
      if (!live(w)) return;
      if ((w.epoch || 0) !== epoch) { none(true); return; }
      if (!content || !Number.isSafeInteger(content.start)) { if (!hadHeld) w.held = undefined; none(); return; }
      w.earlier = content.start;
      post({ type: 'session-older', id: w.id, more: content.start > 0, messages: content.messages, commands: content.commands, tools: content.tools });
    } catch { if (live(w)) { if (!hadHeld && (w.epoch || 0) === epoch) w.held = undefined; none(); } } finally { w.olderBusy = false; }
  }

  return { watch, stop, current, childRecord, older };
}

module.exports = { checkThinking, createWatch, EVERY_MS, FIRST_MS, SLOW_TICKS, STATES, RECORD_AGENTS };
