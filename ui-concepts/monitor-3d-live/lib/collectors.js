// @ts-check
'use strict';
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const C = require('./contract.js');
const discover = require('./discover.js');
const install = require('./install.js');
const { createProviderRouter } = require('./provider-router.js');
const codex = require('./providers/codex.js');
const grok = require('./providers/grok.js');
const antigravity = require('./providers/antigravity.js');
const gemini = require('./providers/gemini.js');

const fileIn = (...parts) => dir => path.join(dir, ...parts);
const providers = Object.freeze({
  claude: { label: 'Claude Code', configDirs: discover.claudeConfigDirs, status: install.status, events: install.EVENTS.map(e => e.name), command: true,
    restart: 'Restart an existing Claude Code session if its calls are still derived.' },
  codex: { ...codex, label: 'Codex', fileIn: fileIn('hooks.json'), events: codex.EVENTS, command: true,
    restart: 'Restart Codex, open /hooks, and review and approve the Wyarden commands there.' },
  grok: { ...grok, label: 'Grok Build', fileIn: fileIn('hooks', 'wyarden-monitor.json'), events: require('./providers/grok-config.js').EVENTS, command: true,
    restart: 'Restart Grok Build to load the Wyarden commands.' },
  antigravity: { ...antigravity, label: 'Antigravity', fileIn: fileIn('hooks.json'), events: antigravity.EVENTS, command: true,
    restart: 'Restart Antigravity to load the wyarden-monitor-antigravity hook group.' },
  gemini: { ...gemini, label: 'Gemini CLI', fileIn: fileIn('settings.json'), events: gemini.EVENTS, command: true,
    restart: 'Restart Gemini CLI to load the Wyarden hooks. It runs them only in folders it trusts.' }
});

// `live`: the hub's own adapters. Its Antigravity adapter reads a subagent's record for the conversation that started it
// (recordParent in lib/providers/antigravity.js), and its Codex adapter reads the rollout's active approvals_reviewer
// (approvalsReviewer in lib/providers/codex.js); a replay's reads nothing of the kind.
const adapters = ({ live = false } = {}) => [
  codex.createAdapter(live ? { reviewerOf: codex.approvalsReviewer } : {}),
  grok.createAdapter(),
  antigravity.createAdapter(live ? { linkOf: id => antigravity.recordParent(id) } : {}),
  gemini.createAdapter()
];
let configRouter;
function planConfig(...args) {
  configRouter ??= createProviderRouter(adapters());
  return configRouter.planConfig(...args);
}

function executable(name, env = process.env) {
  let candidates;
  if (process.platform === 'win32') {
    const exts = ['.exe'];
    const raw = typeof (env.PATHEXT || env.Pathext) === 'string' && (env.PATHEXT || env.Pathext)
      ? (env.PATHEXT || env.Pathext)
      : '.EXE;.CMD;.BAT;.COM';
    for (const part of raw.split(';')) {
      const ext = part.trim().toLowerCase();
      if (/^\.[a-z0-9]+$/.test(ext) && !exts.includes(ext)) exts.push(ext);
    }
    for (const ext of ['.cmd', '.bat', '.com']) if (!exts.includes(ext)) exts.push(ext);
    candidates = exts.map(ext => name + ext);
  } else {
    candidates = [name];
  }
  for (const entry of (env.PATH || env.Path || '').split(path.delimiter)) {
    const dir = entry.replace(/^"|"$/g, '');
    if (!path.isAbsolute(dir)) continue;
    for (const binary of candidates) {
      const file = path.join(dir, binary);
      try {
        fs.accessSync(file, fs.constants.X_OK);
        if (fs.statSync(file).isFile()) return file;
      } catch { /* try the next candidate or absolute PATH entry */ }
    }
  }
  return undefined;
}

const shWord = value => "'" + value.replaceAll("'", "'\\''") + "'";
// PowerShell also ends a single-quoted string at a typographic quote (’ ‘ ‚ ‛); each is doubled like '.
const psWord = value => "'" + value.replace(/['‘’‚‛]/g, '$&$&') + "'";

// A path cmd, PowerShell and Git Bash all read as one word with no quotes: a drive, forward slashes (Git Bash drops the
// backslashes of an unquoted path), and no space or other character one of them treats specially.
const PLAIN_PATH = /^[a-z]:\/[a-z0-9_.~/-]+$/i;

/** The short (8.3) form of a Windows path, as cmd gives it, or '' when cmd cannot. */
function shortName(file) {
  if (typeof file !== 'string' || !file || /["%\r\n\0*?<>|]/.test(file)) return '';
  try { if (!fs.existsSync(file)) return ''; } catch { return ''; }
  const cmd = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe');
  // /s: cmd runs the text between the outer quotes as it is. %~sI is the short form of the quoted path.
  const run = spawnSync(cmd, ['/d', '/s', '/c', `"for %I in ("${file}") do @echo %~sI"`], { encoding: 'utf8', windowsHide: true,
    windowsVerbatimArguments: true, timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] });
  return run.status === 0 && typeof run.stdout === 'string' ? run.stdout.trim() : '';
}

/**
 * A Windows path written with no space, for a command line with no quotes: the path itself when it has none, else its
 * short form. null when there is none (short names can be switched off) or the short form names another file.
 */
function plainPath(file) {
  const direct = file.replaceAll('\\', '/');
  if (PLAIN_PATH.test(direct)) return direct;
  const plain = shortName(file).replaceAll('\\', '/');
  if (!PLAIN_PATH.test(plain)) return null;
  try {
    const a = fs.statSync(file, { bigint: true }), b = fs.statSync(plain, { bigint: true });
    return a.dev === b.dev && a.ino === b.ino ? plain : null;
  } catch { return null; }
}

function bridgeFor(home) {
  const file = path.resolve(home, 'collector-v2.js');
  const node = executable('node');
  const windows = process.platform === 'win32';
  const powershell = windows && path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const known = (provider, event) => !!node && !!providers[provider]?.command && providers[provider].events.includes(event);
  /** @type {string[] | null | undefined} Node and the collector with no space in either path; worked out on first use. */
  let plain;
  const commandFor = (provider, event) => {
    if (!known(provider, event)) return null;
    if (!windows) return [shWord(node), shWord(file), provider, event].join(' ');
    // Started straight from Node, an event costs about 57 ms; through the PowerShell launcher below, about 273 ms
    // (measured on Windows, December 2026). The line has no quotes, so cmd, PowerShell and Git Bash all run it.
    if (plain === undefined) {
      const n = plainPath(/** @type {string} */ (node)), f = plainPath(file);
      // Only a line set-up will know again as its own: a short name such as COLLEC~1.JS, or a node.cmd shim, is not.
      plain = n && f && C.isBridgeCommand([n, f, provider, event].join(' '), provider, event) ? [n, f] : null;
    }
    if (plain) return [...plain, provider, event].join(' ');
    if (!/^[a-z]:\\[a-z0-9_\\.-]+$/i.test(powershell) || !fs.existsSync(powershell)) return null;
    // Codex can choose cmd or PowerShell. A fixed PowerShell launcher passes paths with spaces through either shell.
    const script = '& ' + [psWord(node), psWord(file), provider, event].join(' ');
    return powershell + ' -NoProfile -NonInteractive -EncodedCommand ' + Buffer.from(script, 'utf16le').toString('base64');
  };
  // Claude Code on Windows runs a command line through Git Bash, which drops the backslashes of the unquoted launcher
  // path, so that line never starts. Given a program and its arguments, it starts the program itself, with no shell.
  const argvFor = (provider, event) => (windows && provider === 'claude' && known(provider, event) ? [node, file, provider, event] : null);
  return { dir: path.dirname(file), file, node, commandFor, argvFor };
}

/** True when the bridge can write this provider's command in one of its forms. */
function runnable(bridge, provider) {
  const event = providers[provider].events[0];
  return !!(bridge.argvFor?.(provider, event) || bridge.commandFor(provider, event));
}

function dirsFor(provider, options) {
  return providers[provider].configDirs(options).filter(dir => {
    try { return fs.statSync(dir).isDirectory(); } catch { return false; }
  });
}

async function status(provider, hub, bridge) {
  const spec = providers[provider], dirs = dirsFor(provider);
  if (dirs.length && spec.command && !runnable(bridge, provider)) {
    return { state: 'runtime-unavailable', folders: dirs.length, installed: 0 };
  }
  const binary = provider === 'codex' ? executable('codex') : undefined;
  const options = { commandFor: bridge.commandFor, argvFor: bridge.argvFor, executable: binary };
  const rows = provider === 'codex' && !binary
    ? await spec.status(dirs, hub, { ...options, inspectHooks: async () => null })
    : await spec.status(dirs, hub, options);
  function result(state, installed) {
    if (spec.command && ['installed', 'partly', 'awaiting-approval', 'approval-unknown', 'inactive'].includes(state)) {
      const change = install.planBridge(bridge.dir, bridge.file);
      if (change.error || change.changed) return { state: 'bridge-unavailable', folders: dirs.length, installed: 0 };
    }
    return { state, folders: dirs.length, installed };
  }
  // Codex gives one row per folder, with its approval states; the others give install.rollUp's summary already.
  const special = Array.isArray(rows) && ['awaiting-approval', 'approval-unknown', 'inactive'].find(s => rows.some(row => row.state === s));
  const sum = Array.isArray(rows) ? install.rollUp(rows) : rows;
  return result(special || (sum.state === 'missing' && sum.unreadable ? 'unreadable' : sum.state), sum.installed);
}

function plan(provider, dirs, hub, bridge, mode) {
  if (dirs.length && providers[provider].command && mode === 'add' && !runnable(bridge, provider)) {
    return dirs.map(dir => ({ file: provider === 'claude' ? path.join(dir, install.FILE) : providers[provider].fileIn(dir),
      error: 'The collector needs Node.js on the editor’s PATH and Windows PowerShell on Windows.' }));
  }
  if (provider === 'claude') return mode === 'add' ? install.plan(dirs, hub, bridge) : install.planRemoval(dirs);
  return install.planProvider(provider, hub, dirs, { mode, commandFor: bridge.commandFor });
}

/**
 * What Wyarden changes by itself after it is updated, with no review: its own entries where they are already set up
 * but out of date ('stale', or 'partly' when a newer build collects one more event), and the collector command file
 * when it is an earlier copy of ours. A profile with no entry of ours is never touched: adding a collector stays a
 * reviewed step (Set Up Collectors…). The command file comes first, as in a reviewed set-up.
 * @param {Record<string, string[]>} dirsBy each provider's profile folders
 * @returns {Array<{ provider: string, change: any }>}
 */
function planUpdate(dirsBy, hub, bridge) {
  /** @type {Array<{ provider: string, change: any }>} */
  const todo = [];
  for (const [provider, dirs] of Object.entries(dirsBy)) {
    if (!providers[provider] || !dirs.length) continue;
    let changes;
    try { changes = plan(provider, dirs, hub, bridge, 'add'); } catch { continue; }
    for (const change of changes) {
      if (change.changed && !change.error && (change.state === 'stale' || change.state === 'partly')) todo.push({ provider, change });
    }
  }
  const commands = todo.some(({ provider }) => providers[provider].command);
  const file = install.planBridge(bridge.dir, bridge.file);
  if (file.error) return todo.filter(({ provider }) => !providers[provider].command);
  if (file.changed && (file.exists || commands)) todo.unshift({ provider: 'bridge', change: file });
  return todo;
}

// Build the preview from the known collector entries. User values and operational tokens never enter the diff provider.
function preview(provider, change, mode, bridge) {
  if (provider === 'bridge') return { before: '', after: change.after };
  const spec = providers[provider];
  function side(text, after) {
    let config;
    try { config = JSON.parse(text.replace(/^\ufeff/, '')); } catch { config = {}; }
    const events = [];
    for (const event of spec.events) {
      const groups = config.hooks?.[event];
      const owned = provider === 'antigravity' ? Object.hasOwn(config['wyarden-monitor-antigravity'] || {}, event) :
        Array.isArray(groups) && groups.some(group => group.hooks?.some(h => provider === 'codex'
          ? h?.type === 'command' && h.statusMessage === require('./providers/codex-config.js').MARKER
          : (h?.type === 'http' && C.isHookUrl(h.url) && h.url.endsWith('/' + provider)) ||
            C.isBridgeHook(h, provider, event)));
      if (owned) events.push(event);
    }
    const result = { collector: spec.label, entries: events };
    if (after && events.length && spec.command) result.command = [bridge.node, bridge.file, provider, '<event>'];
    // The diff shows only Wyarden's entries, so say when the rest of the file's layout changes too.
    if (after && change.reformatted) result.layout = 'This change also rewrites the rest of the file in one indent style.';
    if (after) result.changes = mode === 'add' ? { added: change.added, updated: change.replaced, duplicatesRemoved: change.collapsed } : { removed: change.removed };
    return JSON.stringify(result, null, 2) + '\n';
  }
  return { before: side(change.before, false), after: side(change.after, true) };
}

/**
 * True when a collector is set up but silent: some of its provider's sessions worked in the last `quietMs`
 * (`unheard`, from the hub, counts those read only from their record), and no collector event of that
 * provider arrived in the `quietMs` before `heardAt`, the time the hub was asked.
 */
function silent(collector, hookAt, unheard, heardAt, quietMs) {
  if (!collector || collector.state !== 'installed' || !(unheard > 0) || !(heardAt > 0)) return false;
  return !(Number.isFinite(hookAt) && heardAt - hookAt < quietMs);
}

/** A duration for a person: "12 s", "4 min", "3 h". */
function ago(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 90 ? s + ' s' : s < 90 * 60 ? Math.round(s / 60) + ' min' : Math.round(s / 3600) + ' h';
}

module.exports = { adapters, providers, planConfig, executable, bridgeFor, dirsFor, status, plan, planUpdate, preview, silent, ago };
