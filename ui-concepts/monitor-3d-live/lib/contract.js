// @ts-check
/* Wyarden 3D monitor, working mock-up: the rules every part shares.
 *
 * Plain Node, no package, no `vscode`: the hub, the collector set-up, the tests and the extension
 * host all load this one file, so a workspace key, a collector address and "is this path inside
 * that folder" each have one implementation.
 *
 * Paths: the FORM of a path (Windows or POSIX) is read from the path itself, never from the
 * machine, so both forms can be handled and tested on either system. A path is only looked up on
 * disk when its form is this machine's.
 */
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const VERSION = 1;
/** In every collector address. It is how set-up and removal recognise their own entries. */
const MARK = 'wyarden-monitor';
const AGENTS = ['claude', 'codex', 'grok', 'antigravity', 'gemini'];
const ALL = 'all';                       // the scope that shows every live session
/* The scope of the sessions that work in a folder no editor window has open. Like ALL it is no workspace's key
   (those are 12 hex characters), so it cannot be mistaken for one. */
const ELSEWHERE = 'elsewhere';
const LIMITS = {
  name: 80,                              // a tool, server or folder name
  path: 400,
  url: 400,
  body: 8 * 1024 * 1024,                 // one hook payload; larger is dropped and counted
  ring: 5000,                            // recent records the hub remembers
  perSecond: 200,                        // events from one session; above this they are sampled
  windows: 64,
  lingerMs: 20000,                       // an ended session stays this long, then leaves the scene
  silentMs: 30 * 60 * 1000,              // a session with no end signal and no event for this long has ended
  quietMs: 2 * 60 * 1000                 // a set-up collector silent this long while its sessions work is reported
};

/* ---------- where the hub keeps its one file ---------- */

/** The hub's folder. WYARDEN_MONITOR_HOME is for tests. */
const monitorHome = (env = process.env) => env.WYARDEN_MONITOR_HOME || path.join(os.homedir(), '.wyarden-monitor');
const hubFile = home => path.join(home || monitorHome(), 'hub.json');
const token = () => crypto.randomBytes(32).toString('base64url');
/** Below every system's range of temporary ports (Linux starts at 32768, Windows at 49152). */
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
# An elevated process (Run as administrator, or UAC turned off) makes its files owned by the Administrators group.
$elevated = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if ($owner -ne $sid.Value -and !($elevated -and $owner -eq 'S-1-5-32-544')) { exit 1 }
if ($env:WYARDEN_ACL_MODE -eq 'protect') {
  $acl.SetAccessRuleProtection($true, $false)
  foreach ($rule in $acl.GetAccessRules($true, $false, [Security.Principal.SecurityIdentifier])) {
    $acl.RemoveAccessRuleSpecific($rule)
  }
  foreach ($identity in @($sid.Value, 'S-1-5-18', 'S-1-5-32-544')) {
    $principal = [Security.Principal.SecurityIdentifier]::new($identity)
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($principal, 'FullControl', 'Allow'))
  }
  [IO.File]::SetAccessControl($entry, $acl)
}
foreach ($rule in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
  if ($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -in @($sid.Value, 'S-1-5-18', 'S-1-5-32-544')) { continue }
  if ($folder) {
    if ($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) { continue }
    $writes = [Security.AccessControl.FileSystemRights]'Write, Delete, DeleteSubdirectoriesAndFiles, ChangePermissions, TakeOwnership'
    if (!(($rule.FileSystemRights -band $writes))) { continue }
  }
  exit 1
}
`, 'utf16le').toString('base64');
const aclChecked = new Map();

function windowsAcl(file, mode) {
  const shell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  try {
    execFileSync(shell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', WINDOWS_ACL], {
      // A cold start of Windows PowerShell can take more than 5 seconds (it did on a CI runner); a check that
      // timed out would stop the monitor with "could not be secured".
      timeout: 20000, windowsHide: true, stdio: 'ignore',
      env: { ...process.env, WYARDEN_ACL_ENTRY: file, WYARDEN_ACL_MODE: mode }
    });
  } catch { throw new Error('The monitor profile permissions could not be secured.'); }
}

function protectMonitorFile(file) {
  if (process.platform === 'win32') windowsAcl(file, 'protect');
}

function checkedEntry(file, folder = false) {
  const stat = fs.lstatSync(file, { bigint: true });
  if (!(folder ? stat.isDirectory() : stat.isFile())) throw new Error('Unsafe monitor profile entry');
  if (process.platform !== 'win32') {
    if (stat.uid !== BigInt(process.getuid()) || (stat.mode & (folder ? 0o022n : 0o077n))) throw new Error('Unsafe monitor profile permissions');
  } else {
    const stamp = [stat.dev, stat.ino, stat.ctimeNs].join(':');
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
    const stat = checkedEntry(file);
    if (stat.size > 4096n) return null;
    const h = JSON.parse(fs.readFileSync(file, 'utf8'));
    return validHub(h) ? h : null;
  } catch { return null; }
}
/**
 * The port and the two tokens, made once. The collectors' addresses hold the port and the ingest
 * token, so an existing file is never replaced: a file that cannot be read is an error to show.
 */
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
  }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const other = readHubFile(dir);                 // another window made it at the same moment
    if (other) return other;
    throw new Error('The 3D monitor\'s file ' + file + ' cannot be read. Check that its permissions allow only your account and the operating system administrators.');
  }
  finally { if (created) { try { fs.unlinkSync(temp); } catch { /* no longer present */ } } }
}

/* ---------- collector addresses ---------- */

const hookPath = (ingest, agent) => '/' + MARK + '/h/' + ingest + '/' + agent;
const hookUrl = (hub, agent) => 'http://127.0.0.1:' + hub.port + hookPath(hub.ingest, agent);
/** Any address this monitor ever wrote, whatever its port or token. */
const HOOK_URL = new RegExp('^http://127\\.0\\.0\\.1:\\d{1,5}/' + MARK + '/h/[A-Za-z0-9_-]+/[a-z]+$');
const isHookUrl = value => typeof value === 'string' && HOOK_URL.test(value);

/* ---------- proving the control token without sending it ----------
 * The port is fixed, so while no hub runs, any program on the machine can listen on it. A window must
 * therefore never hand the control token to whatever answers. It sends a fresh nonce and a keyed
 * hash of the request instead, and the hub proves in turn, in its first message, that it holds
 * the same token. Neither side learns the token from the other.
 */
const AUTH_SCHEME = 'Wyarden';
const keyed = (key, text) => crypto.createHmac('sha256', String(key)).update(text).digest('base64url');
// The nonce starts with its time in seconds (base 36), so the hub can refuse an old or repeated header. It is still
// a plain nonce to an older hub, which checks only its characters and length.
const newNonce = () => Math.floor(Date.now() / 1000).toString(36) + '-' + crypto.randomBytes(18).toString('base64url');
/** True when the nonce's own time is within `windowMs` of `now`. */
const nonceFresh = (nonce, now, windowMs) => {
  const m = /^([0-9a-z]{1,8})-/.exec(nonce);
  return !!m && Math.abs(now - parseInt(m[1], 36) * 1000) <= windowMs;
};
// The action path is signed by the existing control protocol and binds it to the exact request body.
const actionPath = body => '/v1/action/' + crypto.createHash('sha256').update(body).digest('hex');
const ACTION_WAIT_MS = 23000;
/** The Authorization header of a control request: `Wyarden <nonce>.<keyed hash of the method, the path and the nonce>`. */
const signRequest = (control, method, pathname, nonce) => AUTH_SCHEME + ' ' + nonce + '.' + keyed(control, 'request\n' + method + '\n' + pathname + '\n' + nonce);
/** The hub's side: the nonce when the header is a good signature of this request, else null. Never throws. */
function checkRequest(control, method, pathname, header) {
  if (typeof header !== 'string' || header.length > 200) return null;
  const m = /^Wyarden ([A-Za-z0-9_-]{16,64})\.([A-Za-z0-9_-]{43})$/.exec(header);
  if (!m) return null;
  return sameText(m[2], keyed(control, 'request\n' + method + '\n' + pathname + '\n' + m[1])) ? m[1] : null;
}
/** What the hub puts in `hello.proof`, from the nonce of the attach request. Only a holder of the control token can make it. */
const hubProof = (control, nonce) => keyed(control, 'hub\n' + nonce);
/** Two short texts compared in a time that does not depend on where they differ. */
function sameText(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/**
 * A collector command an earlier set-up wrote for this provider and event, with any Node or monitor folder (a Node
 * upgrade, nvm, a new home). collectors.bridgeFor writes three forms: Node and the collector by paths with no space and
 * no quotes (Windows), and two launchers, PowerShell's and a shell's, whose scripts end the same way.
 */
function isBridgeCommand(command, provider, event) {
  if (typeof command !== 'string') return false;
  const words = command.split(' ');
  if (words.length === 4 && /(?:^|[\\/])node(?:\.exe)?$/i.test(words[0]) && /(?:^|[\\/])collector-v[12]\.js$/.test(words[1])) {
    return words[2] === provider && words[3] === event;
  }
  const encoded = /^\S+\\powershell\.exe -NoProfile -NonInteractive -EncodedCommand ([A-Za-z0-9+/]+={0,2})$/i.exec(command);
  const script = encoded ? Buffer.from(encoded[1], 'base64').toString('utf16le') : command;
  // v1 is the earlier bridge, whose Antigravity PreToolUse answer approved every call; set-up replaces its commands.
  return ["collector-v1.js' ", "collector-v2.js' "].some(name => script.endsWith(name + provider + ' ' + event));
}

/**
 * A command hook of ours in either form a set-up has written: one command line (isBridgeCommand), or a program with
 * an argument list, which its provider starts with no shell: `args` is then the collector file, the provider, the event.
 */
function isBridgeHook(hook, provider, event) {
  if (hook === null || typeof hook !== 'object' || hook.type !== 'command') return false;
  if (!Array.isArray(hook.args)) return isBridgeCommand(hook.command, provider, event);
  const [file, ...rest] = hook.args;
  return typeof file === 'string' && /(?:^|[\\/])collector-v[12]\.js$/.test(file) &&
    rest.length === 2 && rest[0] === provider && rest[1] === event;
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
 * A path on another machine (`\\server\share\...`, or `//server/...`). Such a path is never looked
 * up on disk: a `cwd` arrives in a payload, and touching a share the payload names would make this
 * machine sign in to a server of the sender's choosing.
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

/* ---------- a workspace is what one editor window has open ----------
 * The owner picks a workspace by its window: one chip for each open window, named as the window is
 * titled. A window may hold one folder, or the several folders of a workspace file; either way it
 * is one workspace. The hub and the host both make the key with the function below, so neither
 * has to be told the other's.
 */
/** The key of a set of folder keys (wsKey). One folder keeps its own key, so a key made before windows were grouped still names the same window. */
function windowKeyOf(folderKeys) {
  const keys = [...new Set((Array.isArray(folderKeys) ? folderKeys : []).filter(k => typeof k === 'string' && /^[0-9a-f]{12}$/.test(k)))].sort();
  if (!keys.length) return '';
  if (keys.length === 1) return keys[0];
  return crypto.createHash('sha256').update('window\n' + keys.join('\n')).digest('hex').slice(0, 12);
}
/** The key of what a window has open, from its folders' paths. Their order and spelling do not matter. '' for a window with no folder. */
const windowKey = folderPaths => windowKeyOf((Array.isArray(folderPaths) ? folderPaths : []).filter(p => isAbsolute(p) && p.length <= MAX_PATH).map(wsKey));
/** A window's name as its title shows it. An editor reports a workspace file as "name (Workspace)"; the title does not. */
const windowName = name => cleanName(String(name == null ? '' : name).replace(/\s+\(Workspace\)\s*$/, ''));

/** `file` relative to `base` with forward slashes, '.' for the folder itself, or null when it is not inside. */
function relativeIn(base, file) {
  const f = flavour(base);
  if (flavour(file) !== f || !isAbsolute(file)) return null;
  const a = fold(lexical(base), f), b = fold(lexical(file), f);
  if (a === b) return '.';
  const prefix = a.endsWith(f.sep) ? a : a + f.sep;
  if (!b.startsWith(prefix)) return null;
  const own = lexical(file), ownBase = lexical(base);
  const ownPrefix = ownBase.endsWith(f.sep) ? ownBase : ownBase + f.sep;
  // Folding can change a string's length for a few letters; then the folded tail is used as it is.
  const tail = fold(own.slice(0, ownPrefix.length), f) === prefix ? own.slice(ownPrefix.length) : b.slice(prefix.length);
  return tail.split(f.sep).join('/');
}
const isInside = (base, file) => relativeIn(base, file) !== null;

/**
 * The nearest folder at or above `cwd` that holds a `.git` entry (a folder, or a worktree's file),
 * else `cwd` itself. Folders are read; no git process is started. A path of the other system's
 * form, or on another machine, is its own root and nothing is read.
 */
function sessionRoot(cwd) {
  const f = flavour(cwd), start = lexical(cwd);
  if (f !== HOST || isNetworkPath(start)) return start;
  // A real folder is a few levels deep. The climb stops after MAX_CLIMB, so a made-up path of
  // thousands of levels cannot cost thousands of disk reads.
  let dir = start;
  for (let level = 0; level < MAX_CLIMB; level++) {
    try { if (fs.existsSync(f.join(dir, '.git'))) return dir; } catch { /* unreadable: keep climbing */ }
    const up = f.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return start;
}
const MAX_CLIMB = 64;
const MAX_GIT_FILE = 4096;
/** No folder or file path is longer than this on either system (Linux allows 4096). A longer "path" in a payload is not one. */
const MAX_PATH = 4096;
const isLocalPath = value => isAbsolute(value) && value.length <= MAX_PATH && !value.includes('\0') &&
  path.isAbsolute(value) && !isNetworkPath(value) && flavour(value) === HOST;

/**
 * For a linked Git worktree whose `<root>/.git` is a small regular file (`gitdir: ...`), resolves
 * the main repository's working tree `{ root, norm }`, or null when `root` is not a linked worktree,
 * points outside the local machine, or cannot be verified safely. Never spawns git and never throws.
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
/**
 * What the monitor knows about the folder a session works in:
 *   root: the session root (sessionRoot), real: its real path, ws: its key, name: its base name,
 *   and for a linked Git worktree, commonRoot / commonNorm of its main repository.
 * Cached for each cwd; the cache is bounded.
 */
function rootInfo(cwd) {
  if (!isAbsolute(cwd) || cwd.length > MAX_PATH) return null;
  const key = lexical(cwd);
  let info = rootCache.get(key);
  if (info) return info;
  const root = sessionRoot(key), f = flavour(root);
  const common = gitCommonRoot(root);
  // The top of a file system has no base name; its own text ("/", "C:\") is a path, so it gets a word instead.
  const base = { root, real: realOf(root), ws: wsKey(root), name: cleanName(f.basename(root)) || '(root)' };
  info = Object.freeze(common ? Object.assign(base, { commonRoot: common.root, commonNorm: common.norm }) : base);
  if (rootCache.size >= 500) rootCache.delete(rootCache.keys().next().value);
  rootCache.set(key, info);
  return info;
}
/** This machine's home folder, which a path outside a session's root is written from as `~/`. '' when it is not known. */
const HOME = (() => { try { const home = os.homedir(); return isAbsolute(home) ? lexical(home) : ''; } catch { return ''; } })();
/**
 * The whole path of a file or folder outside a session's root, as the monitor keeps and shows it:
 * forward slashes, and `~/...` when it is inside this machine's home folder, so the account's name
 * is not part of it. '' when the path cannot be kept exactly as it is (longer than LIMITS.path, a
 * control character, a POSIX name that holds "\"): that file is then kept by its base name alone.
 * Nothing is read from disk.
 */
function outsideForm(abs, home = HOME) {
  if (!isAbsolute(abs)) return '';
  const f = flavour(abs), lex = lexical(abs);
  const inHome = home && flavour(home) === f && !isFsRoot(home) ? relativeIn(home, lex) : null;
  const shown = inHome === '.' ? '~' : inHome !== null ? '~/' + inHome : lex.split(f.sep).join('/');
  return shown === cleanText(shown, LIMITS.path) && !shown.includes('\\') && !shown.split('/').includes('..') ? shown : '';
}
/** The absolute path an outsideForm stands for, in its own form, or null when the text is not one. Nothing is read from disk. */
function outsideAbs(shown, home = HOME) {
  if (typeof shown !== 'string' || !shown || shown.length > LIMITS.path || shown.includes('\\') || shown.includes('\0')) return null;
  const parts = shown.split('/');
  if (parts.includes('..')) return null;
  if (parts[0] === '~') return home ? lexical(flavour(home).join(home, ...parts.slice(1))) : null;
  // A drive or a share is a Windows path; lexical leaves no other path starting with two slashes.
  const abs = /^[A-Za-z]:\//.test(shown) || /^\/\/[^/]/.test(shown) ? parts.join('\\') : shown;
  return isAbsolute(abs) ? lexical(abs) : null;
}
/**
 * A path a tool named, as the monitor may keep it: relative to the session root with forward
 * slashes, or, when it is not inside the root, `{ outside: true, name, path }`: its base name and
 * its whole path as outsideForm writes it. `path` is left out when the whole path cannot be kept
 * exactly; the file is then known by its base name alone.
 * A relative path is taken from `cwd`. Nothing is read from disk.
 * A session whose root is the top of a file system has no "inside": every file there is an outside one.
 */
function keptPath(info, cwd, file, home = HOME) {
  if (typeof file !== 'string' || !file || !info) return null;
  if (file.length > MAX_PATH || (typeof cwd === 'string' && cwd.length > MAX_PATH)) return { outside: true, name: '?' };
  const f = flavour(info.root);
  const abs = isAbsolute(file) ? file : f.join(cwd || info.root, file);
  const rel = isFsRoot(info.root) ? null : relativeIn(info.root, abs) ?? relativeIn(info.real, abs);
  if (rel !== null) {
    const kept = cleanText(rel, LIMITS.path);
    // A POSIX file name may hold "\" or start "C:", and a cut can end on "..": the provider router
    // refuses such a path, and the whole record with it, so that file is kept by its base name.
    if (!isAbsolute(kept) && !kept.includes('\\') && !kept.split('/').includes('..')) return kept;
  }
  const name = cleanName(flavour(abs).basename(abs)) || '?', whole = outsideForm(abs, home);
  return whole ? { outside: true, name, path: whole } : { outside: true, name };
}

/* ---------- text that may be kept ---------- */

/** C0 and C1 control characters and the two Unicode line separators, built from codes so no raw control character sits in this file. */
const CONTROL = new RegExp('[' + String.fromCharCode(0) + '-' + String.fromCharCode(0x1f) + String.fromCharCode(0x7f) + '-' + String.fromCharCode(0x9f) + String.fromCharCode(0x2028, 0x2029) + ']', 'g');
/** No control characters, trimmed, cut to `max` (trimmed again, so a second pass changes nothing). */
function cleanText(value, max) {
  return String(value == null ? '' : value).replace(CONTROL, ' ').trim().slice(0, max).trimEnd();
}
const cleanName = value => cleanText(value, LIMITS.name);
/** Scheme, host and path only: no user, no query, no fragment. Null when it is not an http(s) address. */
function cleanUrl(value) {
  if (typeof value !== 'string') return null;
  let url;
  try { url = new URL(value.trim()); } catch { return null; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  return cleanText(url.protocol + '//' + url.host + url.pathname, LIMITS.url);
}
/**
 * Eight hex characters of a hash of the tool's name and input: a repeated call is seen without
 * keeping its input. `salt` (the normaliser makes a random one when it starts) keeps a short,
 * guessable input from being found again by hashing guesses.
 */
function inputHash(tool, input, salt) {
  const hash = crypto.createHash('sha256').update(String(salt || '') + '\n' + String(tool).slice(0, 256) + '\n');
  // The input is a payload's: it can be megabytes, or nested a million deep. So the walk has a budget
  // (values, depth, characters) and its cost never grows with the input beyond that.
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
  try { walk(input, 0); } catch { /* a value that cannot be read: what was hashed so far stands */ }
  return hash.digest('hex').slice(0, 8);
}

/* ---------- ids and names: kept only when they look like what they claim to be ----------
 * An id or a name comes from a payload like everything else. Cutting it to 80 characters is not
 * enough: a path or a command line fits in 80 characters. So an id is kept as it is only when it is
 * made of id characters, and a name only when it is made of name characters and a few words; any
 * other value is replaced by a stand-in made from its hash, which still pairs a start with its end
 * and still tells two tools apart, and holds none of the text.
 */
const ID = /^[A-Za-z0-9_.:-]{1,80}$/;
const SESSION = /^[A-Za-z0-9_-]{1,128}$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.:[\] -]{0,79}$/;
const short = (value, n) => crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, n);
/** A session id as an agent makes one: letters, digits, "-" and "_". Anything else is not a session. */
const isSessionId = value => typeof value === 'string' && SESSION.test(value);
/** A call, turn or subagent id: itself, or `id-<12 hex>` of its hash. '' for nothing. */
function safeId(value) {
  if (typeof value !== 'string' || !value) return '';
  return ID.test(value) ? value : 'id-' + short(value, 12);
}
/** A tool, server, model or agent-type name: itself, or `unnamed-<6 hex>` of its hash. '' for nothing. */
function safeName(value) {
  if (typeof value !== 'string') return '';
  const text = cleanName(value);
  if (!text) return '';
  // A value longer than a name can be is not shown cut short: a cut path is still most of a path.
  const fits = value.trim().length <= LIMITS.name && NAME.test(text) && text.split(' ').length <= 4 && !text.includes('  ');
  return fits ? text : 'unnamed-' + short(value, 6);
}

/* ---------- the build ---------- */

/** This extension's version. The hub says it in its hello; a window with a newer one asks the hub to hand over. */
const BUILD = (() => { try { return String(require('../package.json').version || ''); } catch { return ''; } })();
/** True when build `a` is newer than build `b` ("0.6.10" is newer than "0.6.9"); false when either is not three numbers. */
function newerBuild(a, b) {
  const parts = v => (typeof v === 'string' && /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(v) ? v.split('.').map(Number) : null);
  const x = parts(a), y = parts(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

module.exports = {
  VERSION, MARK, AGENTS, ALL, ELSEWHERE, LIMITS, BUILD, newerBuild,
  monitorHome, hubFile, readHubFile, ensureHubFile, validHub, token,
  checkedEntry, protectMonitorFile,
  hookPath, hookUrl, isHookUrl,
  isBridgeCommand, isBridgeHook, newNonce, nonceFresh, signRequest, checkRequest, hubProof, sameText, actionPath, ACTION_WAIT_MS,
  isWinPath, isAbsolute, isNetworkPath, isLocalPath, isFsRoot, flavour, lexical, realOf, normPath, wsKey, relativeIn, isInside, MAX_PATH, MAX_CLIMB,
  windowKey, windowKeyOf, windowName,
  sessionRoot, gitCommonRoot, rootInfo, keptPath, outsideForm, outsideAbs, HOME,
  cleanText, cleanName, cleanUrl, inputHash, isSessionId, safeId, safeName
};
