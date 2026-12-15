// @ts-check
/* Wyarden 3D monitor, working mock-up: a session's tool calls, read from its transcript.
 *
 * Until "Set Up Collectors" is run, no hook reports for a session. The CLI still writes every
 * tool call to its transcript (`<config>/projects/<folder>/<session>.jsonl`, one JSON record per
 * line), so the hub follows that file and turns each call's start and end into a payload shaped
 * like the hook's own. The normaliser then treats both sources alike, and grades this one
 * "derived".
 *
 * The format is the CLI's own and undocumented. What was seen (CLI 2.1): an assistant record holds
 * one content block, so parallel calls are several records with the same message id, one
 * `tool_use` each; a user record holds a `tool_result` with `tool_use_id` and, on failure,
 * `is_error: true`, but not the tool's name, which is remembered from its `tool_use`. Many other
 * record types exist (`api-request-blob` even repeats tool blocks); only `assistant` and `user`
 * are read, and anything else is passed over.
 *
 * A first look at a file (and a jump, and a file that shrank) replays the recent calls of its last
 * `lookback` bytes, so a view that opens on a live session is not empty; those payloads carry
 * `_wy.replay: true`.
 *
 * The hub polls every 250 ms: a poll is one `stat` when nothing changed, never throws, and never
 * keeps the file open between polls, since on Windows an open handle can stop the CLI from
 * replacing its file. Tool inputs are passed on in memory only; result content is never kept.
 *
 * A subagent's calls are not in the session's transcript. The CLI writes each subagent a record of
 * its own beside it (seen in CLI 2.1.335):
 *   <session>/subagents/agent-<id>.jsonl                   a subagent the session started
 *   <session>/subagents/agent-<id>.meta.json               { agentType, toolUseId, finished }
 *   <session>/subagents/workflows/<run>/agent-<id>.jsonl   an agent of a workflow, with its meta.json
 *   <session>/subagents/workflows/<run>/journal.jsonl      { type: "result", agentId } when one is done
 * Every line of such a record has `isSidechain: true`, the session's own `sessionId`, and `agentId`.
 * The session's tail follows those records too. Their calls are given with `agent_id`, between a
 * SubagentStart (with the subagent's type, and the Agent call that started it in `_wy.parent`) and
 * a SubagentStop when its meta file says `finished` or the workflow's journal has its result.
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const READ_CAP = 4 * 1024 * 1024;        // most bytes one poll reads; more than this appended is jumped over
const CARRY_CAP = 8 * 1024 * 1024;       // an unfinished line longer than this is dropped, not held
const MAX_OPEN = 500;                    // open calls remembered; the oldest goes first
const NL = 0x0a;
const EMPTY = Buffer.alloc(0);

const SUB_LOOK_MS = 2000;                // how often a session's subagents folder is listed
const SUB_RECHECK = 5;                   // every this many looks, a record passed over is looked at again: it may have grown
const SUB_OPEN_MS = 30 * 60 * 1000;      // on a first look, an unfinished subagent this quiet is taken for abandoned
const SUB_RECENT_MS = 2 * 60 * 1000;     // on a first look, a finished subagent is replayed when it ended this recently
const SUB_REPLAY = 40;                   // calls replayed from one subagent's record on a first look
const MAX_SUBS = 32;                     // subagent records of one session followed at once
const MAX_SUB_NAMES = 1000;              // entries of one folder that are looked at
const MAX_RUNS = 16;                     // workflow folders looked in
const MAX_PASSED = 4000;                 // records passed over that are remembered
const MAX_META = 64 * 1024;
const MAX_JOURNAL = 8 * 1024 * 1024;
const SUB_FILE = /^agent-([A-Za-z0-9_-]{1,128})\.jsonl$/;
const RUN_NAME = /^[A-Za-z0-9_.-]{1,128}$/;

/** The record's own time in ms, or undefined. The CLI writes ISO 8601 in UTC ("2026-01-02T03:04:05.678Z"). */
function timeOf(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string') return undefined;
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : undefined;
}

const str = v => (typeof v === 'string' && v ? v : undefined);

/**
 * One record, followed. `agent` is the subagent whose record it is: its lines are a subagent's, and its payloads
 * carry `agent_id`. `from` starts at that byte with no replay: the record is new, or was read up to there.
 * `cap` is the most bytes one poll reads before it jumps: READ_CAP, but lib/replay.js reads a whole record in one poll.
 * @param {string} file
 * @param {{ session?: string, cwd?: string, lookback?: number, replay?: number, agent?: string, from?: number, cap?: number, skipFirst?: boolean }} [options]
 */
function followFile(file, { session, cwd, lookback = 262144, replay = 150, agent, from, cap = READ_CAP, skipFirst = false } = {}) {
  const maxBack = Math.max(READ_CAP, Number.isFinite(cap) ? Math.floor(cap) : READ_CAP);
  const back = Math.max(0, Math.min(Number.isFinite(lookback) ? Math.floor(lookback) : 262144, maxBack));
  const replayMax = Number.isInteger(replay) && replay >= 0 ? replay : 150;
  const given = Number.isSafeInteger(from) && from >= 0;
  const align = given && skipFirst && from > 0;
  let pos = given ? (align ? from - 1 : from) : 0;  // offset of the next byte to read
  let lastSize = -1;           // size and mtime of the last completed poll
  let lastMtimeMs = -1;
  let carry = null;            // bytes after the last newline read: the start of an unfinished line
  let discarding = align;      // the bytes up to the next newline belong to a line that cannot be used
  let first = !given;
  let closed = false;
  const open = new Map();      // tool_use id -> {name, input}, oldest first

  const tail = { skipped: 0, jumps: 0, left: 0, poll, flush, close };
  Object.defineProperty(tail, 'open', { get: () => open.size, enumerable: true });

  /** Opened, read and closed in one go. Returns the bytes actually read (the file may have changed since its stat). */
  function readRange(from, length) {
    if (length <= 0) return EMPTY;
    const buf = Buffer.allocUnsafe(length);
    const fd = fs.openSync(file, 'r');
    let got = 0;
    try {
      while (got < length) {
        const n = fs.readSync(fd, buf, got, length - got, from + got);
        if (n === 0) break;
        got += n;
      }
    } finally { fs.closeSync(fd); }
    return got === length ? buf : buf.subarray(0, got);
  }

  function keepCarry(rest) {
    if (!rest.length) { carry = null; return; }
    if (rest.length > CARRY_CAP) { carry = null; discarding = true; tail.skipped++; return; }
    carry = Buffer.from(rest);              // a copy, so the large read buffer can be freed
  }

  /** Whole lines only. Bytes are joined before decoding, so a character split across two reads stays whole. */
  function takeLines(buf) {
    let data = carry ? Buffer.concat([carry, buf]) : buf;
    carry = null;
    if (discarding) {
      const nl = data.indexOf(NL);
      if (nl < 0) return [];
      data = data.subarray(nl + 1);
      discarding = false;
    }
    const last = data.lastIndexOf(NL);
    if (last < 0) { keepCarry(data); return []; }
    keepCarry(data.subarray(last + 1));
    return data.toString('utf8', 0, last).split('\n');
  }

  /** The tool calls one line holds, as [{use|result, id, ...}]. Unknown records give none. */
  function itemsOf(line) {
    const text = line.endsWith('\r') ? line.slice(0, -1) : line;
    if (!text.trim()) return [];
    let r;
    try { r = JSON.parse(text); } catch { tail.skipped++; return []; }
    if (!r || typeof r !== 'object' || Array.isArray(r)) return [];
    if (r.isSidechain === true && !agent) return [];  // a subagent's own calls: they are read from its own record
    if (r.type !== 'assistant' && r.type !== 'user') return [];
    const content = r.message && typeof r.message === 'object' ? r.message.content : null;
    if (!Array.isArray(content)) return [];
    const base = { sid: str(r.sessionId) ?? str(r.session_id) ?? session, cwd: str(r.cwd) ?? cwd, at: timeOf(r.timestamp) };
    /** @type {Array<{ kind: 'use', id: any, name: any, input: any, sid: any, cwd: any, at: number | undefined } | { kind: 'result', id: any, failed: boolean, sid: any, cwd: any, at: number | undefined }>} */
    const items = [];
    for (const b of content) {
      if (!b || typeof b !== 'object') continue;
      if (r.type === 'assistant' && b.type === 'tool_use' && str(b.id) && str(b.name)) {
        items.push({ ...base, kind: 'use', id: b.id, name: b.name, input: b.input && typeof b.input === 'object' ? b.input : {} });
      } else if (r.type === 'user' && b.type === 'tool_result' && str(b.tool_use_id)) {
        items.push({ ...base, kind: 'result', id: b.tool_use_id, failed: b.is_error === true });
      }
    }
    return items;
  }

  function payload(event, item, name, input, replayed) {
    const wy = { src: 'transcript' };
    if (item.at !== undefined) wy.at = item.at;
    if (replayed) wy.replay = true;          // read back from the window, not seen as it happened
    const p = { hook_event_name: event, session_id: item.sid, cwd: item.cwd, tool_name: name, tool_input: input, tool_use_id: item.id, _wy: wy };
    if (agent) p.agent_id = agent;
    return p;
  }

  function remember(id, name, input, item) {
    open.set(id, { name, input, sid: item.sid, cwd: item.cwd });
    while (open.size > MAX_OPEN) open.delete(open.keys().next().value);
  }

  /** The end of a call: named from its remembered start, or "" when the start was never seen. */
  function ending(item, replayed) {
    const call = open.get(item.id);
    open.delete(item.id);
    return payload(item.failed ? 'PostToolUseFailure' : 'PostToolUse', item, call ? call.name : '', call ? call.input : {}, replayed);
  }

  /** Later polls: every start and every end, in file order. */
  function follow(lines) {
    const out = [];
    for (const line of lines) {
      for (const item of itemsOf(line)) {
        if (item.kind === 'use') {
          if (open.has(item.id)) continue;   // the same call written twice
          remember(item.id, item.name, item.input, item);
          out.push(payload('PreToolUse', item, item.name, item.input));
        } else {
          out.push(ending(item));
        }
      }
    }
    return out;
  }

  /**
   * A first look (the first poll, a jump, a shrunk file): a view that opens on a live session
   * should show at once what it has recently been doing, so the window is replayed, starts and
   * ends in file order, but only its last `replay` calls, to keep one poll small. A call still
   * open at the end is always given, whatever its age, since the view must show it running. An
   * end whose start is not given (before the window, or left out) is not given either, except for
   * a call already open from before a jump, which is ended so it does not stay open in the view.
   */
  function settle(lines) {
    const events = [];                       // in file order: {call, start} or {prior: payload}
    const calls = [];                        // in the order they started
    const byId = new Map();
    const named = new Set();                 // every call id the window mentions
    for (const line of lines) {
      for (const item of itemsOf(line)) {
        named.add(item.id);
        if (item.kind === 'use') {
          if (open.has(item.id) || byId.has(item.id)) continue;
          const call = { use: item, end: null, keep: false };
          calls.push(call);
          byId.set(item.id, call);
          events.push({ call, start: true });
        } else {
          const call = byId.get(item.id);
          if (call) {
            if (call.end) continue;          // the same result written twice
            call.end = item;
            events.push({ call, start: false });
          } else if (open.has(item.id)) {
            events.push({ prior: ending(item, true) });
          }                                  // else its start was before what was read
        }
      }
    }
    // The bytes before the window were skipped: a call open from before that the window never names may have
    // ended there, so it is closed with its result unknown rather than left running. A call still running is
    // closed early by this; it is the rarer of the two.
    const lost = [];
    for (const [id, call] of open) {
      if (named.has(id)) continue;
      const p = payload('PostToolUse', { id, sid: call.sid, cwd: call.cwd }, call.name, call.input, true);
      p._wy.lost = true;
      lost.push(p);
    }
    for (const p of lost) open.delete(p.tool_use_id);
    const from = Math.max(0, calls.length - replayMax);
    calls.forEach((call, i) => {
      call.keep = i >= from || !call.end;
      if (!call.keep) tail.left++;
    });
    const out = lost;
    for (const e of events) {
      if (e.prior) { out.push(e.prior); continue; }
      const { use: u, end } = e.call;
      if (!e.call.keep) continue;
      out.push(e.start
        ? payload('PreToolUse', u, u.name, u.input, true)
        : payload(end.failed ? 'PostToolUseFailure' : 'PostToolUse', end, u.name, u.input, true));
    }
    for (const call of calls) if (!call.end) remember(call.use.id, call.use.name, call.use.input, call.use);
    return out;
  }

  /** Read the last `lookback` bytes and start from there. */
  function restart(size) {
    const start = Math.max(0, size - back);
    // One byte before the window tells whether the window starts on a line of its own.
    const from = start > 0 ? start - 1 : 0;
    const buf = readRange(from, size - from);
    pos = from + buf.length;
    first = false;
    carry = null;
    discarding = false;
    let body = buf;
    if (start > 0) {
      const nl = buf.indexOf(NL);
      if (nl < 0) { discarding = true; body = EMPTY; } else body = buf.subarray(nl + 1);
    }
    return settle(takeLines(body));
  }

  function poll() {
    if (closed) return [];
    try {
      const st = fs.statSync(file, { throwIfNoEntry: false });
      if (!st || !st.isFile()) return [];   // not written yet: it may appear later
      const size = st.size, mtimeMs = st.mtimeMs;
      if (!Number.isFinite(size) || size < 0) return [];
      const sameTime = !Number.isFinite(mtimeMs) || mtimeMs === lastMtimeMs;
      const done = out => { lastSize = pos; if (Number.isFinite(mtimeMs)) lastMtimeMs = mtimeMs; return out; };
      if (first) return done(restart(size));
      if (size === pos && (lastSize === -1 || (size === lastSize && sameTime))) {
        lastSize = size;
        if (Number.isFinite(mtimeMs)) lastMtimeMs = mtimeMs;
        return [];
      }
      if (size <= pos) return done(restart(size)); // shrank or rewritten at same size: read again from its end
      if (size - pos > cap) { tail.jumps++; return done(restart(size)); }
      const buf = readRange(pos, size - pos);
      pos += buf.length;
      return done(follow(takeLines(buf)));
    } catch {
      return [];                            // busy, locked or gone for a moment: the next poll tries again
    }
  }

  /** Emit a final line that had no trailing newline (for replay of completed files). */
  function flush() {
    if (closed || discarding || !carry || !carry.length) return [];
    const rest = carry;
    carry = null;
    return follow([rest.toString('utf8')]);
  }

  function close() {
    closed = true;
    lastSize = -1;
    lastMtimeMs = -1;
    open.clear();
    carry = null;
  }

  return tail;
}

/** A small JSON file beside a record, as an object; {} when it is missing, large, a link or not an object. */
function readSmall(file) {
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.size > MAX_META) return {};
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}

/**
 * A session's transcript, followed, and with it the records of its subagents (the note at the top of this file).
 * `session` names the session; without it, or with `subagents: false`, only the transcript is followed.
 * `now` is the clock (tests). The answer is the transcript's own tail: its counts are the transcript's.
 */
function createTail(file, options = {}) {
  const main = followFile(file, options);
  const { session, cwd, lookback } = options;
  if (options.subagents === false || typeof session !== 'string' || !session) return main;
  const now = typeof options.now === 'function' ? options.now : Date.now;
  const base = path.join(path.dirname(file), path.basename(file, '.jsonl'), 'subagents');
  const subs = new Map();          // agent id -> { id, file, run, tail, started, replayed, type, parent, finished }
  const passed = new Map();        // a record not followed -> its size then; it is followed when it has grown
  const journals = new Map();      // a workflow's folder -> { size, done: the agents its journal has a result for }
  let looks = 0, nextLook = 0;

  /** The agents a workflow's journal says are done. Read again only when the journal has grown. */
  function doneIn(run) {
    const journal = path.join(run, 'journal.jsonl');
    let known = journals.get(run);
    try {
      const st = fs.lstatSync(journal);
      if (!st.isFile()) return known ? known.done : null;
      if (known && known.size === st.size) return known.done;
      known = { size: st.size, done: known ? known.done : new Set() };
      const start = Math.max(0, st.size - MAX_JOURNAL), buf = Buffer.allocUnsafe(st.size - start), fd = fs.openSync(journal, 'r');
      let got = 0;
      try { for (let n; got < buf.length && (n = fs.readSync(fd, buf, got, buf.length - got, start + got)) > 0;) got += n; } finally { fs.closeSync(fd); }
      for (const line of buf.toString('utf8', 0, got).split('\n')) {
        if (!line.includes('"result"')) continue;
        let r; try { r = JSON.parse(line); } catch { continue; }
        if (r && r.type === 'result' && typeof r.agentId === 'string' && r.agentId.length <= 128) known.done.add(r.agentId);
      }
      journals.set(run, known);
      return known.done;
    } catch { return known ? known.done : null; }
  }

  /** What a subagent's meta file, and its workflow's journal, say of it now. */
  function refresh(sub) {
    const meta = readSmall(sub.file.replace(/\.jsonl$/, '.meta.json'));
    if (typeof meta.agentType === 'string') sub.type = meta.agentType;
    if (typeof meta.toolUseId === 'string') sub.parent = meta.toolUseId;
    const done = sub.run ? doneIn(sub.run) : null;
    if (meta.finished === true || (done && done.has(sub.id))) sub.finished = true;
  }

  /** List the subagents folder, and each workflow's, for records to follow. `first`: the session was only now opened. */
  function look(first, t) {
    try {
      const sessDir = path.dirname(base);
      if (!fs.lstatSync(sessDir).isDirectory() || !fs.lstatSync(base).isDirectory()) return;
    } catch { return; }
    const folders = [{ dir: base, run: null }];
    try {
      const wf = path.join(base, 'workflows');
      if (fs.lstatSync(wf).isDirectory()) {
        const runs = fs.readdirSync(wf, { withFileTypes: true })
          .filter(e => e.isDirectory() && RUN_NAME.test(e.name))
          .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        for (const e of runs.slice(-MAX_RUNS)) { const dir = path.join(wf, e.name); folders.push({ dir, run: dir }); }
      }
    } catch { /* no workflow ran */ }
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
        if (!st.isFile()) continue;                       // a link is not followed out of the session's folder
        if (was !== undefined && st.size <= was) continue;
        const sub = { id: m[1], file: record, run: folder.run, tail: null, started: false, replayed: first && was === undefined, type: '', parent: '', finished: false };
        if (sub.replayed) {
          // A view that opens on a live session shows the subagents at work, and those that just ended; not every one it ever ran.
          const quiet = t - st.mtimeMs;
          if (quiet <= SUB_OPEN_MS) refresh(sub);
          if (quiet > (sub.finished ? SUB_RECENT_MS : SUB_OPEN_MS)) { passed.set(record, st.size); continue; }
        } else refresh(sub);
        if (subs.size >= MAX_SUBS) continue;
        passed.delete(record);
        sub.tail = followFile(record, { session, cwd, lookback, replay: SUB_REPLAY, agent: sub.id, ...(sub.replayed ? {} : { from: was === undefined ? 0 : was }) });
        subs.set(sub.id, sub);
      }
    }
    while (passed.size > MAX_PASSED) passed.delete(passed.keys().next().value);
  }

  function lifecycle(event, sub) {
    const wy = { src: 'transcript' };
    if (sub.replayed) wy.replay = true;
    if (event === 'SubagentStart' && sub.parent) wy.parent = sub.parent;
    const p = { hook_event_name: event, session_id: session, cwd, agent_id: sub.id, _wy: wy };
    if (sub.type) p.agent_type = sub.type;
    return p;
  }

  function pollSubs() {
    const out = [], t = now();
    if (t >= nextLook) {
      nextLook = t + SUB_LOOK_MS;
      for (const sub of subs.values()) refresh(sub);
      look(looks === 0, t);
      looks++;
    }
    for (const sub of [...subs.values()]) {
      // Its meta file was read before its record is: a subagent said to be finished has written its last line.
      const done = sub.finished, payloads = sub.tail.poll();
      if (!sub.started) { sub.started = true; out.push(lifecycle('SubagentStart', sub)); }
      for (const p of payloads) out.push(p);
      if (!done) continue;
      out.push(lifecycle('SubagentStop', sub));
      sub.tail.close();
      subs.delete(sub.id);
      let size = Number.MAX_SAFE_INTEGER;
      try { size = fs.lstatSync(sub.file).size; } catch { /* gone: nothing more to follow */ }
      passed.set(sub.file, size);                         // followed again if it is carried on (the same record grows)
    }
    return out;
  }

  const pollMain = main.poll, closeMain = main.close;
  let closed = false;
  main.poll = () => {
    const out = pollMain();
    if (closed) return out;
    try { for (const p of pollSubs()) out.push(p); } catch { /* a folder busy or gone for a moment: the next poll looks again */ }
    return out;
  };
  main.close = () => {
    closed = true;
    for (const sub of subs.values()) sub.tail.close();
    subs.clear(); passed.clear(); journals.clear();
    closeMain();
  };
  return main;
}

module.exports = { createTail, followFile, READ_CAP, MAX_OPEN };
