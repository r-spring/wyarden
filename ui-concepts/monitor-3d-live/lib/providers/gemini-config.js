// @ts-check
/* Wyarden 3D monitor: Gemini CLI's collector, set up and removed.
 *
 * The collector is one command hook per event in Gemini CLI's own settings file, <Gemini home>/settings.json, under
 * its top-level `hooks` key: { "<Event>": [{ "matcher"?, "hooks": [{ "type": "command", "command", "name", "timeout" }] }] },
 * the timeout in milliseconds (Gemini CLI 0.62.0, docs/hooks/reference.md and its settings schema). That is the shape
 * Claude Code's settings file has, so lib/install.js writes it, with the same rules: only the text of the `hooks`
 * member changes, a file that is not plain JSON is refused, and removal is the exact inverse of set-up. An entry is ours
 * only when its command is the collector's for this provider and event (contract.isBridgeHook). `enabled`, `disabled`
 * and `notifications` under `hooks` are Gemini CLI's settings for its hooks, not events (HOOKS_CONFIG_FIELDS in its
 * bundle), and are left as they are.
 *
 * The Gemini home is $GEMINI_CLI_HOME/.gemini, else <home>/.gemini, as Gemini CLI finds it (its `homedir()` and
 * Storage.getGlobalGeminiDir). Antigravity keeps its own hooks in <home>/.gemini/config/hooks.json
 * (lib/providers/antigravity.js): neither file ever names the other's, and <home>/.gemini existing says nothing
 * about Gemini CLI, so the folder is offered only with a sign of Gemini CLI itself (configDirs).
 *
 * With folder trust on (security.folderTrust.enabled, true by default), Gemini CLI runs the hooks of the user's
 * settings only in a folder it trusts: in any other it logs "Project hooks disabled because the folder is not
 * trusted" and runs none (HookRegistry.processHooksFromConfig). Its record of the session is written all the same.
 */
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const contract = require('../contract.js');
const { hooksTable, planSettings, rollUp } = require('../install.js');
const { EVENTS: COMMAND_EVENTS } = require('../hook-bridge.js');

const provider = 'gemini';
const EVENTS = COMMAND_EVENTS.gemini;
const MATCHED = new Set(['BeforeTool', 'AfterTool']);      // a matcher of "*" matches every tool
const NAME = 'wyarden-monitor';                             // how Gemini CLI's /hooks list and its `disabled` list name ours
const TIMEOUT_MS = 5000;
const TABLE = hooksTable({
  events: EVENTS.map(name => ({ name, matcher: MATCHED.has(name) })),
  ours: (hook, event) => contract.isBridgeHook(hook, provider, event),
  settings: ['enabled', 'disabled', 'notifications']
});

/**
 * <Gemini home>: an absolute folder, or null. A relative $GEMINI_CLI_HOME is Gemini's own folder's, not known here.
 * @param {{ home?: string, env?: NodeJS.ProcessEnv }} [options]
 */
function geminiDir({ home, env = process.env } = {}) {
  const override = env && typeof env.GEMINI_CLI_HOME === 'string' && env.GEMINI_CLI_HOME ? env.GEMINI_CLI_HOME : '';
  const base = override || home || os.homedir();
  return typeof base === 'string' && path.isAbsolute(base) && !contract.isNetworkPath(base) ? path.join(base, '.gemini') : null;
}

const SHIMS = process.platform === 'win32' ? ['gemini.cmd', 'gemini.exe', 'gemini.ps1'] : ['gemini'];
/** True when a `gemini` command is on an absolute PATH folder (npm installs gemini.cmd on Windows). */
function onPath(env) {
  for (const entry of String((env && (env.PATH || env.Path)) || '').split(path.delimiter)) {
    const dir = entry.replace(/^"|"$/g, '');
    if (!path.isAbsolute(dir)) continue;
    for (const name of SHIMS) {
      try { if (fs.statSync(path.join(dir, name)).isFile()) return true; } catch { /* the next one */ }
    }
  }
  return false;
}

/**
 * The Gemini home, when Gemini CLI's records folder is in it or its command is on PATH; else none.
 * @param {{ home?: string, env?: NodeJS.ProcessEnv }} [options]
 */
function configDirs({ home, env = process.env } = {}) {
  const dir = geminiDir({ home, env });
  if (!dir) return [];
  let records = false;
  try { records = fs.statSync(path.join(dir, 'tmp')).isDirectory(); } catch { /* no records yet */ }
  return records || onPath(env) ? [dir] : [];
}

/** The entry set-up writes for each event, from the bridge's command; null without one (no Node on PATH). */
function wantedFor(commandFor) {
  if (typeof commandFor !== 'function' || !commandFor(provider, EVENTS[0])) return null;
  const entries = new Map(EVENTS.map(event => {
    const command = commandFor(provider, event);
    if (typeof command !== 'string' || !command.trim() || /[\r\n\0]/.test(command)) throw new TypeError('invalid Gemini CLI hook command');
    return [event, { type: 'command', name: NAME, command, timeout: TIMEOUT_MS }];
  }));
  return event => ({ ...entries.get(event) });
}

/**
 * What set-up (`mode` "add") or removal would write in each folder's settings.json: install.js change records.
 * Nothing is written. Removal without a current command still finds every entry of ours.
 * @param {any} _hub
 * @param {{ dirs?: string[], mode?: string, commandFor?: (agent: string, event: string) => string }} [options]
 */
function planConfig(_hub, { dirs = configDirs(), mode = 'add', commandFor } = {}) {
  if (mode !== 'add' && mode !== 'remove') throw new TypeError('invalid Gemini CLI configuration mode');
  const want = wantedFor(commandFor);
  if (!want && mode === 'add') throw new TypeError('a Wyarden command is needed to set up Gemini CLI hooks');
  return planSettings(TABLE, dirs, want, mode);
}

function status(dirs, hub, options = {}) {
  return rollUp(planConfig(hub, { ...options, dirs, mode: 'remove' }));
}

module.exports = { EVENTS, NAME, TIMEOUT_MS, geminiDir, configDirs, planConfig, status };
