// @ts-check
/* Wyarden 3D monitor: a session that has ended, replayed from its record (Wyarden 3D Monitor: Replay a Recent Session…).
 *
 * The list comes from the records on disk, read when the owner asks, so it survives a restart and keeps nothing of its
 * own: Claude Code's transcripts, `<config>/projects/<folder>/<session>.jsonl`, in every config folder the hub knows
 * (lib/discover.js claudeConfigDirs), newest first, without the sessions that are live now. An entry is named by the
 * title the record states (`ai-title`, or `custom-title` after a rename), else by its folder; never by a prompt.
 *
 * A replay reads the record whole (its last RECORD_CAP bytes) with the hub's own transcript reader (lib/transcript.js),
 * and turns it into events with a hub core of its own, so what a replay shows is what the live monitor would have
 * shown, under the same privacy rules. Each event keeps the record's own time. Only Claude Code is replayed: the other
 * tools' calls reach the monitor through their collectors, and no reader turns their records into events yet. A
 * subagent's own calls (in its own record) are not in a replay either.
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const C = require('./contract.js');
const collectors = require('./collectors.js');
const { claudeConfigDirs, liveClaudeSessions } = require('./discover.js');
const { createHubCore } = require('./hub-core.js');
const { createNormaliser } = require('./normalise.js');
const { readFacts } = require('./session-facts.js');
const { followFile } = require('./transcript.js');

const LIST_MAX = 30;                     // entries offered
const MAX_LOOKS = 5000;                  // records looked at (one lstat each) for one list
const HEAD = 64 * 1024;                  // bytes read from a record's start for its first time
const TAIL = 256 * 1024;                 // bytes read from its end for its title and folder
const RECORD_CAP = 32 * 1024 * 1024;     // most bytes of a record replayed: its last ones
const EVENTS_MAX = 20000;                // most events in one replay: the last ones
const SESSION_FILE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i;
const TITLE_MAX = 80;

async function readRange(file, from, length) {
  const buf = Buffer.alloc(Math.max(0, length));
  const fh = await fs.promises.open(file, 'r');
  try { const { bytesRead } = await fh.read(buf, 0, buf.length, from); return buf.subarray(0, bytesRead).toString('utf8'); } finally { await fh.close(); }
}
const parsed = line => { try { const r = JSON.parse(line); return r && typeof r === 'object' && !Array.isArray(r) ? r : null; } catch { return null; } };

/** What an entry is called, from the record: { title?, folder?, started? }. Lines cut by a window do not parse and are passed over. */
async function describe(file, size) {
  const out = {};
  try {
    const tail = await readRange(file, Math.max(0, size - TAIL), Math.min(TAIL, size));
    const lines = tail.split('\n');
    for (let i = lines.length - 1; i >= 0 && (!out.title || !out.folder); i--) {
      const line = lines[i];
      if (!line || line[0] !== '{' || !/title|"cwd"/.test(line)) continue;
      const r = parsed(line);
      if (!r) continue;
      const named = r.type === 'custom-title' ? r.customTitle : r.type === 'ai-title' ? r.aiTitle : undefined;
      if (!out.title && typeof named === 'string' && C.cleanText(named, TITLE_MAX)) out.title = C.cleanText(named, TITLE_MAX);
      if (!out.folder && typeof r.cwd === 'string' && C.isAbsolute(r.cwd)) out.folder = C.cleanName(C.flavour(r.cwd).basename(r.cwd));
    }
    const head = await readRange(file, 0, Math.min(HEAD, size));
    for (const line of head.split('\n')) {
      if (!line.includes('"timestamp"')) continue;
      const r = parsed(line), t = r && typeof r.timestamp === 'string' ? Date.parse(r.timestamp) : NaN;
      if (Number.isFinite(t)) { out.started = t; break; }
    }
  } catch { /* unreadable now: named by its file's time only */ }
  return out;
}

/**
 * async listRecent(options?) -> [{ agent: 'claude', session, file, size, at, title?, folder?, started? }], newest first
 *   options.dirs  Claude Code config folders (default: claudeConfigDirs())
 *   options.live  session ids to leave out (default: the sessions live now)
 *   options.max   most entries (LIST_MAX)
 * `at` is when the record was last written (ms). Never rejects: [] is "none found".
 */
async function listRecent(options = {}) {
  const dirs = Array.isArray(options.dirs) ? options.dirs : claudeConfigDirs();
  const live = options.live instanceof Set ? options.live : new Set(liveClaudeSessions(dirs).map(s => s.session));
  const max = Number.isSafeInteger(options.max) && options.max > 0 ? Math.min(options.max, LIST_MAX) : LIST_MAX;
  const found = [];
  let looks = 0;
  for (const dir of dirs) {
    const projects = path.join(dir, 'projects');
    let folders = [];
    try { folders = await fs.promises.readdir(projects, { withFileTypes: true }); } catch { continue; }
    for (const folder of folders) {
      if (!folder.isDirectory()) continue;
      let names = [];
      try { names = await fs.promises.readdir(path.join(projects, folder.name)); } catch { continue; }
      for (const name of names) {
        const m = SESSION_FILE.exec(name);
        if (!m || live.has(m[1]) || looks >= MAX_LOOKS) continue;
        looks++;
        const file = path.join(projects, folder.name, name);
        const st = await fs.promises.lstat(file).catch(() => null);
        if (st && st.isFile() && st.size > 0) found.push({ agent: 'claude', session: m[1], file, size: st.size, at: st.mtimeMs });
      }
    }
  }
  // One session in two config folders: the newer record.
  const newest = new Map();
  for (const r of found.sort((a, b) => b.at - a.at)) if (!newest.has(r.session)) newest.set(r.session, r);
  const out = [...newest.values()].slice(0, max);
  for (const r of out) Object.assign(r, await describe(r.file, r.size));
  return out;
}

/**
 * async readReplay(file, session, options?) -> { events, cut, skipped }
 *   events   the session's events in record order, as the hub sends them (media/model.js), each with the record's time
 *   cut      true when the record's start, or its oldest events, were left out (RECORD_CAP, EVENTS_MAX)
 * Throws when the record cannot be read.
 */
async function readReplay(file, session, options = {}) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || C.isNetworkPath(file) || !C.isSessionId(session)) throw new Error('not a session record');
  const st = await fs.promises.stat(file);
  if (!st.isFile()) throw new Error('not a session record');
  const from = Math.max(0, st.size - RECORD_CAP);
  const tail = followFile(file, { session, from, cap: RECORD_CAP });
  let payloads;
  try { payloads = tail.poll() || []; } finally { tail.close(); }

  let t = 0;
  const events = [];
  const normaliser = createNormaliser({ rootInfo: C.rootInfo, adapters: collectors.adapters() });
  const core = createHubCore({ normaliser, now: () => t, schedule: () => () => {}, log: () => {}, epoch: 'replay00', rootInfo: C.rootInfo });
  core.onSend = (id, message) => {
    if (message && message.type === 'records' && Array.isArray(message.records)) for (const r of message.records) if (r && typeof r.ev === 'string') events.push(r);
  };
  core.attach({ id: 'replay', app: 'replay', name: 'replay', pid: 0, folders: [], scope: C.ALL });
  const facts = options.facts === false ? {} : await readFacts(file, 'claude');
  let told = false;
  for (const p of payloads) {
    const at = p && p._wy && p._wy.at;
    if (Number.isFinite(at)) t = at; else if (!t) t = st.mtimeMs;
    core.ingest(p, { source: 'transcript', t });
    // The model and effort the record names, said once the session is there.
    if (!told && core.session('claude:' + session)) { told = true; core.setFacts('claude:' + session, facts, t); }
  }
  const cut = from > 0 || events.length > EVENTS_MAX;
  return { events: events.length > EVENTS_MAX ? events.slice(-EVENTS_MAX) : events, cut, skipped: tail.skipped };
}

module.exports = { listRecent, readReplay, LIST_MAX, RECORD_CAP, EVENTS_MAX };
