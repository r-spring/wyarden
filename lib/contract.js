// @ts-check
/* Wyarden 3D monitor (Entomatica Add-on v2): shared path, privacy, id and formatting primitives.
 *
 * Plain Node, zero dependencies: every backend module, test and tool shares one implementation
 * for path containment, outside-workspace `~/...` formatting, URL sanitization, id/name safety,
 * and cross-OS path normalisation.
 *
 * Paths: the FORM of a path (Windows or POSIX) is read from the path itself, never from the
 * machine, so both forms can be handled and tested on either system. A path is only looked up on
 * disk when its form matches this machine's OS.
 */
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const VERSION = 1;
const AGENTS = ['claude', 'codex', 'grok', 'antigravity', 'gemini'];
const ALL = 'all';                       // the scope that shows every live session across boards
const ELSEWHERE = 'elsewhere';           // sessions without a board owner (e.g. untrusted/other)
const LIMITS = {
  name: 80,                              // a tool, server or folder name
  path: 400,
  url: 400,
  ring: 5000,                            // recent records retained
  perSecond: 200,                        // events from one session before sampling
  windows: 64,
  lingerMs: 20000,                       // an ended session stays this long, then leaves the scene
  silentMs: 30 * 60 * 1000               // fallback silence sweep if no end signal arrives
};

const token = () => crypto.randomBytes(32).toString('base64url');

/** Two short texts compared in constant time. */
function sameText(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/* ---------- paths ---------- */

const isWinPath = p => /^[A-Za-z]:[\\/]/.test(p) || /^\\\\[^\\]/.test(p);
const isPosixPath = p => p.startsWith('/');
const isAbsolute = p => typeof p === 'string' && (isWinPath(p) || isPosixPath(p));
/** Node's path module for the form this path is written in. */
const flavour = p => (isWinPath(p) ? path.win32 : path.posix);
const HOST = process.platform === 'win32' ? path.win32 : path.posix;
/** Case is ignored for a Windows path anywhere, and for any path on macOS. */
const fold = (p, f) => (f === path.win32 || process.platform === 'darwin' ? p.toLowerCase() : p);
function trimSep(p, f) {
  const root = f.parse(p).root;
  return p.length > root.length ? p.replace(/[\\/]+$/, '') : p;
}
/** Normalised, with no trailing separator. Its own case. Nothing is read from disk. */
const lexical = p => { const f = flavour(p); return trimSep(f.normalize(p), f); };
/**
 * A path on another machine (`\\server\share\...`, or `//server/...`). Never probed on disk so
 * untrusted strings cannot trigger outbound SMB/UNC authentication.
 */
const isNetworkPath = p => /^[\\/]{2}[^\\/]/.test(p);
/** The top of a file system: `/`, or a drive's or a share's root. */
const isFsRoot = p => { const f = flavour(p), lex = lexical(p); return trimSep(f.parse(lex).root, f) === lex || f.parse(lex).root === lex; };
/** The real path when the path exists on this machine, else its lexical form. Its own case. */
function realOf(p) {
  const f = flavour(p), lex = lexical(p);
  if (f !== HOST || isNetworkPath(lex)) return lex;
  try { return trimSep(fs.realpathSync.native(lex), f); } catch { return lex; }
}
/** The form two spellings of one folder share: real, and case-folded where case is ignored. */
const normPath = p => fold(realOf(p), flavour(p));
/** The first 12 hex characters of SHA-256 of the folder's normalised real path. */
const wsKey = folder => crypto.createHash('sha256').update(normPath(folder)).digest('hex').slice(0, 12);

/** The key of a set of folder keys (wsKey). */
function windowKeyOf(folderKeys) {
  const keys = [...new Set((Array.isArray(folderKeys) ? folderKeys : []).filter(k => typeof k === 'string' && /^[0-9a-f]{12}$/.test(k)))].sort();
  if (!keys.length) return '';
  if (keys.length === 1) return keys[0];
  return crypto.createHash('sha256').update('window\n' + keys.join('\n')).digest('hex').slice(0, 12);
}
const windowKey = folderPaths => windowKeyOf((Array.isArray(folderPaths) ? folderPaths : []).filter(p => isAbsolute(p) && p.length <= MAX_PATH).map(wsKey));
const windowName = name => cleanName(String(name == null ? '' : name).replace(/\s+\(Workspace\)\s*$/, ''));

/** `file` relative to `base` with forward slashes, '.' for the folder itself, or null when it is not inside. */
function relativeIn(base, file) {
  if (!isAbsolute(base) || !isAbsolute(file)) return null;
  const f = flavour(base);
  if (flavour(file) !== f) return null;
  const a = fold(lexical(base), f), b = fold(lexical(file), f);
  if (a === b) return '.';
  const prefix = a.endsWith(f.sep) ? a : a + f.sep;
  if (!b.startsWith(prefix)) return null;
  const own = lexical(file), ownBase = lexical(base);
  const ownPrefix = ownBase.endsWith(f.sep) ? ownBase : ownBase + f.sep;
  const tail = fold(own.slice(0, ownPrefix.length), f) === prefix ? own.slice(ownPrefix.length) : b.slice(prefix.length);
  return tail.split(f.sep).join('/');
}
const isInside = (base, file) => relativeIn(base, file) !== null;

const MAX_CLIMB = 64;
const MAX_GIT_FILE = 4096;
const MAX_PATH = 4096;
const isLocalPath = value => isAbsolute(value) && value.length <= MAX_PATH && !value.includes('\0') &&
  path.isAbsolute(value) && !isNetworkPath(value) && flavour(value) === HOST;

/**
 * The nearest folder at or above `cwd` that holds a `.git` entry (folder or worktree file), else `cwd`.
 */
function sessionRoot(cwd) {
  const f = flavour(cwd), start = lexical(cwd);
  if (f !== HOST || isNetworkPath(start)) return start;
  let dir = start;
  for (let level = 0; level < MAX_CLIMB; level++) {
    try { if (fs.existsSync(f.join(dir, '.git'))) return dir; } catch { /* unreadable: keep climbing */ }
    const up = f.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return start;
}

/**
 * For a linked Git worktree whose `<root>/.git` is a small regular file (`gitdir: ...`), resolves
 * the main repository's working tree `{ root, norm }`, or null when `root` is not a linked worktree.
 */
function gitCommonRoot(root) {
  if (typeof root !== 'string' || !isLocalPath(root)) return null;
  try {
    const dotGit = path.join(root, '.git');
    const stat = fs.lstatSync(dotGit);
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_GIT_FILE) return null;
    const firstLine = fs.readFileSync(dotGit, 'utf8').split(/\r?\n/, 1)[0];
    const match = /^gitdir:\s*([^\r\n]+)/i.exec(firstLine);
    if (!match) return null;
    const raw = match[1].trim();
    if (!raw || raw.length > MAX_PATH || raw.includes('\0') || isNetworkPath(raw)) return null;
    const gitdir = path.resolve(root, raw);
    if (gitdir.length > MAX_PATH || isNetworkPath(gitdir)) return null;
    if (!fs.lstatSync(gitdir).isDirectory()) return null;
    let commonGitDir = null;
    const commonFile = path.join(gitdir, 'commondir');
    let commonStat = null;
    try { commonStat = fs.lstatSync(commonFile); } catch { /* absent */ }
    if (commonStat) {
      if (!commonStat.isFile() || commonStat.size <= 0 || commonStat.size > MAX_GIT_FILE) return null;
      const commonRel = fs.readFileSync(commonFile, 'utf8').split(/\r?\n/, 1)[0].trim();
      if (!commonRel || commonRel.length > MAX_PATH || commonRel.includes('\0') || isNetworkPath(commonRel)) return null;
      commonGitDir = path.resolve(gitdir, commonRel);
    } else if (path.basename(path.dirname(gitdir)) === 'worktrees') {
      commonGitDir = path.dirname(path.dirname(gitdir));
    }
    if (!commonGitDir || commonGitDir.length > MAX_PATH || isNetworkPath(commonGitDir)) return null;
    if (!fs.lstatSync(commonGitDir).isDirectory()) return null;
    if (fold(path.basename(commonGitDir), HOST) !== '.git') return null;
    const commonRoot = path.dirname(commonGitDir);
    if (!commonRoot || commonRoot.length > MAX_PATH || isNetworkPath(commonRoot)) return null;
    if (!fs.statSync(commonRoot).isDirectory()) return null;
    const commonNorm = normPath(commonRoot);
    if (isNetworkPath(commonNorm) || commonNorm === normPath(root)) return null;
    return { root: commonRoot, norm: commonNorm };
  } catch {
    return null;
  }
}

const rootCache = new Map();
function rootInfo(cwd) {
  if (!isAbsolute(cwd) || cwd.length > MAX_PATH) return null;
  const key = lexical(cwd);
  let info = rootCache.get(key);
  if (info) return info;
  const root = sessionRoot(key), f = flavour(root);
  const common = gitCommonRoot(root);
  const base = { root, real: realOf(root), ws: wsKey(root), name: cleanName(f.basename(root)) || '(root)' };
  info = Object.freeze(common ? Object.assign(base, { commonRoot: common.root, commonNorm: common.norm }) : base);
  if (rootCache.size >= 500) rootCache.delete(rootCache.keys().next().value);
  rootCache.set(key, info);
  return info;
}

const HOME = (() => { try { const home = os.homedir(); return isAbsolute(home) ? lexical(home) : ''; } catch { return ''; } })();

/**
 * The whole path of a file or folder outside a session's root: forward slashes, `~/...` inside
 * this machine's home folder so the OS username is never exposed.
 */
function outsideForm(abs, home = HOME) {
  if (!isAbsolute(abs)) return '';
  const f = flavour(abs), lex = lexical(abs);
  const inHome = home && flavour(home) === f && !isFsRoot(home) ? relativeIn(home, lex) : null;
  const shown = inHome === '.' ? '~' : inHome !== null ? '~/' + inHome : lex.split(f.sep).join('/');
  return shown === cleanText(shown, LIMITS.path) && !shown.includes('\\') && !shown.split('/').includes('..') ? shown : '';
}

/** The absolute path an outsideForm stands for, in its own form, or null when invalid. */
function outsideAbs(shown, home = HOME) {
  if (typeof shown !== 'string' || !shown || shown.length > LIMITS.path || shown.includes('\\') || shown.includes('\0')) return null;
  const parts = shown.split('/');
  if (parts.includes('..')) return null;
  if (parts[0] === '~') return home ? lexical(flavour(home).join(home, ...parts.slice(1))) : null;
  const abs = /^[A-Za-z]:\//.test(shown) || /^\/\/[^/]/.test(shown) ? parts.join('\\') : shown;
  return isAbsolute(abs) ? lexical(abs) : null;
}

/**
 * Path normalised relative to `info.root`, or `{ outside: true, name, path? }` outside the root.
 */
function keptPath(info, cwd, file, home = HOME) {
  if (typeof file !== 'string' || !file || !info) return null;
  if (file.length > MAX_PATH || (typeof cwd === 'string' && cwd.length > MAX_PATH)) return { outside: true, name: '?' };
  const f = flavour(info.root);
  const abs = isAbsolute(file) ? file : f.join(cwd || info.root, file);
  const rel = isFsRoot(info.root) ? null : relativeIn(info.root, abs) ?? relativeIn(info.real, abs);
  if (rel !== null) {
    const kept = cleanText(rel, LIMITS.path);
    if (!isAbsolute(kept) && !kept.includes('\\') && !kept.split('/').includes('..')) return kept;
  }
  const name = cleanName(flavour(abs).basename(abs)) || '?', whole = outsideForm(abs, home);
  return whole ? { outside: true, name, path: whole } : { outside: true, name };
}

/* ---------- text, URLs, ids and names ---------- */

const CONTROL = new RegExp('[' + String.fromCharCode(0) + '-' + String.fromCharCode(0x1f) + String.fromCharCode(0x7f) + '-' + String.fromCharCode(0x9f) + String.fromCharCode(0x2028, 0x2029) + ']', 'g');
function cleanText(value, max) {
  return String(value == null ? '' : value).replace(CONTROL, ' ').trim().slice(0, max).trimEnd();
}
const cleanName = value => cleanText(value, LIMITS.name);

/** Scheme, host and path only: no credentials, no query, no fragment. Null if not http(s). */
function cleanUrl(value) {
  if (typeof value !== 'string') return null;
  let url;
  try { url = new URL(value.trim()); } catch { return null; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  return cleanText(url.protocol + '//' + url.host + url.pathname, LIMITS.url);
}

function inputHash(tool, input, salt) {
  const hash = crypto.createHash('sha256').update(String(salt || '') + '\n' + String(tool).slice(0, 256) + '\n');
  let values = 4000, chars = 262144;
  const walk = (v, depth) => {
    if (values-- <= 0) return;
    if (v === null || typeof v !== 'object') {
      const text = typeof v === 'string' ? v : String(v);
      const part = text.length > chars ? text.slice(0, chars) : text;
      chars -= part.length;
      hash.update(typeof v + text.length + ':' + part + ';');
      return;
    }
    if (depth >= 16) { hash.update('deeper;'); return; }
    if (Array.isArray(v)) {
      hash.update('[' + v.length + ';');
      for (let i = 0; i < v.length && values > 0; i++) walk(v[i], depth + 1);
      hash.update(']');
      return;
    }
    hash.update('{');
    for (const key in v) {
      if (values <= 0) break;
      if (!Object.prototype.hasOwnProperty.call(v, key)) continue;
      hash.update(key.length + ':' + key.slice(0, 256) + '=');
      walk(v[key], depth + 1);
    }
    hash.update('}');
  };
  try { walk(input, 0); } catch { /* bounded fallback */ }
  return hash.digest('hex').slice(0, 8);
}

const ID = /^[A-Za-z0-9_.:-]{1,80}$/;
const SESSION = /^[A-Za-z0-9_-]{1,128}$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.:[\] -]{0,79}$/;
const short = (value, n) => crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, n);
const isSessionId = value => typeof value === 'string' && SESSION.test(value);

function safeId(value) {
  if (typeof value !== 'string' || !value) return '';
  return ID.test(value) ? value : 'id-' + short(value, 12);
}

function safeName(value) {
  if (typeof value !== 'string') return '';
  const text = cleanName(value);
  if (!text) return '';
  const fits = value.trim().length <= LIMITS.name && NAME.test(text) && text.split(' ').length <= 4 && !text.includes('  ');
  return fits ? text : 'unnamed-' + short(value, 6);
}

const BUILD = (() => {
  try { return String(require('../manifest.json').version || require('../package.json').version || ''); } catch { return ''; }
})();

module.exports = {
  VERSION, AGENTS, ALL, ELSEWHERE, LIMITS, BUILD, token, sameText,
  isWinPath, isAbsolute, isNetworkPath, isLocalPath, isFsRoot, flavour, lexical, realOf, normPath, wsKey, relativeIn, isInside, MAX_PATH, MAX_CLIMB,
  windowKey, windowKeyOf, windowName,
  sessionRoot, gitCommonRoot, rootInfo, keptPath, outsideForm, outsideAbs, HOME,
  cleanText, cleanName, cleanUrl, inputHash, isSessionId, safeId, safeName
};
