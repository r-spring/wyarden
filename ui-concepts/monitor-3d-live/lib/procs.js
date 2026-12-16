// @ts-check
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawnSync } = require('node:child_process');
const C = require('./contract.js');

const MAX_DEPTH = 16;
const isPid = v => Number.isSafeInteger(v) && v > 0;
const rowOf = (table, pid) => { const r = table.get(pid); return r && typeof r === 'object' ? r : null; };
const readText = file => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };

function startValue(v) {
  if (typeof v === 'bigint') return v > 0n ? v : undefined;
  if (typeof v === 'number') return Number.isSafeInteger(v) && v > 0 ? BigInt(v) : undefined;
  if (typeof v === 'string' && /^\d{1,40}$/.test(v)) { const n = BigInt(v); return n > 0n ? n : undefined; }
  return undefined;
}
function startedAfter(parentStart, childStart) {
  const p = startValue(parentStart), c = startValue(childStart);
  return p !== undefined && c !== undefined && p > c;
}

function walk(pid, table, depth = MAX_DEPTH) {
  if (!isPid(pid)) return [];
  const chain = [pid];
  if (typeof table?.get !== 'function') return chain;
  const limit = Number.isInteger(depth) && depth >= 1 && depth <= MAX_DEPTH ? depth : MAX_DEPTH, seen = new Set(chain);
  while (chain.length < limit) {
    const child = rowOf(table, chain[chain.length - 1]);
    if (!child || !isPid(child.parent) || seen.has(child.parent)) break;
    const up = rowOf(table, child.parent);
    if (!up || startedAfter(up.start, child.start)) break;
    chain.push(child.parent); seen.add(child.parent);
  }
  return chain;
}

const WINDOWS_QUERY = "$ProgressPreference = 'SilentlyContinue'; " +
  'Get-CimInstance -ClassName Win32_Process -Property ProcessId,ParentProcessId,CreationDate | ForEach-Object { ' +
  '$t = 0; if ($_.CreationDate) { $t = $_.CreationDate.ToFileTimeUtc() }; "$($_.ProcessId) $($_.ParentProcessId) $t" }';

function powershellCall(env = process.env) {
  const root = typeof env?.SystemRoot === 'string' && /^[A-Za-z]:\\/.test(env.SystemRoot) ? env.SystemRoot : 'C:\\Windows';
  return {
    file: path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(WINDOWS_QUERY, 'utf16le').toString('base64')],
    options: { shell: false, windowsHide: true, timeout: 15000, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' }
  };
}

function parseWindows(text) {
  const table = new Map();
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = /^(\d{1,10}) (\d{1,10}) (\d{1,20})$/.exec(line.trim());
    if (!m) continue;
    const start = BigInt(m[3]);
    table.set(Number(m[1]), start > 0n ? { parent: Number(m[2]), start: start.toString() } : { parent: Number(m[2]) });
  }
  return table;
}

const runFile = ({ file, args, options }) => new Promise((resolve, reject) => {
  const child = execFile(file, args, options, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  child.stdin?.end();
});
const readWindows = async () => parseWindows(await runFile(powershellCall()));

function parseStat(text) {
  if (typeof text !== 'string') return null;
  const close = text.lastIndexOf(')'), own = /^(\d+) \(/.exec(text);
  if (!own || close < 0) return null;
  const fields = text.slice(close + 1).trim().split(/\s+/);
  if (!/^\d+$/.test(fields[1] || '')) return null;
  return { pid: Number(own[1]), parent: Number(fields[1]), ...(/^\d+$/.test(fields[19] || '') && { start: fields[19] }) };
}

function readLinux(pid, read = readText) {
  const self = parseStat(read('/proc/self/stat'));
  if (!self) return null;
  const table = new Map([[self.pid, { parent: self.parent, start: self.start }]]), visited = new Set();
  for (let p = pid; isPid(p) && !visited.has(p) && visited.size < MAX_DEPTH;) {
    visited.add(p);
    let row = table.get(p);
    if (!row) { const st = parseStat(read(`/proc/${p}/stat`)); if (!st) break; table.set(p, row = { parent: st.parent, start: st.start }); }
    p = row.parent;
  }
  return table;
}

const macOptions = env => ({ shell: false, windowsHide: true, timeout: 15000, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8', env: { ...env, LC_ALL: 'C', TZ: 'UTC' } });
const psCall = (env = process.env) => ({ file: '/bin/ps', args: ['-A', '-ww', '-o', 'pid=', '-o', 'ppid=', '-o', 'lstart=', '-o', 'comm='], options: macOptions(env) });
const lsofCall = (pids, env = process.env) => ({ file: '/usr/sbin/lsof', args: ['-nP', '-w', '-Fpfn', '-p', pids.join(',')], options: macOptions(env) });
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const PS_LINE = /^\s*(\d{1,10})\s+(\d{1,10})\s+[A-Z][a-z]{2}\s+([A-Z][a-z]{2})\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})\s+(\d{4})\s+(\S.*?)\s*$/;

function parsePs(text) {
  const table = new Map();
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = PS_LINE.exec(line);
    if (!m) continue;
    const [month, day, hour, minute, second, year] = [MONTHS.indexOf(m[3]), ...m.slice(4, 9).map(Number)];
    const ms = Date.UTC(year, month, day, hour, minute, second);
    const real = month >= 0 && hour < 24 && minute < 60 && second < 60 && new Date(ms).getUTCDate() === day && new Date(ms).getUTCMonth() === month;
    table.set(Number(m[1]), { parent: Number(m[2]), ...(real && ms > 0 && { start: String(ms) }), comm: m[9] });
  }
  return table;
}
const readMac = async () => parsePs(await runFile(psCall()));

const SESSION = /^[A-Za-z0-9_-]{1,128}$/;
const BRAIN = /\/antigravity(?:-(?:cli|ide))?\/brain\/([A-Za-z0-9_-]{1,128})\/.+$/;
const isHeldFile = f => typeof f === 'string' && f.startsWith('/') && !f.endsWith(' (deleted)') && !/->0x[0-9a-f]+$/i.test(f);
const between = (f, before, after) => {
  const at = f.lastIndexOf(before);
  if (at < 0 || !f.endsWith(after)) return '';
  const id = f.slice(at + before.length, f.length - after.length);
  return SESSION.test(id) ? id : '';
};
const HELD = {
  codex: { comm: c => c.startsWith('codex'), id: f => { const n = path.posix.basename(f), id = n.slice(28, -6); return /^rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-/.test(n) && n.endsWith('.jsonl') && SESSION.test(id) ? id : ''; } },
  grok: { comm: c => c.startsWith('grok'), id: f => { const at = f.lastIndexOf('/sessions/'), steps = at < 0 ? [] : f.slice(at + 10).split('/'); return steps.length >= 3 && steps[0].length > 0 && SESSION.test(steps[1]) ? steps[1] : ''; } },
  antigravity: { comm: c => c === 'agy', id: f => between(f, '/conversations/', '.db') || between(f, '/presence/', '.lock') || (BRAIN.exec(f)?.[1] || '') }
};
const toolOf = comm => Object.keys(HELD).find(a => HELD[a].comm(comm));
const programOf = comm => { const b = path.posix.basename(String(comm || '')); return /^\(.+\)$/.test(b) ? b.slice(1, -1) : b; };

function take(out, seen, agent, pid, cwd, file) {
  if (!isHeldFile(file)) return;
  const session = HELD[agent].id(file);
  if (!session || seen.has(`${agent}:${session}`)) return;
  seen.add(`${agent}:${session}`); out.push({ agent, session, pid, cwd });
}

function parseLsof(text) {
  const open = new Map();
  let proc = null, fd = null;
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw, v = line.slice(1);
    if (line[0] === 'p') {
      const pid = /^\d{1,10}$/.test(v) ? Number(v) : 0;
      if (isPid(pid) && !open.has(pid)) open.set(pid, { files: [] });
      proc = isPid(pid) ? open.get(pid) : null; fd = null;
    } else if (line[0] === 'f') fd = proc ? v : null;
    else if (line[0] === 'n') {
      if (proc && fd !== null && v) {
        if (fd === 'cwd' && v.startsWith('/') && !v.endsWith(' (deleted)')) proc.cwd ??= v;
        else if (/^\d+$/.test(fd)) proc.files.push(v);
      }
      fd = null;
    }
  }
  return open;
}

const runSync = ({ file, args, options }) => {
  const r = spawnSync(file, args, { ...options, stdio: ['ignore', 'pipe', 'ignore'] });
  return r.error || r.signal || (r.status !== 0 && r.status !== 1) ? null : r.stdout;
};
const runLater = ({ file, args, options }) => new Promise(resolve => {
  try {
    const child = execFile(file, args, options, (err, out) => resolve(!err || (!err.signal && !err.killed && err.code === 1) ? out : null));
    child.stdin?.end();
  } catch { resolve(null); }
});

function macAgents(psText) {
  const agents = new Map();
  for (const [pid, row] of parsePs(psText)) { const a = isPid(pid) ? toolOf(programOf(row.comm)) : undefined; if (a) agents.set(pid, a); }
  return agents;
}
function macSessions(agents, lsofText) {
  const open = parseLsof(lsofText), out = [], seen = new Set();
  for (const pid of [...agents.keys()].sort((a, b) => a - b)) {
    const proc = open.get(pid);
    if (proc) for (const file of proc.files) take(out, seen, agents.get(pid), pid, proc.cwd, file);
  }
  return out;
}
function heldMac(run) {
  const ps = run(psCall());
  if (typeof ps !== 'string') return [];
  const agents = macAgents(ps);
  if (!agents.size) return [];
  const lsof = run(lsofCall([...agents.keys()].sort((a, b) => a - b)));
  return typeof lsof === 'string' ? macSessions(agents, lsof) : [];
}
async function heldMacAsync(run) {
  const ps = await run(psCall());
  if (typeof ps !== 'string') return [];
  const agents = macAgents(ps);
  if (!agents.size) return [];
  const lsof = await run(lsofCall([...agents.keys()].sort((a, b) => a - b)));
  return typeof lsof === 'string' ? macSessions(agents, lsof) : [];
}
let macLast = [], macBusy = false;
function heldMacLater(run) {
  if (!macBusy) { macBusy = true; heldMacAsync(run).then(l => { macLast = l; }, () => { macLast = []; }).finally(() => { macBusy = false; }); }
  return macLast;
}

const ANTIGRAVITY_ROOTS = ['antigravity', 'antigravity-cli', 'antigravity-ide'], TRANSCRIPTS = ['transcript_full.jsonl', 'transcript.jsonl'];
const FREE_RECHECK_MS = 30_000, CWD_HEAD = 256 * 1024, freeUntil = new Map(), lockCwds = new Map();

function lockState(file) {
  let fd;
  try { fd = fs.openSync(file, 'r'); fs.readSync(fd, Buffer.alloc(1), 0, 1, 0); return 'free'; }
  catch (e) { return fd !== undefined && e?.code === 'EBUSY' ? 'held' : ''; }
  finally { if (fd !== undefined) try { fs.closeSync(fd); } catch {} }
}

function transcriptCwd(root, session) {
  let cache = lockCwds.get(session);
  for (const name of TRANSCRIPTS) {
    const file = path.join(root, 'brain', session, '.system_generated', 'logs', name);
    let size;
    try { size = fs.statSync(file).size; } catch { continue; }
    const known = cache?.[name];
    if (known?.file === file && (known.cwd || known.size === size || known.size >= CWD_HEAD)) {
      if (known.cwd) return known.cwd;
      continue;
    }
    let cwd;
    try {
      const rowCwd = require('./replay-providers.js').antigravityRowCwd, own = path.dirname(root);
      for (const line of C.readRangeSync(file, 0, Math.min(CWD_HEAD, size)).toString('utf8').split('\n')) {
        if (line[0] !== '{') continue;
        let row;
        try { row = JSON.parse(line); } catch { continue; }
        cwd = row && typeof row === 'object' ? rowCwd(row) : undefined;
        if (cwd && !C.isInside(own, cwd)) break;
        cwd = undefined;
      }
      if (!cache) lockCwds.set(session, cache = {});
      cache[name] = { file, size, cwd };
    } catch { cwd = undefined; }
    if (cwd) return cwd;
  }
  return undefined;
}

function heldWindows(o) {
  const home = typeof o.home === 'string' ? o.home : os.homedir();
  const state = typeof o.isHeld === 'function' ? f => { const h = o.isHeld(f); return h === true ? 'held' : h === false ? 'free' : ''; } : lockState;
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
      if (now === 'free') freeUntil.set(lock, t + FREE_RECHECK_MS);
      if (now !== 'held') continue;
      freeUntil.delete(lock); seen.add(session);
      const cwd = transcriptCwd(root, session);
      out.push({ agent: 'antigravity', session, held: true, ...(cwd && { cwd }) });
    }
  }
  for (const [lock, until] of freeUntil) if (until <= t) freeUntil.delete(lock);
  for (const s of lockCwds.keys()) if (!seen.has(s)) lockCwds.delete(s);
  return out;
}

function heldSessions(procDir, options) {
  const o = options && typeof options === 'object' ? options : {}, platform = o.platform === undefined ? process.platform : o.platform;
  if (procDir === undefined && platform === 'win32') { try { return heldWindows(o); } catch { return []; } }
  if (procDir === undefined && platform === 'darwin') {
    if (o.later) return heldMacLater(typeof o.run === 'function' ? o.run : runLater);
    try { return heldMac(typeof o.run === 'function' ? o.run : runSync); } catch { return []; }
  }
  const root = procDir === undefined ? '/proc' : procDir;
  let pids;
  try { pids = fs.readdirSync(root).filter(n => /^[1-9]\d*$/.test(n)).map(Number).sort((a, b) => a - b); } catch { return []; }
  const out = [], seen = new Set();
  for (const pid of pids) {
    const dir = path.posix.join(root, String(pid)), comm = readText(dir + '/comm'), agent = comm ? toolOf(comm.trim()) : undefined;
    if (!agent) continue;
    let fds, cwd;
    try { fds = fs.readdirSync(dir + '/fd'); } catch { continue; }
    try { cwd = fs.readlinkSync(dir + '/cwd'); } catch {}
    if (!cwd || !cwd.startsWith('/') || cwd.endsWith(' (deleted)')) cwd = undefined;
    for (const fd of fds) try { take(out, seen, agent, pid, cwd, fs.readlinkSync(`${dir}/fd/${fd}`)); } catch {}
  }
  return out;
}
const holder = (agent, id, procDir, options) => {
  const list = heldSessions(procDir, options);
  return Array.isArray(list) ? list.find(s => s.agent === agent && s.session === id)?.pid : undefined;
};

const unknown = pid => ({ chain: isPid(pid) ? [pid] : [], known: false });
async function ancestors(pid, options) {
  if (!isPid(pid)) return { chain: [], known: false };
  try {
    const o = options && typeof options === 'object' ? options : {}, platform = o.platform === undefined ? process.platform : o.platform;
    if (platform !== 'win32' && platform !== 'linux' && platform !== 'darwin') return unknown(pid);
    const read = typeof o.readTable === 'function' ? o.readTable : platform === 'win32' ? readWindows : platform === 'darwin' ? readMac : readLinux;
    const table = await read(pid);
    if (!(table instanceof Map) || !table.size) return unknown(pid);
    const row = rowOf(table, pid), start = row ? startValue(row.start) : undefined;
    return { chain: walk(pid, table), known: true, ...(start !== undefined && { start: start.toString(), unit: platform === 'win32' ? 'filetime' : platform === 'darwin' ? 'lstart-ms' : 'ticks' }) };
  } catch { return unknown(pid); }
}

module.exports = { ancestors, holder, heldSessions, walk, MAX_DEPTH, parseWindows, parseStat, readLinux, powershellCall, parsePs, parseLsof, psCall, lsofCall };
