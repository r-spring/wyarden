// @ts-check
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const C = require('./contract.js');

const READ_CAP = 4 * 1024 * 1024, CARRY_CAP = 8 * 1024 * 1024, MAX_OPEN = 500, EMPTY = Buffer.alloc(0);
const SUB_LOOK_MS = 2000, SUB_RECHECK = 5, SUB_OPEN_MS = 30 * 60_000, SUB_RECENT_MS = 2 * 60_000, SUB_REPLAY = 40;
const MAX_SUBS = 32, MAX_SUB_NAMES = 1000, MAX_RUNS = 16, MAX_PASSED = 4000, MAX_META = 64 * 1024, MAX_JOURNAL = 8 * 1024 * 1024;
const SUB_FILE = /^agent-([A-Za-z0-9_-]{1,128})\.jsonl$/, RUN_NAME = /^[A-Za-z0-9_.-]{1,128}$/;

const timeOf = v => { const t = typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : NaN; return Number.isFinite(t) ? t : undefined; };
const str = v => (typeof v === 'string' && v ? v : undefined);

/** @param {string} file @param {{ session?: string, cwd?: string, lookback?: number, replay?: number, agent?: string, from?: number, cap?: number, skipFirst?: boolean }} [options] */
function followFile(file, { session, cwd, lookback = 262144, replay = 150, agent, from, cap = READ_CAP, skipFirst = false } = {}) {
  const maxBack = Math.max(READ_CAP, Number.isFinite(cap) ? Math.floor(cap) : READ_CAP);
  const back = Math.max(0, Math.min(Number.isFinite(lookback) ? Math.floor(lookback) : 262144, maxBack));
  const replayMax = Number.isInteger(replay) && replay >= 0 ? replay : 150;
  const given = Number.isSafeInteger(from) && from >= 0, align = given && skipFirst && from > 0;
  let pos = given ? (align ? from - 1 : from) : 0, lastSize = -1, lastMtimeMs = -1, carry = null, discarding = align, first = !given, closed = false;
  const open = new Map();
  const tail = { skipped: 0, jumps: 0, left: 0, poll, flush, close };
  Object.defineProperty(tail, 'open', { get: () => open.size, enumerable: true });

  const keepCarry = rest => {
    if (!rest.length) { carry = null; return; }
    if (rest.length > CARRY_CAP) { carry = null; discarding = true; tail.skipped++; return; }
    carry = Buffer.from(rest);
  };

  function takeLines(buf) {
    let data = carry ? Buffer.concat([carry, buf]) : buf;
    carry = null;
    if (discarding) { const nl = data.indexOf(0x0a); if (nl < 0) return []; data = data.subarray(nl + 1); discarding = false; }
    const last = data.lastIndexOf(0x0a);
    if (last < 0) { keepCarry(data); return []; }
    keepCarry(data.subarray(last + 1));
    return data.toString('utf8', 0, last).split('\n');
  }

  function itemsOf(line) {
    const text = line.endsWith('\r') ? line.slice(0, -1) : line;
    if (!text.trim()) return [];
    let r;
    try { r = JSON.parse(text); } catch { tail.skipped++; return []; }
    if (!C.isObject(r) || (r.isSidechain === true && !agent) || (r.type !== 'assistant' && r.type !== 'user') || !Array.isArray(r.message?.content)) return [];
    const base = { sid: str(r.sessionId) ?? str(r.session_id) ?? session, cwd: str(r.cwd) ?? cwd, at: timeOf(r.timestamp) };
    /** @type {Array<{ kind: 'use', id: any, name: any, input: any, sid: any, cwd: any, at: number | undefined } | { kind: 'result', id: any, failed: boolean, sid: any, cwd: any, at: number | undefined }>} */
    const items = [];
    for (const b of r.message.content) {
      if (!b || typeof b !== 'object') continue;
      if (r.type === 'assistant' && b.type === 'tool_use' && str(b.id) && str(b.name)) {
        items.push({ ...base, kind: 'use', id: b.id, name: b.name, input: b.input && typeof b.input === 'object' ? b.input : {} });
      } else if (r.type === 'user' && b.type === 'tool_result' && str(b.tool_use_id)) {
        items.push({ ...base, kind: 'result', id: b.tool_use_id, failed: b.is_error === true });
      }
    }
    return items;
  }

  const payload = (ev, item, name, input, replayed, lost) => ({
    hook_event_name: ev, session_id: item.sid, cwd: item.cwd, tool_name: name, tool_input: input, tool_use_id: item.id,
    ...(agent && { agent_id: agent }), _wy: { src: 'transcript', ...(item.at !== undefined && { at: item.at }), ...(replayed && { replay: true }), ...(lost && { lost: true }) }
  });
  const rememberCall = (id, name, input, item) => C.remember(open, id, { name, input, sid: item.sid, cwd: item.cwd }, MAX_OPEN);
  const ending = (item, replayed) => {
    const call = open.get(item.id); open.delete(item.id);
    return payload(item.failed ? 'PostToolUseFailure' : 'PostToolUse', item, call ? call.name : '', call ? call.input : {}, replayed);
  };

  function follow(lines) {
    const out = [];
    for (const line of lines) for (const item of itemsOf(line)) {
      if (item.kind === 'use') { if (!open.has(item.id)) { rememberCall(item.id, item.name, item.input, item); out.push(payload('PreToolUse', item, item.name, item.input)); } }
      else out.push(ending(item));
    }
    return out;
  }

  function settle(lines) {
    const events = [], calls = [], byId = new Map(), named = new Set();
    for (const line of lines) for (const item of itemsOf(line)) {
      named.add(item.id);
      if (item.kind === 'use') {
        if (open.has(item.id) || byId.has(item.id)) continue;
        const call = { use: item, end: null, keep: false };
        calls.push(call); byId.set(item.id, call); events.push({ call, start: true });
      } else {
        const call = byId.get(item.id);
        if (call) { if (!call.end) { call.end = item; events.push({ call, start: false }); } }
        else if (open.has(item.id)) events.push({ prior: ending(item, true) });
      }
    }
    const out = [];
    for (const [id, call] of [...open]) {
      if (named.has(id)) continue;
      open.delete(id);
      out.push(payload('PostToolUse', { id, sid: call.sid, cwd: call.cwd }, call.name, call.input, true, true));
    }
    const startAt = Math.max(0, calls.length - replayMax);
    calls.forEach((c, i) => { c.keep = i >= startAt || !c.end; if (!c.keep) tail.left++; });
    for (const e of events) {
      if (e.prior) { out.push(e.prior); continue; }
      if (!e.call.keep) continue;
      const { use: u, end } = e.call;
      out.push(e.start ? payload('PreToolUse', u, u.name, u.input, true) : payload(end.failed ? 'PostToolUseFailure' : 'PostToolUse', end, u.name, u.input, true));
    }
    for (const c of calls) if (!c.end) rememberCall(c.use.id, c.use.name, c.use.input, c.use);
    return out;
  }

  function restart(size) {
    const start = Math.max(0, size - back), readFrom = start > 0 ? start - 1 : 0;
    const buf = C.readRangeSync(file, readFrom, size - readFrom);
    pos = readFrom + buf.length; first = false; carry = null; discarding = false;
    let body = buf;
    if (start > 0) { const nl = buf.indexOf(0x0a); if (nl < 0) { discarding = true; body = EMPTY; } else body = buf.subarray(nl + 1); }
    return settle(takeLines(body));
  }

  function poll() {
    if (closed) return [];
    try {
      const st = fs.statSync(file, { throwIfNoEntry: false });
      if (!st?.isFile() || !Number.isFinite(st.size) || st.size < 0) return [];
      const size = st.size, mtimeMs = st.mtimeMs, sameTime = !Number.isFinite(mtimeMs) || mtimeMs === lastMtimeMs;
      const done = out => { lastSize = pos; if (Number.isFinite(mtimeMs)) lastMtimeMs = mtimeMs; return out; };
      if (first) return done(restart(size));
      if (size === pos && (lastSize === -1 || (size === lastSize && sameTime))) { lastSize = size; if (Number.isFinite(mtimeMs)) lastMtimeMs = mtimeMs; return []; }
      if (size <= pos) return done(restart(size));
      if (size - pos > cap) { tail.jumps++; return done(restart(size)); }
      const buf = C.readRangeSync(file, pos, size - pos);
      pos += buf.length;
      return done(follow(takeLines(buf)));
    } catch { return []; }
  }

  function flush() {
    if (closed || discarding || !carry?.length) return [];
    const rest = carry; carry = null;
    return follow([rest.toString('utf8')]);
  }
  function close() { closed = true; lastSize = lastMtimeMs = -1; open.clear(); carry = null; }

  return tail;
}

function readSmall(file) {
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.size > MAX_META) return {};
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    return C.isObject(v) ? v : {};
  } catch { return {}; }
}

function createTail(file, options = {}) {
  const main = followFile(file, options), { session, cwd, lookback } = options;
  if (options.subagents === false || typeof session !== 'string' || !session) return main;
  const now = typeof options.now === 'function' ? options.now : Date.now;
  const base = path.join(path.dirname(file), path.basename(file, '.jsonl'), 'subagents');
  const subs = new Map(), passed = new Map(), journals = new Map();
  let looks = 0, nextLook = 0;

  function doneIn(run) {
    const journal = path.join(run, 'journal.jsonl');
    let known = journals.get(run);
    try {
      const st = fs.lstatSync(journal);
      if (!st.isFile()) return known?.done || null;
      if (known?.size === st.size) return known.done;
      if (!known || st.size < known.pos) known = { size: 0, pos: 0, done: new Set() };
      const start = Math.max(known.pos, st.size - MAX_JOURNAL);
      const buf = C.readRangeSync(journal, start, st.size - start);
      const lastNl = buf.lastIndexOf(0x0a);
      known.pos = lastNl >= 0 ? start + lastNl + 1 : start;
      known.size = st.size;
      for (const line of buf.toString('utf8').split('\n')) {
        if (!line.includes('"result"')) continue;
        try { const r = JSON.parse(line); if (r?.type === 'result' && typeof r.agentId === 'string' && r.agentId.length <= 128) known.done.add(r.agentId); } catch {}
      }
      C.remember(journals, run, known, MAX_RUNS * 2);
      return known.done;
    } catch { return known?.done || null; }
  }

  function refresh(sub) {
    const meta = readSmall(sub.file.replace(/\.jsonl$/, '.meta.json'));
    if (typeof meta.agentType === 'string') sub.type = meta.agentType;
    if (typeof meta.toolUseId === 'string') sub.parent = meta.toolUseId;
    if (meta.finished === true || (sub.run && doneIn(sub.run)?.has(sub.id))) sub.finished = true;
  }

  function look(first, t) {
    try { if (!fs.lstatSync(path.dirname(base)).isDirectory() || !fs.lstatSync(base).isDirectory()) return; } catch { return; }
    const folders = [{ dir: base, run: null }];
    try {
      const wf = path.join(base, 'workflows');
      if (fs.lstatSync(wf).isDirectory()) {
        const runs = fs.readdirSync(wf, { withFileTypes: true }).filter(e => e.isDirectory() && RUN_NAME.test(e.name)).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        for (const e of runs.slice(-MAX_RUNS)) { const dir = path.join(wf, e.name); folders.push({ dir, run: dir }); }
      }
    } catch {}
    const again = looks % SUB_RECHECK === 0;
    for (const folder of folders) {
      let names;
      try { names = fs.readdirSync(folder.dir); } catch { continue; }
      for (const name of names.slice(0, MAX_SUB_NAMES)) {
        const m = SUB_FILE.exec(name);
        if (!m || subs.has(m[1])) continue;
        const record = path.join(folder.dir, name), was = passed.get(record);
        if (was !== undefined && !again) continue;
        let st;
        try { st = fs.lstatSync(record); } catch { continue; }
        if (!st.isFile() || (was !== undefined && st.size <= was)) continue;
        const sub = { id: m[1], file: record, run: folder.run, tail: null, started: false, replayed: first && was === undefined, type: '', parent: '', finished: false };
        if (sub.replayed) {
          const quiet = t - st.mtimeMs;
          if (quiet <= SUB_OPEN_MS) refresh(sub);
          if (quiet > (sub.finished ? SUB_RECENT_MS : SUB_OPEN_MS)) { passed.set(record, st.size); continue; }
        } else refresh(sub);
        if (subs.size >= MAX_SUBS) continue;
        passed.delete(record);
        sub.tail = followFile(record, { session, cwd, lookback, replay: SUB_REPLAY, agent: sub.id, ...(sub.replayed ? {} : { from: was ?? 0 }) });
        subs.set(sub.id, sub);
      }
    }
    while (passed.size > MAX_PASSED) passed.delete(passed.keys().next().value);
  }

  const lifecycle = (ev, sub) => ({
    hook_event_name: ev, session_id: session, cwd, agent_id: sub.id, ...(sub.type && { agent_type: sub.type }),
    _wy: { src: 'transcript', ...(sub.replayed && { replay: true }), ...(ev === 'SubagentStart' && sub.parent && { parent: sub.parent }) }
  });

  function pollSubs() {
    const out = [], t = now();
    if (t >= nextLook) { nextLook = t + SUB_LOOK_MS; for (const sub of subs.values()) refresh(sub); look(looks === 0, t); looks++; }
    for (const sub of [...subs.values()]) {
      const done = sub.finished, payloads = sub.tail.poll();
      if (!sub.started) { sub.started = true; out.push(lifecycle('SubagentStart', sub)); }
      for (const p of payloads) out.push(p);
      if (!done) continue;
      out.push(lifecycle('SubagentStop', sub));
      sub.tail.close(); subs.delete(sub.id);
      let size = Number.MAX_SAFE_INTEGER;
      try { size = fs.lstatSync(sub.file).size; } catch {}
      passed.set(sub.file, size);
    }
    return out;
  }

  const pollMain = main.poll, closeMain = main.close;
  let closed = false;
  main.poll = () => { const out = pollMain(); if (!closed) try { for (const p of pollSubs()) out.push(p); } catch {} return out; };
  main.close = () => { closed = true; for (const s of subs.values()) s.tail.close(); subs.clear(); passed.clear(); journals.clear(); closeMain(); };
  return main;
}

module.exports = { createTail, followFile, READ_CAP, MAX_OPEN };
