// @ts-check
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const C = require('../contract.js');
const { EVENTS: { grok: EVENTS } } = require('../hook-bridge.js');
const { renameRetrying, rollUp } = require('../install.js');

const FILE = 'wyarden-monitor.json', ownFile = dir => path.join(dir, 'hooks', FILE), planned = new WeakSet();
const isGrokUrl = url => C.isHookUrl(url) && url.endsWith('/grok');
const legacy = url => () => ({ type: 'http', url, timeout: 1 });
const command = text => ({ type: 'command', command: text, timeout: 2 });
const document = (handler, events = EVENTS) => JSON.stringify({ hooks: Object.fromEntries(events.map(ev => [ev, [{ hooks: [handler(ev)] }]])) }, null, 2) + '\n';

function configDirs({ home = os.homedir(), env = process.env } = {}) {
  const override = env?.GROK_HOME;
  const dir = typeof override === 'string' && override.trim() ? path.resolve(override) : path.join(home, '.grok');
  if (!path.isAbsolute(dir) || C.isNetworkPath(dir)) return [];
  try { return fs.statSync(dir).isDirectory() ? [dir] : []; } catch { return []; }
}

function read(file) {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > 16384) return { error: 'the hook path is not a small regular file' };
    return { before: fs.readFileSync(file, 'utf8'), exists: true };
  } catch (e) { return e.code === 'ENOENT' ? { before: '', exists: false } : { error: 'the hook file could not be read' }; }
}

function owned(text) {
  let hooks;
  try { hooks = JSON.parse(text)?.hooks; } catch { return false; }
  const events = C.isObject(hooks) ? Object.keys(hooks) : [];
  if (!events.length || events.length > 64 || !events.every(ev => /^[A-Za-z]+$/.test(ev))) return false;
  const url = hooks[events[0]]?.[0]?.hooks?.[0]?.url;
  if (isGrokUrl(url)) return text === document(legacy(url), events);
  const cmds = new Map(events.map(ev => [ev, hooks[ev]?.[0]?.hooks?.[0]?.command]));
  return [...cmds].every(([ev, val]) => C.isBridgeCommand(val, 'grok', ev)) && text === document(ev => command(cmds.get(ev)), events);
}

/** @param {any} hub @param {{ dirs?: string[], mode?: string, commandFor?: (agent: string, event: string) => string }} [options] */
function planConfig(hub, { dirs = configDirs(), mode = 'add', commandFor } = {}) {
  if (mode !== 'add' && mode !== 'remove') throw new TypeError('Invalid Grok hook install mode');
  const url = hub && C.hookUrl(hub, 'grok');
  if (mode === 'add' && !isGrokUrl(url)) throw new TypeError('Grok hooks need a valid loopback hub');
  let desired = null;
  if (typeof commandFor === 'function') {
    const cmds = EVENTS.map(ev => /** @type {[string, string]} */ ([ev, commandFor('grok', ev)]));
    if (cmds.every(([, c]) => typeof c === 'string' && c.trim().length > 0 && !/[\r\n\0]/.test(c))) {
      const map = new Map(cmds);
      desired = document(ev => command(map.get(ev)));
    } else if (mode === 'add') throw new TypeError('The stable Grok hook command is unavailable.');
  } else if (isGrokUrl(url)) desired = document(legacy(url));

  return Array.from(new Set(dirs), dir => {
    const file = ownFile(dir), current = read(file), { before = '', exists = false } = current;
    const change = { dir, file, exists, before, after: before, changed: false, state: 'missing',
      error: null, reformatted: false, added: 0, replaced: 0, collapsed: 0, removed: 0 };
    if (current.error || (exists && !owned(before))) {
      change.state = 'unreadable';
      change.error = current.error || 'The Grok hook file differs from the file created by Wyarden.';
    } else {
      if (exists) change.state = desired === null || before === desired ? 'installed' : 'stale';
      if (mode === 'remove' && exists) { change.after = ''; change.removed = EVENTS.length; }
      else if (mode === 'add' && before !== desired) { change.after = desired; change[exists ? 'replaced' : 'added'] = EVENTS.length; }
      change.changed = change.before !== change.after;
    }
    planned.add(change);
    return Object.freeze(change);
  });
}

const status = (dirs, hub, options = {}) => rollUp(planConfig(hub, { ...options, dirs, mode: 'remove' }));

function apply(changes) {
  return Array.from(changes, change => {
    const file = change?.file, result = (written, reason) => ({ file, written, reason });
    if (!planned.has(change)) return result(false, 'not a change made by the Grok planner');
    if (change.error || !change.changed) return result(false, change.error || 'no change');
    const folder = path.dirname(file);
    let temp;
    try {
      if (change.after) {
        try { fs.mkdirSync(folder, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
        if (!fs.lstatSync(folder).isDirectory()) return result(false, 'the Grok hooks folder is not a regular directory');
        temp = path.join(folder, '.' + FILE + '.' + randomUUID() + '.tmp');
        fs.writeFileSync(temp, change.after, { flag: 'wx', mode: 0o600, flush: true });
      }
      const cur = read(file);
      if (cur.error || cur.exists !== change.exists || cur.before !== change.before) return result(false, 'changed since it was shown');
      if (!change.after) fs.unlinkSync(file);
      else if (change.exists) {
        if (!renameRetrying(fs, temp, file, () => { const n = read(file); return !n.error && n.exists && n.before === change.before; })) {
          return result(false, 'changed since it was shown');
        }
      } else fs.linkSync(temp, file);
      return result(true, null);
    } catch (e) {
      return result(false, e.code === 'EEXIST' ? 'changed since it was shown' : 'the Grok hook file could not be changed (' + (e.code || 'error') + ')');
    } finally { if (temp) try { fs.unlinkSync(temp); } catch {} }
  });
}

module.exports = { EVENTS, configDirs, planConfig, status, apply };
