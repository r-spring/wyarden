// @ts-check
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const C = require('../contract.js');
const { hooksTable, planSettings, rollUp } = require('../install.js');
const { EVENTS: COMMAND_EVENTS } = require('../hook-bridge.js');

const provider = 'gemini', EVENTS = COMMAND_EVENTS.gemini, NAME = 'wyarden-monitor', TIMEOUT_MS = 5000;
const MATCHED = new Set(['BeforeTool', 'AfterTool']);
const TABLE = hooksTable({
  events: EVENTS.map(name => ({ name, matcher: MATCHED.has(name) })),
  ours: (hook, event) => C.isBridgeHook(hook, provider, event),
  settings: ['enabled', 'disabled', 'notifications']
});

/** @param {{ home?: string, env?: NodeJS.ProcessEnv }} [options] */
function geminiDir({ home, env = process.env } = {}) {
  const base = (env && typeof env.GEMINI_CLI_HOME === 'string' && env.GEMINI_CLI_HOME) || home || os.homedir();
  return typeof base === 'string' && path.isAbsolute(base) && !C.isNetworkPath(base) ? path.join(base, '.gemini') : null;
}

const SHIMS = process.platform === 'win32' ? ['gemini.cmd', 'gemini.exe', 'gemini.ps1'] : ['gemini'];
function onPath(env) {
  for (const entry of String(env?.PATH || env?.Path || '').split(path.delimiter)) {
    const dir = entry.replace(/^"|"$/g, '');
    if (!path.isAbsolute(dir) || C.isNetworkPath(dir)) continue;
    for (const name of SHIMS) try { if (fs.statSync(path.join(dir, name)).isFile()) return true; } catch {}
  }
  return false;
}

/** @param {{ home?: string, env?: NodeJS.ProcessEnv }} [options] */
function configDirs({ home, env = process.env } = {}) {
  const dir = geminiDir({ home, env });
  if (!dir) return [];
  let records = false;
  try { records = fs.statSync(path.join(dir, 'tmp')).isDirectory(); } catch {}
  return records || onPath(env) ? [dir] : [];
}

function wantedFor(commandFor) {
  if (typeof commandFor !== 'function' || !commandFor(provider, EVENTS[0])) return null;
  const entries = new Map(EVENTS.map(ev => {
    const cmd = commandFor(provider, ev);
    if (typeof cmd !== 'string' || !cmd.trim() || /[\r\n\0]/.test(cmd)) throw new TypeError('invalid Gemini CLI hook command');
    return [ev, { type: 'command', name: NAME, command: cmd, timeout: TIMEOUT_MS }];
  }));
  return ev => ({ ...entries.get(ev) });
}

/** @param {any} _hub @param {{ dirs?: string[], mode?: string, commandFor?: (agent: string, event: string) => string }} [options] */
function planConfig(_hub, { dirs = configDirs(), mode = 'add', commandFor } = {}) {
  if (mode !== 'add' && mode !== 'remove') throw new TypeError('invalid Gemini CLI configuration mode');
  const want = wantedFor(commandFor);
  if (!want && mode === 'add') throw new TypeError('a Wyarden command is needed to set up Gemini CLI hooks');
  return planSettings(TABLE, dirs, want, mode);
}

const status = (dirs, hub, options = {}) => rollUp(planConfig(hub, { ...options, dirs, mode: 'remove' }));

module.exports = { EVENTS, NAME, TIMEOUT_MS, geminiDir, configDirs, planConfig, status };
