// @ts-check
'use strict';
// Collectors are strictly opt-in OFF by default: nothing here auto-installs or runs hooks automatically.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const C = require('./contract.js');
const discover = require('./discover.js');
const install = require('./install.js');
const { createProviderRouter } = require('./normalise.js');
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

const adapters = ({ live = false } = {}) => [
  codex.createAdapter(live ? { reviewerOf: codex.approvalsReviewer } : {}),
  grok.createAdapter(),
  antigravity.createAdapter(live ? { linkOf: id => antigravity.recordParent(id) } : {}),
  gemini.createAdapter()
];
let configRouter;
function planConfig(...args) { return (configRouter ??= createProviderRouter(adapters())).planConfig(...args); }

function executable(name, env = process.env) {
  let candidates = [name];
  if (process.platform === 'win32') {
    const raw = env.PATHEXT || env.Pathext;
    const exts = ['.exe'];
    for (const part of (typeof raw === 'string' && raw ? raw : '.EXE;.CMD;.BAT;.COM').split(';')) {
      const ext = part.trim().toLowerCase();
      if (/^\.[a-z0-9]+$/.test(ext) && !exts.includes(ext)) exts.push(ext);
    }
    for (const ext of ['.cmd', '.bat', '.com']) if (!exts.includes(ext)) exts.push(ext);
    candidates = exts.map(ext => name + ext);
  }
  for (const entry of (env.PATH || env.Path || '').split(path.delimiter)) {
    const dir = entry.replace(/^"|"$/g, '');
    if (!path.isAbsolute(dir) || C.isNetworkPath(dir)) continue;
    for (const binary of candidates) {
      const file = path.join(dir, binary);
      try { fs.accessSync(file, fs.constants.X_OK); if (fs.statSync(file).isFile()) return file; } catch {}
    }
  }
  return undefined;
}

const shWord = v => "'" + v.replaceAll("'", "'\\''") + "'";
const psWord = v => "'" + v.replace(/['‘’‚‛]/g, '$&$&') + "'";
const PLAIN_PATH = /^[a-z]:\/[a-z0-9_.~/-]+$/i;

function shortName(file) {
  if (typeof file !== 'string' || !file || /["%\r\n\0*?<>|]/.test(file)) return '';
  try { if (!fs.existsSync(file)) return ''; } catch { return ''; }
  const cmd = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe');
  const run = spawnSync(cmd, ['/d', '/s', '/c', `"for %I in ("${file}") do @echo %~sI"`],
    { encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: true, timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] });
  return run.status === 0 && typeof run.stdout === 'string' ? run.stdout.trim() : '';
}

function plainPath(file) {
  const direct = file.replaceAll('\\', '/');
  if (PLAIN_PATH.test(direct)) return direct;
  const base = path.basename(file);
  const shortDir = /^[a-z0-9_.-]+$/i.test(base) ? shortName(path.dirname(file)) : '';
  const plain = (shortDir ? path.join(shortDir, base) : shortName(file)).replaceAll('\\', '/');
  if (!PLAIN_PATH.test(plain)) return null;
  try {
    const a = fs.statSync(file, { bigint: true }), b = fs.statSync(plain, { bigint: true });
    return a.dev === b.dev && a.ino === b.ino ? plain : null;
  } catch { return null; }
}

function bridgeFor(home) {
  const file = path.resolve(home, 'collector-v2.js'), node = executable('node'), windows = process.platform === 'win32';
  const powershell = windows && path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const known = (p, ev) => !!node && !!providers[p]?.command && providers[p].events.includes(ev);
  /** @type {string[] | null | undefined} */
  let plain;
  const commandFor = (p, ev) => {
    if (!known(p, ev)) return null;
    if (!windows) return [shWord(node), shWord(file), p, ev].join(' ');
    if (plain === undefined) {
      const n = plainPath(/** @type {string} */ (node)), f = plainPath(file);
      plain = n && f && C.isBridgeCommand([n, f, p, ev].join(' '), p, ev) ? [n, f] : null;
    }
    if (plain) return [...plain, p, ev].join(' ');
    if (!/^[a-z]:\\[a-z0-9_\\.-]+$/i.test(powershell) || !fs.existsSync(powershell)) return null;
    const script = '& ' + [psWord(node), psWord(file), p, ev].join(' ');
    return powershell + ' -NoProfile -NonInteractive -EncodedCommand ' + Buffer.from(script, 'utf16le').toString('base64');
  };
  const argvFor = (p, ev) => (windows && p === 'claude' && known(p, ev) ? [node, file, p, ev] : null);
  return { dir: path.dirname(file), file, node, commandFor, argvFor };
}

const runnable = (bridge, p) => { const ev = providers[p].events[0]; return !!(bridge.argvFor?.(p, ev) || bridge.commandFor(p, ev)); };
const dirsFor = (p, options) => providers[p].configDirs(options).filter(d => { try { return fs.statSync(d).isDirectory(); } catch { return false; } });

async function status(provider, hub, bridge) {
  const spec = providers[provider], dirs = dirsFor(provider);
  if (dirs.length && spec.command && !runnable(bridge, provider)) return { state: 'runtime-unavailable', folders: dirs.length, installed: 0 };
  const binary = provider === 'codex' ? executable('codex') : undefined;
  const options = { commandFor: bridge.commandFor, argvFor: bridge.argvFor, executable: binary };
  const rows = await spec.status(dirs, hub, provider === 'codex' && !binary ? { ...options, inspectHooks: async () => null } : options);
  const special = Array.isArray(rows) && ['awaiting-approval', 'approval-unknown', 'inactive'].find(s => rows.some(r => r.state === s));
  const sum = Array.isArray(rows) ? install.rollUp(rows) : rows;
  const state = special || (sum.state === 'missing' && sum.unreadable ? 'unreadable' : sum.state);
  if (spec.command && ['installed', 'partly', 'awaiting-approval', 'approval-unknown', 'inactive'].includes(state)) {
    const change = install.planBridge(bridge.dir, bridge.file);
    if (change.error || change.changed) return { state: 'bridge-unavailable', folders: dirs.length, installed: 0 };
  }
  return { state, folders: dirs.length, installed: sum.installed };
}

function plan(provider, dirs, hub, bridge, mode) {
  if (dirs.length && providers[provider].command && mode === 'add' && !runnable(bridge, provider)) {
    return dirs.map(dir => ({ file: provider === 'claude' ? path.join(dir, install.FILE) : providers[provider].fileIn(dir),
      error: 'The collector needs Node.js on the editor’s PATH and Windows PowerShell on Windows.' }));
  }
  if (provider === 'claude') return mode === 'add' ? install.plan(dirs, hub, bridge) : install.planRemoval(dirs);
  return install.planProvider(provider, hub, dirs, { mode, commandFor: bridge.commandFor });
}

/** @param {Record<string, string[]>} dirsBy @returns {Array<{ provider: string, change: any }>} */
function planUpdate(dirsBy, hub, bridge) {
  const todo = [];
  for (const [provider, dirs] of Object.entries(dirsBy)) {
    if (!providers[provider] || !dirs.length) continue;
    let changes;
    try { changes = plan(provider, dirs, hub, bridge, 'add'); } catch { continue; }
    for (const change of changes) if (change.changed && !change.error && (change.state === 'stale' || change.state === 'partly')) todo.push({ provider, change });
  }
  const commands = todo.some(({ provider }) => providers[provider].command);
  const file = install.planBridge(bridge.dir, bridge.file);
  if (file.error) return todo.filter(({ provider }) => !providers[provider].command);
  if (file.changed && (file.exists || commands)) todo.unshift({ provider: 'bridge', change: file });
  return todo;
}

function preview(provider, change, mode, bridge) {
  if (provider === 'bridge') return { before: '', after: change.after };
  const spec = providers[provider];
  const side = (text, after) => {
    let config;
    try { config = JSON.parse(text.replace(/^\ufeff/, '')); } catch { config = {}; }
    const events = spec.events.filter(ev => {
      const groups = config.hooks?.[ev];
      return provider === 'antigravity' ? Object.hasOwn(config['wyarden-monitor-antigravity'] || {}, ev)
        : Array.isArray(groups) && groups.some(g => g?.hooks?.some(h => provider === 'codex'
          ? h?.type === 'command' && h.statusMessage === codex.MARKER
          : (h?.type === 'http' && C.isHookUrl(h.url) && h.url.endsWith('/' + provider)) || C.isBridgeHook(h, provider, ev)));
    });
    const result = { collector: spec.label, entries: events };
    if (after && events.length && spec.command) result.command = [bridge.node, bridge.file, provider, '<event>'];
    if (after && change.reformatted) result.layout = 'This change also rewrites the rest of the file in one indent style.';
    if (after) result.changes = mode === 'add' ? { added: change.added, updated: change.replaced, duplicatesRemoved: change.collapsed } : { removed: change.removed };
    return JSON.stringify(result, null, 2) + '\n';
  };
  return { before: side(change.before, false), after: side(change.after, true) };
}

const silent = (collector, hookAt, unheard, heardAt, quietMs) =>
  !!collector && collector.state === 'installed' && unheard > 0 && heardAt > 0 && !(Number.isFinite(hookAt) && heardAt - hookAt < quietMs);

const ago = ms => { const s = Math.max(0, Math.round(ms / 1000)); return s < 90 ? s + ' s' : s < 5400 ? Math.round(s / 60) + ' min' : Math.round(s / 3600) + ' h'; };

module.exports = { adapters, providers, planConfig, executable, bridgeFor, dirsFor, status, plan, planUpdate, preview, silent, ago };
