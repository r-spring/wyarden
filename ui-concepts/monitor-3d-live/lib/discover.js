// @ts-check
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const C = require('./contract.js');

const MAX_SESSION_FILE = 256 * 1024;
const STATUSES = new Set(['busy', 'idle', 'waiting']), ENTRIES = new Set(['claude-vscode', 'cli', 'sdk-cli']);
const isDir = p => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

function claudeConfigDirs({ home = os.homedir(), env = process.env } = {}) {
  const out = [], seen = new Set();
  const add = dir => {
    if (C.isNetworkPath(dir) || !isDir(dir)) return;
    const key = C.normPath(dir);
    if (!seen.has(key)) { seen.add(key); out.push(C.lexical(dir)); }
  };
  if (typeof home === 'string' && home) {
    const f = C.flavour(home), accounts = f.join(home, '.claude-accounts');
    add(f.join(home, '.claude'));
    let names = [];
    try { names = fs.readdirSync(accounts); } catch {}
    for (const name of names.filter(n => !n.endsWith('.lock')).sort()) add(f.join(accounts, name));
  }
  const fromEnv = env?.CLAUDE_CONFIG_DIR;
  if (typeof fromEnv === 'string' && fromEnv.trim()) add(C.isAbsolute(fromEnv) ? fromEnv : path.resolve(fromEnv));
  return out;
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0 || pid > 0x7fffffff) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e?.code === 'EPERM'; }
}

function transcriptPath(configDir, cwd, sessionId) {
  let name = cwd.replace(/[^a-zA-Z0-9]/g, '-');
  if (name.length > 200) {
    let h = 0;
    for (let i = 0; i < cwd.length; i++) h = (h << 5) - h + cwd.charCodeAt(i) | 0;
    name = name.slice(0, 200) + '-' + Math.abs(h).toString(36);
  }
  return C.flavour(configDir).join(configDir, 'projects', name, sessionId + '.jsonl');
}

function darwinAlt(cwd) {
  for (const root of ['/tmp', '/var', '/etc']) {
    if (cwd === root || cwd.startsWith(root + '/')) return '/private' + cwd;
    const priv = '/private' + root;
    if (cwd === priv || cwd.startsWith(priv + '/')) return cwd.slice(8);
  }
  return null;
}

/** @param {string} session @param {string} cwd @param {{ platform?: string, dirs?: string[] }} [options] */
async function claudeRecord(session, cwd, options = {}) {
  if (!C.isSessionId(session) || !C.isAbsolute(cwd) || C.isNetworkPath(cwd) || !path.isAbsolute(cwd)) return null;
  const o = options && typeof options === 'object' ? options : {};
  const platform = o.platform === undefined ? process.platform : o.platform;
  const dirs = Array.isArray(o.dirs) ? o.dirs : claudeConfigDirs(), cwds = [cwd];
  const alt = platform === 'darwin' ? darwinAlt(cwd) : null;
  if (alt && !cwds.includes(alt)) cwds.push(alt);
  try { const real = await fs.promises.realpath(cwd); if (C.isAbsolute(real) && !C.isNetworkPath(real) && !cwds.includes(real)) cwds.push(real); } catch {}
  for (const dir of dirs) {
    if (typeof dir !== 'string' || !dir || C.isNetworkPath(dir)) continue;
    for (const c of cwds) {
      const file = transcriptPath(dir, c, session);
      try { if ((await fs.promises.lstat(file)).isFile()) return { file }; } catch {}
    }
  }
  return null;
}

function readSessionFile(file) {
  try {
    const st = fs.statSync(file, { throwIfNoEntry: false });
    if (!st?.isFile() || st.size > MAX_SESSION_FILE) return null;
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    return C.isObject(s) ? s : null;
  } catch { return null; }
}

function liveClaudeSessions(dirs, { alive = pidAlive } = {}) {
  const byId = new Map();
  for (const dir of Array.isArray(dirs) ? dirs : []) {
    if (typeof dir !== 'string' || !dir) continue;
    const f = C.flavour(dir), folder = f.join(dir, 'sessions');
    let names;
    try { names = fs.readdirSync(folder).filter(n => n.endsWith('.json')).sort(); } catch { continue; }
    for (const name of names) {
      const s = readSessionFile(f.join(folder, name));
      if (!s || !Number.isInteger(s.pid) || s.pid <= 0 || !C.isSessionId(s.sessionId) || typeof s.cwd !== 'string' || !s.cwd) continue;
      let up = false;
      try { up = alive(s.pid); } catch {}
      if (!up) continue;
      const start = s.procStartFt ?? s.procStart;
      const title = typeof s.name === 'string' && s.nameSource !== 'derived' ? C.cleanText(s.name, 80) : '';
      const entry = {
        agent: 'claude', session: s.sessionId, key: 'claude:' + s.sessionId, cwd: s.cwd, pid: s.pid,
        status: STATUSES.has(s.status) ? s.status : undefined,
        waitingFor: typeof s.waitingFor === 'string' && s.waitingFor ? C.cleanText(s.waitingFor, 200) : undefined,
        updatedAt: num(s.updatedAt), statusUpdatedAt: num(s.statusUpdatedAt),
        procStart: typeof start === 'string' && /^\d{1,40}$/.test(start) ? start : undefined,
        entry: ENTRIES.has(s.entrypoint) ? s.entrypoint : undefined,
        title: title || undefined, configDir: dir, transcript: transcriptPath(dir, s.cwd, s.sessionId)
      };
      const had = byId.get(entry.session), stamp = e => e.statusUpdatedAt ?? e.updatedAt ?? -Infinity;
      if (!had || stamp(entry) > stamp(had)) byId.set(entry.session, entry);
    }
  }
  return [...byId.values()];
}

module.exports = { claudeConfigDirs, liveClaudeSessions, pidAlive, transcriptPath, claudeRecord };
