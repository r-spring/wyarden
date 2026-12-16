// @ts-check
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const VERSION = 1;
const MARK = 'wyarden-monitor';
const AGENTS = ['claude', 'codex', 'grok', 'antigravity', 'gemini'];
const ALL = 'all';
const ELSEWHERE = 'elsewhere';
const LIMITS = {
  name: 80, path: 400, url: 400, body: 8 * 1024 * 1024, ring: 5000,
  perSecond: 200, windows: 64, lingerMs: 20000, silentMs: 30 * 60 * 1000, quietMs: 2 * 60 * 1000
};
const MAX_CLIMB = 64, MAX_GIT_FILE = 4096, MAX_PATH = 4096, ACTION_WAIT_MS = 23000;

/* ---------- shared primitives ---------- */

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (o, k) => { try { return isObject(o) && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined; } catch { return undefined; } };
function remember(map, key, value, cap) {
  map.delete(key);
  map.set(key, value);
  while (map.size > cap) map.delete(map.keys().next().value);
  return value;
}

async function readRange(file, from, length) {
  const len = Math.max(0, length);
  if (!len) return Buffer.alloc(0);
  const buf = Buffer.allocUnsafe(len);
  const fh = await fs.promises.open(file, 'r');
  let got = 0;
  try {
    while (got < len) {
      const { bytesRead: n } = await fh.read(buf, got, len - got, from + got);
      if (!n) break;
      got += n;
    }
  } finally { await fh.close(); }
  return got === len ? buf : buf.subarray(0, got);
}

function readRangeSync(file, from, length) {
  const len = Math.max(0, length);
  if (!len) return Buffer.alloc(0);
  const buf = Buffer.allocUnsafe(len);
  const fd = fs.openSync(file, 'r');
  let got = 0;
  try {
    while (got < len) {
      const n = fs.readSync(fd, buf, got, len - got, from + got);
      if (!n) break;
      got += n;
    }
  } finally { fs.closeSync(fd); }
  return got === len ? buf : buf.subarray(0, got);
}

/* ---------- hub profile & Windows ACL ---------- */

const monitorHome = (env = process.env) => env.WYARDEN_MONITOR_HOME || path.join(os.homedir(), '.wyarden-monitor');
const hubFile = home => path.join(home || monitorHome(), 'hub.json');
const token = () => crypto.randomBytes(32).toString('base64url');
const pickPort = () => 21000 + crypto.randomInt(9000);
const validHub = h => !!h && h.v === VERSION && Number.isInteger(h.port) && h.port > 1023 && h.port < 65536 &&
  typeof h.ingest === 'string' && h.ingest.length >= 32 && typeof h.control === 'string' && h.control.length >= 32;

const WINDOWS_ACL = Buffer.from(String.raw`
$ErrorActionPreference = 'Stop'
$entry = $env:WYARDEN_ACL_ENTRY
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$folder = $env:WYARDEN_ACL_MODE -eq 'folder'
$acl = if ($folder) { [IO.Directory]::GetAccessControl($entry) } else { [IO.File]::GetAccessControl($entry) }
$owner = $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
$elevated = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if ($owner -ne $sid.Value -and !($elevated -and $owner -eq 'S-1-5-32-544')) { exit 1 }
if ($env:WYARDEN_ACL_MODE -eq 'protect') {
  $acl.SetAccessRuleProtection($true, $false)
  foreach ($rule in $acl.GetAccessRules($true, $false, [Security.Principal.SecurityIdentifier])) { $acl.RemoveAccessRuleSpecific($rule) }
  foreach ($identity in @($sid.Value, 'S-1-5-18', 'S-1-5-32-544')) {
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($identity), 'FullControl', 'Allow'))
  }
  [IO.File]::SetAccessControl($entry, $acl)
}
foreach ($rule in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
  if ($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -in @($sid.Value, 'S-1-5-18', 'S-1-5-32-544')) { continue }
  if ($folder) {
    if ($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) { continue }
    $writes = ([int][Security.AccessControl.FileSystemRights]'Write, Delete, DeleteSubdirectoriesAndFiles, ChangePermissions, TakeOwnership') -bor 0x50000000
    if (!(([int]$rule.FileSystemRights) -band $writes)) { continue }
  }
  exit 1
}
`, 'utf16le').toString('base64');
const aclChecked = new Map();

function windowsAcl(file, mode) {
  const shell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  try {
    execFileSync(shell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', WINDOWS_ACL], {
      timeout: 20000, windowsHide: true, stdio: 'ignore',
      env: { ...process.env, WYARDEN_ACL_ENTRY: file, WYARDEN_ACL_MODE: mode }
    });
  } catch { throw new Error('The monitor profile permissions could not be secured.'); }
}

const protectMonitorFile = file => { if (process.platform === 'win32') windowsAcl(file, 'protect'); };

function checkedEntry(file, folder = false) {
  const stat = fs.lstatSync(file, { bigint: true });
  if (!(folder ? stat.isDirectory() : stat.isFile())) throw new Error('Unsafe monitor profile entry');
  if (process.platform !== 'win32') {
    if (stat.uid !== BigInt(process.getuid()) || (stat.mode & (folder ? 0o022n : 0o077n))) throw new Error('Unsafe monitor profile permissions');
  } else {
    const stamp = `${stat.dev}:${stat.ino}:${stat.ctimeNs}`;
    if (aclChecked.get(file) !== stamp) {
      windowsAcl(file, folder ? 'folder' : 'file');
      if (aclChecked.size >= 64) aclChecked.clear();
      aclChecked.set(file, stamp);
    }
  }
  return stat;
}

function readHubFile(home) {
  const file = hubFile(home);
  try {
    checkedEntry(path.dirname(file), true);
    if (checkedEntry(file).size > 4096n) return null;
    const h = JSON.parse(fs.readFileSync(file, 'utf8'));
    return validHub(h) ? h : null;
  } catch { return null; }
}

function ensureHubFile(home) {
  const dir = home || monitorHome(), file = hubFile(dir);
  const had = readHubFile(dir);
  if (had) return had;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  checkedEntry(dir, true);
  const hub = { v: VERSION, port: pickPort(), ingest: token(), control: token(), created: Date.now() };
  const temp = path.join(dir, '.hub-' + crypto.randomBytes(12).toString('hex'));
  let created = false;
  try {
    fs.writeFileSync(temp, '', { flag: 'wx', mode: 0o600 });
    created = true;
    protectMonitorFile(temp);
    fs.writeFileSync(temp, JSON.stringify(hub, null, 2) + '\n', { flush: true });
    fs.linkSync(temp, file);
    return hub;
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const other = readHubFile(dir);
    if (other) return other;
    throw new Error("The 3D monitor's file " + file + ' cannot be read. Check that its permissions allow only your account and the operating system administrators.');
  } finally { if (created) try { fs.unlinkSync(temp); } catch {} }
}

/* ---------- collector addresses & control auth ---------- */

const hookPath = (ingest, agent) => '/' + MARK + '/h/' + ingest + '/' + agent;
const hookUrl = (hub, agent) => 'http://127.0.0.1:' + hub.port + hookPath(hub.ingest, agent);
const HOOK_URL = new RegExp('^http://127\\.0\\.0\\.1:\\d{1,5}/' + MARK + '/h/[A-Za-z0-9_-]+/[a-z]+$');
const isHookUrl = value => typeof value === 'string' && HOOK_URL.test(value);

const keyed = (key, text) => crypto.createHmac('sha256', String(key)).update(text).digest('base64url');
const newNonce = () => Math.floor(Date.now() / 1000).toString(36) + '-' + crypto.randomBytes(18).toString('base64url');
const nonceFresh = (nonce, now, windowMs) => {
  const m = /^([0-9a-z]{1,8})-/.exec(nonce);
  return !!m && Math.abs(now - parseInt(m[1], 36) * 1000) <= windowMs;
};
const actionPath = body => '/v1/action/' + crypto.createHash('sha256').update(body).digest('hex');
const signRequest = (control, method, pathname, nonce) =>
  'Wyarden ' + nonce + '.' + keyed(control, `request\n${method}\n${pathname}\n${nonce}`);
function sameText(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
function checkRequest(control, method, pathname, header) {
  if (typeof header !== 'string' || header.length > 200) return null;
  const m = /^Wyarden ([A-Za-z0-9_-]{16,64})\.([A-Za-z0-9_-]{43})$/.exec(header);
  return m && sameText(m[2], keyed(control, `request\n${method}\n${pathname}\n${m[1]}`)) ? m[1] : null;
}
const hubProof = (control, nonce) => keyed(control, 'hub\n' + nonce);

const NODE_BIN = /(?:^|[\\/])node(?:\.exe)?$/i;
const BRIDGE_FILE = /(?:^|[\\/])collector-v[12]\.js$/;

function isBridgeCommand(command, provider, event) {
  if (typeof command !== 'string') return false;
  const words = command.split(' ');
  if (words.length === 4 && NODE_BIN.test(words[0]) && BRIDGE_FILE.test(words[1])) {
    return words[2] === provider && words[3] === event;
  }
  const encoded = /^\S+\\powershell\.exe -NoProfile -NonInteractive -EncodedCommand ([A-Za-z0-9+/]+={0,2})$/i.exec(command);
  if (encoded) {
    const script = Buffer.from(encoded[1], 'base64').toString('utf16le');
    const m = /^& '([^']*(?:''[^']*)*)' '([^']*(?:''[^']*)*)' ([a-z]+) ([A-Za-z0-9_]+)$/.exec(script);
    return !!m && NODE_BIN.test(m[1].replace(/''/g, "'")) && BRIDGE_FILE.test(m[2].replace(/''/g, "'")) && m[3] === provider && m[4] === event;
  }
  const m = /^(?:'([^']*(?:'\\''[^']*)*)'|([^\s'"&|;`$()<>]+)) '([^']*(?:'\\''[^']*)*)' ([a-z]+) ([A-Za-z0-9_]+)$/.exec(command);
  const bin = m && (m[1] !== undefined ? m[1].replace(/'\\''/g, "'") : m[2]);
  return !!m && NODE_BIN.test(bin) && BRIDGE_FILE.test(m[3].replace(/'\\''/g, "'")) && m[4] === provider && m[5] === event;
}

function isBridgeHook(hook, provider, event) {
  if (!isObject(hook) || hook.type !== 'command') return false;
  if (!Array.isArray(hook.args)) return isBridgeCommand(hook.command, provider, event);
  const [file, ...rest] = hook.args;
  return typeof hook.command === 'string' && NODE_BIN.test(hook.command) &&
    typeof file === 'string' && BRIDGE_FILE.test(file) && rest.length === 2 && rest[0] === provider && rest[1] === event;
}

/* ---------- paths & workspaces ---------- */

const isWinPath = p => /^[A-Za-z]:[\\/]/.test(p) || /^\\\\[^\\]/.test(p);
const isAbsolute = p => typeof p === 'string' && (isWinPath(p) || p.startsWith('/'));
const flavour = p => (isWinPath(p) ? path.win32 : path.posix);
const HOST = process.platform === 'win32' ? path.win32 : path.posix;
const fold = (p, f) => (f === path.win32 || process.platform === 'darwin' ? p.toLowerCase() : p);
const trimSep = (p, f) => (p.length > f.parse(p).root.length ? p.replace(/[\\/]+$/, '') : p);
const lexical = p => { const f = flavour(p); return trimSep(f.normalize(p), f); };
const isNetworkPath = p => /^[\\/]{2}[^\\/]/.test(p);
const isFsRoot = p => { const f = flavour(p), lex = lexical(p), r = f.parse(lex).root; return trimSep(r, f) === lex || r === lex; };
const isLocalAbs = p => typeof p === 'string' && p.length > 0 && p.length <= MAX_PATH && !p.includes('\0') && isAbsolute(p) && !isNetworkPath(p);
const isLocalPath = v => isLocalAbs(v) && path.isAbsolute(v) && flavour(v) === HOST;
const cleanAbs = v => typeof v === 'string' && v.length > 0 && v.length <= MAX_PATH && isAbsolute(v) && v === cleanText(v, MAX_PATH);

function realOf(p) {
  const f = flavour(p), lex = lexical(p);
  if (f !== HOST || isNetworkPath(lex)) return lex;
  try { return trimSep(fs.realpathSync.native(lex), f); } catch { return lex; }
}
const normPath = p => fold(realOf(p), flavour(p));
const wsKey = folder => crypto.createHash('sha256').update(normPath(folder)).digest('hex').slice(0, 12);

function windowKeyOf(folderKeys) {
  const keys = [...new Set((Array.isArray(folderKeys) ? folderKeys : []).filter(k => typeof k === 'string' && /^[0-9a-f]{12}$/.test(k)))].sort();
  if (keys.length <= 1) return keys[0] || '';
  return crypto.createHash('sha256').update('window\n' + keys.join('\n')).digest('hex').slice(0, 12);
}
const windowKey = folderPaths => windowKeyOf((Array.isArray(folderPaths) ? folderPaths : []).filter(p => isAbsolute(p) && p.length <= MAX_PATH).map(wsKey));
const windowName = name => cleanName(String(name ?? '').replace(/\s+\(Workspace\)\s*$/, ''));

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

const MAX_LINK_HOPS = 16;
const unwrapWinLink = link => (process.platform === 'win32' ? link.replace(/^\\\\\?\\([A-Za-z]:[\\/])/, '$1') : link);

async function hasNetworkLink(target, hops = 0) {
  if (!isLocalPath(target) || hops > MAX_LINK_HOPS) return true;
  const lex = lexical(target), root = path.parse(lex).root;
  const parts = lex.slice(root.length).split(/[\\/]+/).filter(Boolean);
  let cur = root;
  for (let i = 0; i < parts.length; i++) {
    cur = path.join(cur, parts[i]);
    let st;
    try { st = await fs.promises.lstat(cur); } catch (e) { return !(e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')); }
    if (!st.isSymbolicLink()) continue;
    let link;
    try { link = await fs.promises.readlink(cur); } catch { return true; }
    const clean = unwrapWinLink(link);
    if (isNetworkPath(clean)) return true;
    const resolved = path.isAbsolute(clean) ? clean : path.resolve(path.dirname(cur), clean);
    if (isNetworkPath(resolved)) return true;
    const rest = parts.slice(i + 1);
    return hasNetworkLink(rest.length ? path.join(resolved, ...rest) : resolved, hops + 1);
  }
  return false;
}

function hasNetworkLinkSync(target, hops = 0) {
  if (!isLocalPath(target) || hops > MAX_LINK_HOPS) return true;
  const lex = lexical(target), root = path.parse(lex).root;
  const parts = lex.slice(root.length).split(/[\\/]+/).filter(Boolean);
  let cur = root;
  for (let i = 0; i < parts.length; i++) {
    cur = path.join(cur, parts[i]);
    let st;
    try { st = fs.lstatSync(cur); } catch (e) { return !(e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')); }
    if (!st.isSymbolicLink()) continue;
    let link;
    try { link = fs.readlinkSync(cur); } catch { return true; }
    const clean = unwrapWinLink(link);
    if (isNetworkPath(clean)) return true;
    const resolved = path.isAbsolute(clean) ? clean : path.resolve(path.dirname(cur), clean);
    if (isNetworkPath(resolved)) return true;
    const rest = parts.slice(i + 1);
    return hasNetworkLinkSync(rest.length ? path.join(resolved, ...rest) : resolved, hops + 1);
  }
  return false;
}

async function localReal(target) {
  if (!isLocalPath(target) || await hasNetworkLink(target)) return null;
  try {
    const real = await fs.promises.realpath(target);
    return isLocalPath(real) ? real : null;
  } catch { return null; }
}

function localRealSync(target) {
  if (!isLocalPath(target) || hasNetworkLinkSync(target)) return null;
  try {
    const real = fs.realpathSync(target);
    return isLocalPath(real) ? real : null;
  } catch { return null; }
}

async function within(root, file) {
  const [realRoot, realFile] = await Promise.all([localReal(root), localReal(file)]);
  if (!realRoot || !realFile) return false;
  const rel = relativeIn(realRoot, realFile);
  return rel !== null && rel !== '.';
}

function sessionRoot(cwd) {
  const f = flavour(cwd), start = lexical(cwd);
  if (f !== HOST || isNetworkPath(start)) return start;
  let dir = start;
  for (let i = 0; i < MAX_CLIMB; i++) {
    try { if (fs.existsSync(f.join(dir, '.git'))) return dir; } catch {}
    const up = f.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return start;
}

const okSegment = s => typeof s === 'string' && s.length > 0 && s.length <= MAX_PATH && !s.includes('\0') && !isNetworkPath(s);

function gitCommonRoot(root) {
  if (!isLocalPath(root)) return null;
  try {
    const readSmallLine = file => {
      const st = fs.lstatSync(file);
      return st.isFile() && st.size > 0 && st.size <= MAX_GIT_FILE ? fs.readFileSync(file, 'utf8').split(/\r?\n/, 1)[0] : '';
    };
    const m = /^gitdir:\s*([^\r\n]+)/i.exec(readSmallLine(path.join(root, '.git')));
    const raw = m ? m[1].trim() : '';
    if (!okSegment(raw)) return null;
    const gitdir = path.resolve(root, raw);
    if (!okSegment(gitdir) || !fs.lstatSync(gitdir).isDirectory()) return null;
    let commonGitDir = null;
    const commonFile = path.join(gitdir, 'commondir');
    let hasCommon = false;
    try { fs.lstatSync(commonFile); hasCommon = true; } catch {}
    if (hasCommon) {
      const rel = readSmallLine(commonFile).trim();
      if (!okSegment(rel)) return null;
      commonGitDir = path.resolve(gitdir, rel);
    } else if (path.basename(path.dirname(gitdir)) === 'worktrees') {
      commonGitDir = path.dirname(path.dirname(gitdir));
    }
    if (!okSegment(commonGitDir) || !fs.lstatSync(commonGitDir).isDirectory() || fold(path.basename(commonGitDir), HOST) !== '.git') return null;
    const commonRoot = path.dirname(commonGitDir);
    if (!okSegment(commonRoot) || !fs.statSync(commonRoot).isDirectory()) return null;
    const commonNorm = normPath(commonRoot);
    return !isNetworkPath(commonNorm) && commonNorm !== normPath(root) ? { root: commonRoot, norm: commonNorm } : null;
  } catch { return null; }
}

const rootCache = new Map();
function rootInfo(cwd) {
  if (!isAbsolute(cwd) || cwd.length > MAX_PATH) return null;
  const key = lexical(cwd);
  let info = rootCache.get(key);
  if (info) return info;
  const root = sessionRoot(key), common = gitCommonRoot(root);
  const base = { root, real: realOf(root), ws: wsKey(root), name: cleanName(flavour(root).basename(root)) || '(root)' };
  info = Object.freeze(common ? Object.assign(base, { commonRoot: common.root, commonNorm: common.norm }) : base);
  return remember(rootCache, key, info, 500);
}

const HOME = (() => { try { const h = os.homedir(); return isAbsolute(h) ? lexical(h) : ''; } catch { return ''; } })();

function outsideForm(abs, home = HOME) {
  if (!isAbsolute(abs)) return '';
  const f = flavour(abs), lex = lexical(abs);
  const inHome = home && flavour(home) === f && !isFsRoot(home) ? relativeIn(home, lex) : null;
  const shown = inHome === '.' ? '~' : inHome !== null ? '~/' + inHome : lex.split(f.sep).join('/');
  return shown === cleanText(shown, LIMITS.path) && !shown.includes('\\') && !shown.split('/').includes('..') ? shown : '';
}

function outsideAbs(shown, home = HOME) {
  if (typeof shown !== 'string' || !shown || shown.length > LIMITS.path || shown.includes('\\') || shown.includes('\0')) return null;
  const parts = shown.split('/');
  if (parts.includes('..')) return null;
  if (parts[0] === '~') return home ? lexical(flavour(home).join(home, ...parts.slice(1))) : null;
  const abs = /^[A-Za-z]:\//.test(shown) || /^\/\/[^/]/.test(shown) ? parts.join('\\') : shown;
  return isAbsolute(abs) ? lexical(abs) : null;
}

function keptPath(info, cwd, file, home = HOME) {
  if (typeof file !== 'string' || !file || !info) return null;
  if (file.length > MAX_PATH || (typeof cwd === 'string' && cwd.length > MAX_PATH)) return { outside: true, name: '?' };
  const f = flavour(info.root), abs = isAbsolute(file) ? file : f.join(cwd || info.root, file);
  const rel = isFsRoot(info.root) ? null : relativeIn(info.root, abs) ?? relativeIn(info.real, abs);
  if (rel !== null) {
    const kept = cleanText(rel, LIMITS.path);
    if (!isAbsolute(kept) && !kept.includes('\\') && !kept.split('/').includes('..')) return kept;
  }
  const name = cleanName(flavour(abs).basename(abs)) || '?', whole = outsideForm(abs, home);
  return whole ? { outside: true, name, path: whole } : { outside: true, name };
}

/* ---------- sanitised text, hashes, ids & build ---------- */

const CONTROL = new RegExp('[' + String.fromCharCode(0) + '-' + String.fromCharCode(0x1f) + String.fromCharCode(0x7f) + '-' + String.fromCharCode(0x9f) + String.fromCharCode(0x2028, 0x2029) + ']', 'g');
const cleanText = (value, max) => String(value ?? '').replace(CONTROL, ' ').trim().slice(0, max).trimEnd();
const cleanName = value => cleanText(value, LIMITS.name);
function cleanUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    const u = new URL(value.trim());
    return u.protocol === 'http:' || u.protocol === 'https:' ? cleanText(u.protocol + '//' + u.host + u.pathname, LIMITS.url) : null;
  } catch { return null; }
}

function inputHash(tool, input, salt) {
  const hash = crypto.createHash('sha256').update(`${salt || ''}\n${String(tool).slice(0, 256)}\n`);
  let values = 4000, chars = 262144;
  const walk = (v, depth) => {
    if (values-- <= 0) return;
    if (v === null || typeof v !== 'object') {
      const text = typeof v === 'string' ? v : String(v), part = text.length > chars ? text.slice(0, chars) : text;
      chars -= part.length;
      hash.update(`${typeof v}${text.length}:${part};`);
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
    for (const k in v) {
      if (values <= 0) break;
      if (!Object.prototype.hasOwnProperty.call(v, k)) continue;
      hash.update(`${k.length}:${k.slice(0, 256)}=`);
      walk(v[k], depth + 1);
    }
    hash.update('}');
  };
  try { walk(input, 0); } catch {}
  return hash.digest('hex').slice(0, 8);
}

const ID = /^[A-Za-z0-9_.:-]{1,80}$/;
const SESSION = /^[A-Za-z0-9_-]{1,128}$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.:[\] -]{0,79}$/;
const short = (value, n) => crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, n);
const isSessionId = value => typeof value === 'string' && SESSION.test(value);
const safeId = value => (typeof value === 'string' && value ? (ID.test(value) ? value : 'id-' + short(value, 12)) : '');
function safeName(value) {
  if (typeof value !== 'string') return '';
  const text = cleanName(value);
  if (!text) return '';
  return value.trim().length <= LIMITS.name && NAME.test(text) && text.split(' ').length <= 4 && !text.includes('  ') ? text : 'unnamed-' + short(value, 6);
}

const BUILD = (() => { try { return String(require('../package.json').version || ''); } catch { return ''; } })();
function newerBuild(a, b) {
  const parts = v => (typeof v === 'string' && /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(v) ? v.split('.').map(Number) : null);
  const x = parts(a), y = parts(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

module.exports = {
  VERSION, MARK, AGENTS, ALL, ELSEWHERE, LIMITS, BUILD, newerBuild,
  isObject, own, remember, readRange, readRangeSync, hasNetworkLink, hasNetworkLinkSync, localReal, localRealSync, within,
  monitorHome, hubFile, readHubFile, ensureHubFile, validHub, token, checkedEntry, protectMonitorFile,
  hookPath, hookUrl, isHookUrl, isBridgeCommand, isBridgeHook, newNonce, nonceFresh, signRequest, checkRequest, hubProof, sameText, actionPath, ACTION_WAIT_MS,
  isWinPath, isAbsolute, isNetworkPath, isLocalAbs, isLocalPath, cleanAbs, isFsRoot, flavour, lexical, realOf, normPath, wsKey, relativeIn, isInside, MAX_PATH, MAX_CLIMB,
  windowKey, windowKeyOf, windowName, sessionRoot, gitCommonRoot, rootInfo, keptPath, outsideForm, outsideAbs, HOME,
  cleanText, cleanName, cleanUrl, inputHash, isSessionId, safeId, safeName
};
