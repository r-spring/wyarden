// @ts-check
/* Wyarden 3D monitor, working mock-up: a process and its ancestors.
 *
 * To show a session's terminal or chat panel, the extension must know whether the session's
 * process runs under one of this window's terminals, or under this window's extension host. That
 * is a question about the process's ancestors: its parent, grandparent and so on. This file
 * answers it, on Windows from one run of Windows PowerShell, on Linux from `/proc`, on macOS from
 * one run of `ps`.
 *
 * The answer decides whether a command runs, so the error to avoid is a stranger taken for a
 * parent. A process id is reused once its process ends: a child whose parent has ended still names
 * the old parent's number, and another program may hold that number now. So a parent is taken only
 * when it did not start after its child.
 *
 * `known` is false only when the process list itself cannot be read (another system, the query
 * failed, or it gave nothing). A process that is not in the list, or on Linux one whose own stat
 * file cannot be read, is not a failure: the chain just ends there, with `known: true`. The start
 * time of the process itself comes back too, so the caller can tell a session's process from a
 * later one that took its id.
 *
 * `ancestors` never throws and never rejects. `walk` is pure and throws only when the table it is
 * given throws (its own `get`, or a getter on a row); `ancestors` catches that.
 */
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawnSync } = require('node:child_process');
const contract = require('./contract.js');

/** A session's process sits 3 to 10 levels under its extension host; 16 leaves room and stays cheap. */
const MAX_DEPTH = 16;

const isPid = v => Number.isSafeInteger(v) && v > 0;

/**
 * A start time as a BigInt, or undefined when it is not known: a bigint or a whole number above 0,
 * or a string of digits that is not zero. A Windows FILETIME is above 2^53, so it arrives as a
 * string and is never read through Number.
 */
function startValue(v) {
  if (typeof v === 'bigint') return v > 0n ? v : undefined;
  if (typeof v === 'number') return Number.isSafeInteger(v) && v > 0 ? BigInt(v) : undefined;
  if (typeof v === 'string' && /^\d{1,40}$/.test(v)) { const n = BigInt(v); return n > 0n ? n : undefined; }
  return undefined;
}
/** True only when both times are known and the parent's is the later. Equal is not later: Linux counts in 10 ms ticks, macOS's `ps` in whole seconds. */
function startedAfter(parentStart, childStart) {
  const p = startValue(parentStart), c = startValue(childStart);
  return p !== undefined && c !== undefined && p > c;
}
const rowOf = (table, pid) => { const row = table.get(pid); return row && typeof row === 'object' ? row : null; };

/**
 * `pid`, then its parent, grandparent and so on. Pure: `table` is a Map of pid -> { parent, start? }.
 * A parent is taken only when it is in the table, is above 0, is not already in the chain, and did
 * not start after its child (when both start times are known). The chain is at most `depth` long
 * when that is a whole number from 1 to MAX_DEPTH, else MAX_DEPTH: never longer.
 */
function walk(pid, table, depth = MAX_DEPTH) {
  if (!isPid(pid)) return [];
  const chain = [pid];
  if (!table || typeof table.get !== 'function') return chain;
  const limit = Number.isInteger(depth) && depth >= 1 && depth <= MAX_DEPTH ? depth : MAX_DEPTH;
  const seen = new Set(chain);
  while (chain.length < limit) {
    const child = rowOf(table, chain[chain.length - 1]);
    if (!child) break;
    const parent = child.parent;
    if (!isPid(parent) || seen.has(parent)) break;
    const up = rowOf(table, parent);
    if (!up || startedAfter(up.start, child.start)) break;
    chain.push(parent);
    seen.add(parent);
  }
  return chain;
}

/* ---------- Windows: one run of Windows PowerShell ---------- */

/**
 * A constant: nothing from a session, a page or a file is ever put into it. One line for each
 * process: `<ProcessId> <ParentProcessId> <CreationDate as FILETIME UTC, or 0>`. Progress is
 * silenced, else the first run writes "Preparing modules" to stderr.
 */
const WINDOWS_QUERY = "$ProgressPreference = 'SilentlyContinue'; " +
  'Get-CimInstance -ClassName Win32_Process -Property ProcessId,ParentProcessId,CreationDate | ForEach-Object { ' +
  '$t = 0; if ($_.CreationDate) { $t = $_.CreationDate.ToFileTimeUtc() }; "$($_.ProcessId) $($_.ParentProcessId) $t" }';

/**
 * How Windows PowerShell is started: by its full path in the system folder, never by bare name
 * (a bare name is looked up in the working folder and on PATH first), and never through a shell.
 */
function powershellCall(env = process.env) {
  const root = env && typeof env.SystemRoot === 'string' && /^[A-Za-z]:\\/.test(env.SystemRoot) ? env.SystemRoot : 'C:\\Windows';
  return {
    file: path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(WINDOWS_QUERY, 'utf16le').toString('base64')],
    options: { shell: false, windowsHide: true, timeout: 15000, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' }
  };
}

/** The table from PowerShell's output. A line that is not three numbers is skipped. A start of 0 is "not known". */
function parseWindows(text) {
  const table = new Map();
  for (const line of String(text == null ? '' : text).split(/\r?\n/)) {
    const m = /^(\d{1,10}) (\d{1,10}) (\d{1,20})$/.exec(line.trim());
    if (!m) continue;
    const start = BigInt(m[3]);
    table.set(Number(m[1]), start > 0n ? { parent: Number(m[2]), start: start.toString() } : { parent: Number(m[2]) });
  }
  return table;
}

/** The output of a call ({file, args, options}), run to its end. */
function runFile({ file, args, options }) {
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, options, (error, stdout) => (error ? reject(error) : resolve(stdout)));
    // The program is given no input; closing it means it never waits for any.
    if (child.stdin) child.stdin.end();
  });
}
const readWindows = async () => parseWindows(await runFile(powershellCall()));

/* ---------- Linux: /proc ---------- */

/**
 * { pid, parent, start } from the text of a `/proc/<pid>/stat`, or null. The command name sits in
 * parentheses and may itself hold spaces and ")", so fields are counted after the LAST ")": the
 * parent is the second (field 4 of the file), the start time the twentieth (field 22, in clock ticks).
 */
function parseStat(text) {
  if (typeof text !== 'string') return null;
  const close = text.lastIndexOf(')');
  const own = /^(\d+) \(/.exec(text);
  if (!own || close < 0) return null;
  const fields = text.slice(close + 1).trim().split(/\s+/);
  if (!/^\d+$/.test(fields[1] || '')) return null;
  const row = { pid: Number(own[1]), parent: Number(fields[1]) };
  if (/^\d+$/.test(fields[19] || '')) row.start = fields[19];
  return row;
}

const readText = file => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };

/**
 * The rows of `pid` and its ancestors, read one at a time: at most MAX_DEPTH files. Null when
 * `/proc/self/stat` cannot be read, so there is no /proc to ask. This process's own row is in the
 * table too: it is a row that was read, and it keeps the table from being empty when `pid` has
 * already ended.
 */
function readLinux(pid, read = readText) {
  const self = parseStat(read('/proc/self/stat'));
  if (!self) return null;
  const table = new Map([[self.pid, { parent: self.parent, start: self.start }]]);
  const visited = new Set();
  let p = pid;
  // Each step reads one file, from the process up; a loop or a missing file ends it.
  while (isPid(p) && !visited.has(p) && visited.size < MAX_DEPTH) {
    visited.add(p);
    let row = table.get(p);
    if (!row) {
      const stat = parseStat(read('/proc/' + p + '/stat'));
      if (!stat) break;
      row = { parent: stat.parent, start: stat.start };
      table.set(p, row);
    }
    p = row.parent;
  }
  return table;
}

/* ---------- macOS: one run of ps ---------- */

/**
 * How macOS's `ps` and `lsof` are started: by their full paths (every Mac has both there), never by bare
 * name and never through a shell, with the Windows query's time and output limits. LC_ALL=C fixes the
 * words of `lstart`; TZ=UTC makes it UTC, so a clock change cannot put a child before its parent.
 * `-ww`: no width limit. Without it ps cuts its last column at 79 characters when it writes to no terminal.
 */
const macOptions = env => ({ shell: false, windowsHide: true, timeout: 15000, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8', env: { ...env, LC_ALL: 'C', TZ: 'UTC' } });
const psCall = (env = process.env) => ({ file: '/bin/ps', args: ['-A', '-ww', '-o', 'pid=', '-o', 'ppid=', '-o', 'lstart=', '-o', 'comm='], options: macOptions(env) });
/** `-nP`: no name lookups for addresses and ports; `-w`: no warnings; `-Fpfn`: one field a line, of the pid, descriptor and name. */
const lsofCall = (pids, env = process.env) => ({ file: '/usr/sbin/lsof', args: ['-nP', '-w', '-Fpfn', '-p', pids.join(',')], options: macOptions(env) });

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** pid, parent, `lstart` ("Sun Nov 29 14:20:57 2026": the day of the month may be padded with a space), then the rest of the line. */
const PS_LINE = /^\s*(\d{1,10})\s+(\d{1,10})\s+[A-Z][a-z]{2}\s+([A-Z][a-z]{2})\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})\s+(\d{4})\s+(\S.*?)\s*$/;

/**
 * The table from `psCall`'s output: pid -> { parent, start?, comm }. `start` is the `lstart` as milliseconds
 * since 1970 UTC, in whole seconds, as a string of digits; a date that does not exist (or is not after 1970)
 * leaves it out. `comm` is the rest of the line: on macOS the program as it was started, often its full
 * path, which may hold spaces. A line of any other shape is skipped.
 */
function parsePs(text) {
  const table = new Map();
  for (const line of String(text == null ? '' : text).split(/\r?\n/)) {
    const m = PS_LINE.exec(line);
    if (!m) continue;
    const [month, day, hour, minute, second, year] = [MONTHS.indexOf(m[3]), ...m.slice(4, 9).map(Number)];
    const ms = Date.UTC(year, month, day, hour, minute, second);
    // Date.UTC rolls 31 February over into March: a date that comes back different did not exist.
    const real = month >= 0 && hour < 24 && minute < 60 && second < 60 && new Date(ms).getUTCDate() === day && new Date(ms).getUTCMonth() === month;
    const row = { parent: Number(m[2]) };
    if (real && ms > 0) row.start = String(ms);
    row.comm = m[9];
    table.set(Number(m[1]), row);
  }
  return table;
}
const readMac = async () => parsePs(await runFile(psCall()));

/* ---------- Linux and macOS: the sessions whose own files a tool's process holds open ---------- */

/**
 * Codex, Grok Build and Antigravity keep no file that names a session's process, as Claude Code does. Each
 * keeps a file of the session open while the session is open, and the file's name holds the session id:
 *   Codex        <home>/sessions/YYYY/MM/DD/rollout-<19 characters of time>-<id>.jsonl
 *   Grok Build   <home>/sessions/<folder>/<id>/<any file, at any depth>
 *   Antigravity  <root>/conversations/<id>.db while a turn runs, <root>/presence/<id>.lock for as long
 *                as the conversation is open, a turn or not, and <root>/brain/<id>/<file> while writing its log
 * All were seen on 29 November 2026: a Codex panel's app-server with two threads' files, a Grok card
 * with its events.jsonl, an Antigravity panel with a working conversation's .db and an idle one's lock.
 * Each `id` gives the session id a file's path holds, or ''.
 */
const SESSION = /^[A-Za-z0-9_-]{1,128}$/;
const BRAIN = /\/antigravity(?:-(?:cli|ide))?\/brain\/([A-Za-z0-9_-]{1,128})\/.+$/;
const isHeldFile = f => typeof f === 'string' && f.startsWith('/') && !f.endsWith(' (deleted)') && !/->0x[0-9a-f]+$/i.test(f);
const between = (f, before, after) => {
  const at = f.lastIndexOf(before);
  if (at < 0 || !f.endsWith(after)) return '';
  const id = f.slice(at + before.length, f.length - after.length);
  return SESSION.test(id) ? id : '';
};
const brainId = f => { const m = BRAIN.exec(f); return m ? m[1] : ''; };
const HELD = {
  codex: { comm: c => c.startsWith('codex'), id: f => { const n = path.posix.basename(f); const id = n.slice(28, -6); return /^rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-/.test(n) && n.endsWith('.jsonl') && SESSION.test(id) ? id : ''; } },
  // The session's folder is the second step below `sessions`; a file may sit deeper (its terminal's logs).
  grok: { comm: c => c.startsWith('grok'), id: f => { const at = f.lastIndexOf('/sessions/'), steps = at < 0 ? [] : f.slice(at + 10).split('/'); return steps.length >= 3 && steps[0].length > 0 && SESSION.test(steps[1]) ? steps[1] : ''; } },
  antigravity: { comm: c => c === 'agy', id: f => between(f, '/conversations/', '.db') || between(f, '/presence/', '.lock') || brainId(f) }
};
const toolOf = comm => Object.keys(HELD).find(agent => HELD[agent].comm(comm));
/** Adds the session `file` names to `out`, unless another process of that tool came first with it. Pids come lowest first. */
function take(out, seen, agent, pid, cwd, file) {
  if (!isHeldFile(file)) return;
  const session = HELD[agent].id(file);
  if (!session || seen.has(agent + ':' + session)) return;
  seen.add(agent + ':' + session);
  out.push({ agent, session, pid, cwd });
}
/** The program's name from macOS ps's `comm`: the last step of its path. ps shows "(name)" for a process whose arguments it cannot read. */
const programOf = comm => { const base = path.posix.basename(String(comm || '')); return /^\(.+\)$/.test(base) ? base.slice(1, -1) : base; };

/**
 * pid -> { cwd?, files } from `lsofCall`'s output. A `p<pid>` line starts a process, an `f<descriptor>` line
 * a file of it, and the `n<name>` line after that names the file, to the end of the line (a name may hold
 * spaces). Only files on a numbered descriptor are kept, as /proc/<pid>/fd holds them: not the program
 * (`txt`) and the like; `cwd` is the process's own folder. Any other line, and a name with no process or
 * descriptor before it, is skipped.
 */
function parseLsof(text) {
  const open = new Map();
  let proc = null, fd = null;
  for (const raw of String(text == null ? '' : text).split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw, value = line.slice(1);
    if (line[0] === 'p') {
      const pid = /^\d{1,10}$/.test(value) ? Number(value) : 0;
      if (isPid(pid) && !open.has(pid)) open.set(pid, { files: [] });
      proc = isPid(pid) ? open.get(pid) : null;
      fd = null;
    } else if (line[0] === 'f') fd = proc ? value : null;
    else if (line[0] === 'n') {
      if (proc && fd !== null && value) {
        if (fd === 'cwd' && value.startsWith('/') && !value.endsWith(' (deleted)')) proc.cwd ??= value;
        else if (/^\d+$/.test(fd)) proc.files.push(value);
      }
      fd = null;
    }
  }
  return open;
}

/**
 * A call's output, waited for; null when it did not start, ran past its time or wrote too much. lsof ends
 * with 1 when a process it was asked about has ended, and still lists the others' files, so 1 is taken too.
 */
function runSync({ file, args, options }) {
  const r = spawnSync(file, args, { ...options, stdio: ['ignore', 'pipe', 'ignore'] });
  return r.error || r.signal || (r.status !== 0 && r.status !== 1) ? null : r.stdout;
}

/** The tools' processes in a `ps` table: pid -> agent. */
function macAgents(psText) {
  const agents = new Map();
  for (const [pid, row] of parsePs(psText)) { const agent = isPid(pid) ? toolOf(programOf(row.comm)) : undefined; if (agent) agents.set(pid, agent); }
  return agents;
}
const macPids = agents => [...agents.keys()].sort((x, y) => x - y);
/** The sessions those processes hold a file of, from `lsof`'s answer. */
function macSessions(agents, lsofText) {
  const open = parseLsof(lsofText);
  const out = [], seen = new Set();
  for (const pid of macPids(agents)) {
    const proc = open.get(pid);                                            // none: ended, or another user's
    if (proc) for (const file of proc.files) take(out, seen, agents.get(pid), pid, proc.cwd, file);
  }
  return out;
}
/** heldSessions on macOS: one `ps` for the tools' processes, then, only while one runs, one `lsof` for their open files. */
function heldMac(run) {
  const psText = run(psCall());
  if (typeof psText !== 'string') return [];
  const agents = macAgents(psText);
  if (!agents.size) return [];
  const lsofText = run(lsofCall(macPids(agents)));
  return typeof lsofText === 'string' ? macSessions(agents, lsofText) : [];
}
async function heldMacAsync(run) {
  const psText = await run(psCall());
  if (typeof psText !== 'string') return [];
  const agents = macAgents(psText);
  if (!agents.size) return [];
  const lsofText = await run(lsofCall(macPids(agents)));
  return typeof lsofText === 'string' ? macSessions(agents, lsofText) : [];
}
/** A call's output, not waited for; null as runSync gives it. */
function runLater({ file, args, options }) {
  return new Promise(resolve => {
    try {
      const child = execFile(file, args, options, (error, stdout) =>
        resolve(!error || (!error.signal && !error.killed && error.code === 1) ? stdout : null));
      if (child.stdin) child.stdin.end();
    } catch {
      resolve(null);
    }
  });
}
// The hub asks every 3 seconds, and lsof can take seconds on a Mac: there the hub is given the last answer that came
// back, and one new look starts in the background when none is running. The answer is one look old.
let macLast = [], macBusy = false;
function heldMacLater(run) {
  if (!macBusy) {
    macBusy = true;
    heldMacAsync(run).then(list => { macLast = list; }, () => { macLast = []; }).finally(() => { macBusy = false; });
  }
  return macLast;
}

/* ---------- Windows: the Antigravity conversations whose presence lock is held ---------- */

/**
 * Windows has no /proc and no lsof, so the files a process holds are not listed. Antigravity's lock shows itself
 * another way: while a conversation is open, agy keeps <root>/presence/<id>.lock locked, and Windows refuses another
 * process's read of a locked file (EBUSY). A closed conversation's lock stays on disk, free. Seen on 7 December
 * 2026: 74 locks, 6 of them held (each an open panel conversation), all 74 read in 5 ms. The holder's process id
 * is not known, so `held: true` stands for it. A lock found free is looked at again after FREE_RECHECK_MS, which
 * is how soon an old conversation opened again shows. `cwd` is the first folder the conversation's transcript
 * names (antigravityRowCwd in lib/replay-providers.js), read once a session. Codex and Grok Build keep no such
 * lock: on Windows they are still known only from their hooks.
 */
const ANTIGRAVITY_ROOTS = ['antigravity', 'antigravity-cli', 'antigravity-ide'];
const TRANSCRIPTS = ['transcript_full.jsonl', 'transcript.jsonl'];
const FREE_RECHECK_MS = 30 * 1000;
const CWD_HEAD = 256 * 1024;                      // how much of a transcript's start is read for its folder
const freeUntil = new Map();                      // a free lock's path -> when it is read again
const lockCwds = new Map();                       // a held session -> { size, cwd } of its transcript

/** 'held' when another process holds the lock (a 1-byte read of it fails with EBUSY), 'free' when the read works, else ''. */
function lockState(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    fs.readSync(fd, Buffer.alloc(1), 0, 1, 0);
    return 'free';
  } catch (error) {
    return fd !== undefined && error && error.code === 'EBUSY' ? 'held' : '';
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* closed already */ } }
  }
}

/** The first folder a conversation's transcript names, or undefined. Read again only while none is found and the file grows. */
function transcriptCwd(root, session) {
  for (const name of TRANSCRIPTS) {
    const file = path.join(root, 'brain', session, '.system_generated', 'logs', name);
    let size;
    try { size = fs.statSync(file).size; } catch { continue; }
    const known = lockCwds.get(session);
    // Only the first CWD_HEAD bytes are read: once those are written, reading them again finds nothing new.
    if (known && known.file === file && (known.cwd || known.size === size || known.size >= CWD_HEAD)) return known.cwd;
    let cwd;
    try {
      const fd = fs.openSync(file, 'r');
      try {
        const head = Buffer.alloc(Math.min(CWD_HEAD, size));
        const read = fs.readSync(fd, head, 0, head.length, 0);
        const rowCwd = require('./replay-providers.js').antigravityRowCwd;
        // A file of Antigravity's own (a skill it read first) names no workspace.
        const own = path.dirname(root);
        for (const line of head.subarray(0, read).toString('utf8').split('\n')) {
          if (line[0] !== '{') continue;
          let row;
          try { row = JSON.parse(line); } catch { continue; }      // the last line may be cut off
          cwd = row && typeof row === 'object' ? rowCwd(row) : undefined;
          if (cwd && !contract.isInside(own, cwd)) break;
          cwd = undefined;
        }
      } finally { fs.closeSync(fd); }
      lockCwds.set(session, { file, size, cwd });
    } catch { cwd = undefined; }
    return cwd;
  }
  return undefined;
}

/** heldSessions on Windows. `isHeld(file)` (true, false, or anything else for "could not tell") is for tests. */
function heldWindows(o) {
  const home = typeof o.home === 'string' ? o.home : os.homedir();
  const state = typeof o.isHeld === 'function'
    ? file => { const held = o.isHeld(file); return held === true ? 'held' : held === false ? 'free' : ''; }
    : lockState;
  const t = Date.now(), out = [], seen = new Set();
  for (const name of ANTIGRAVITY_ROOTS) {
    const root = path.join(home, '.gemini', name), dir = path.join(root, 'presence');
    let names;
    try { names = fs.readdirSync(dir); } catch { continue; }
    for (const file of names) {
      const session = file.endsWith('.lock') ? file.slice(0, -5) : '';
      if (!SESSION.test(session) || seen.has(session)) continue;
      const lock = path.join(dir, file);
      if ((freeUntil.get(lock) || 0) > t) continue;
      const now = state(lock);
      if (now === 'free') freeUntil.set(lock, t + FREE_RECHECK_MS);       // only a read that worked says free
      if (now !== 'held') continue;
      freeUntil.delete(lock);
      seen.add(session);
      const cwd = transcriptCwd(root, session);
      out.push(cwd ? { agent: 'antigravity', session, held: true, cwd } : { agent: 'antigravity', session, held: true });
    }
  }
  // A free lock read again this pass has a new time; one whose time has passed is no longer on disk.
  for (const [lock, until] of freeUntil) if (until <= t) freeUntil.delete(lock);
  for (const session of lockCwds.keys()) if (!seen.has(session)) lockCwds.delete(session);
  return out;
}

/**
 * [{agent, session, pid, cwd}] for each session a Codex, Grok Build or Antigravity process holds a file of,
 * one entry a session (its lowest process id); [] when the list cannot be read. `cwd` is the process's own
 * folder, or undefined. Only names are read (the program's, and where cwd and each open file point): no
 * file is opened. On Linux from `procDir` (default /proc), about 10 ms on a desktop with 500 processes. On
 * macOS, when no `procDir` is given, from one `ps` and, only while such a process runs, one `lsof`, both
 * waited for: not yet timed on a Mac. On Windows, when no `procDir` is given, only Antigravity's open
 * conversations, from their held presence locks (see heldWindows): `held: true` in place of a pid.
 * `options` are for tests: `platform` (default: this system's), `run(call)`, which gives a call's output
 * (or null) in place of running it, and on Windows `home` and `isHeld(file)`.
 * shortcut: on Windows, Codex and Grok Build sessions are known only from their hooks, and no session's process is known, so their terminals are not found; upgrade with a handle query there.
 */
function heldSessions(procDir, options) {
  const o = options && typeof options === 'object' ? options : {};
  const platform = o.platform === undefined ? process.platform : o.platform;
  if (procDir === undefined && platform === 'win32') {
    try { return heldWindows(o); } catch { return []; }
  }
  if (procDir === undefined && platform === 'darwin') {
    if (o.later) return heldMacLater(typeof o.run === 'function' ? o.run : runLater);
    try { return heldMac(typeof o.run === 'function' ? o.run : runSync); } catch { return []; }
  }
  const root = procDir === undefined ? '/proc' : procDir;
  let pids;
  try { pids = fs.readdirSync(root).filter(n => /^[1-9]\d*$/.test(n)).map(Number).sort((x, y) => x - y); } catch { return []; }
  const out = [], seen = new Set();
  for (const pid of pids) {
    const dir = path.posix.join(root, String(pid));
    const comm = readText(dir + '/comm');
    const agent = comm ? toolOf(comm.trim()) : undefined;
    if (!agent) continue;
    let fds, cwd;
    try { fds = fs.readdirSync(dir + '/fd'); } catch { continue; }       // ended, or another user's
    try { cwd = fs.readlinkSync(dir + '/cwd'); } catch { cwd = undefined; }
    if (!cwd || !cwd.startsWith('/') || cwd.endsWith(' (deleted)')) cwd = undefined;
    for (const fd of fds) {
      let file;
      try { file = fs.readlinkSync(dir + '/fd/' + fd); } catch { continue; }   // closed during the scan
      take(out, seen, agent, pid, cwd, file);
    }
  }
  return out;
}
/** The process that holds a file of session `id` of that tool open, or undefined. */
const holder = (agent, id, procDir, options) => {
  const list = heldSessions(procDir, options);
  return Array.isArray(list) ? list.find(s => s.agent === agent && s.session === id)?.pid : undefined;
};

/* ---------- the one call the extension makes ---------- */

const unknown = pid => ({ chain: isPid(pid) ? [pid] : [], known: false });

/**
 * { chain, known, start?, unit? }: see the file's opening comment and `walk`.
 * `start` is the start time of `pid` itself as a string of digits: on Windows its FILETIME in UTC
 * (`unit: 'filetime'`), on Linux field 22 of its own `/proc/<pid>/stat`, clock ticks since boot
 * (`unit: 'ticks'`), on macOS its `lstart` from `ps` as milliseconds since 1970 UTC, in whole seconds
 * (`unit: 'lstart-ms'`). Both keys are left out together when the start is not known, and a start of 0
 * is not known. `options` are for tests: `platform` (default: this system's) and `readTable(pid)`,
 * which gives the table (or a promise of it) in place of the system's own process list.
 */
async function ancestors(pid, options) {
  if (!isPid(pid)) return { chain: [], known: false };
  try {
    const o = options && typeof options === 'object' ? options : {};
    const platform = o.platform === undefined ? process.platform : o.platform;
    if (platform !== 'win32' && platform !== 'linux' && platform !== 'darwin') return unknown(pid);
    const read = typeof o.readTable === 'function' ? o.readTable : platform === 'win32' ? readWindows : platform === 'darwin' ? readMac : readLinux;
    const table = await read(pid);
    if (!(table instanceof Map) || table.size === 0) return unknown(pid);
    const result = { chain: walk(pid, table), known: true };
    const row = rowOf(table, pid), start = row ? startValue(row.start) : undefined;
    if (start !== undefined) {
      result.start = start.toString();
      result.unit = platform === 'win32' ? 'filetime' : platform === 'darwin' ? 'lstart-ms' : 'ticks';
    }
    return result;
  } catch {
    return unknown(pid);
  }
}

// From `walk` on they are exported for the tests only; the extension calls `ancestors` and `holder`, the hub `heldSessions`.
module.exports = { ancestors, holder, heldSessions, walk, MAX_DEPTH, parseWindows, parseStat, readLinux, powershellCall, parsePs, parseLsof, psCall, lsofCall };
