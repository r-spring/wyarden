// @ts-check
/* Wyarden 3D monitor: a session that has ended, replayed from its record (Wyarden 3D Monitor: Replay a Recent Session…).
 *
 * The list comes from the records on disk across all five providers, read when the owner asks, so it survives a restart
 * and keeps nothing of its own, newest first, without the sessions that are live now. Per-provider record discovery
 * and translation live in lib/replay-providers.js.
 *
 * A replay reads the record (its last RECORD_CAP bytes) and translates it into payloads fed through the hub's own
 * normaliser (lib/normalise.js + provider adapters) and hub core (lib/hub-core.js), so what a replay shows is what the
 * live monitor would have shown, under the exact same privacy boundary.
 */
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const C = require('./contract.js');
const collectors = require('./collectors.js');
const { claudeConfigDirs, liveClaudeSessions } = require('./discover.js');
const { createHubCore } = require('./hub-core.js');
const { createNormaliser } = require('./normalise.js');
const { readFacts } = require('./session-facts.js');
const { heldSessions } = require('./procs.js');
const { configDirs: codexConfigDirs } = require('./providers/codex.js');
const { configDirs: grokConfigDirs } = require('./providers/grok.js');
const { liveGeminiSessions } = require('./providers/gemini.js');
const { geminiDir } = require('./providers/gemini-config.js');
const { PROVIDERS, describeEntries, RECORD_CAP, MAX_SUBS, isObject, isLocalDir } = require('./replay-providers.js');

const LIST_MAX = 30;                     // entries offered
const EVENTS_MAX = 20000;                // most events in one replay: the last ones

const HOME_OPTION_KEY = Object.freeze({
  claude: 'dirs',
  codex: 'codexHome',
  grok: 'grokHome',
  antigravity: 'antigravityHome',
  gemini: 'geminiHome'
});

/* ---------- live session keys across all providers ---------- */

/**
 * Live session keys (`agent:session`) across all providers, for excluding active sessions from replay. Never throws.
 * @param {{ dirs?: string[], home?: string, env?: NodeJS.ProcessEnv }} [options]
 */
function liveSessionKeys({ dirs, home, env = process.env } = {}) {
  const keys = new Set();
  try {
    const claudeDirs = Array.isArray(dirs) ? dirs : claudeConfigDirs({ home, env });
    for (const s of liveClaudeSessions(claudeDirs)) keys.add('claude:' + s.session);
  } catch { /* ignore */ }
  try {
    for (const s of heldSessions(undefined, typeof home === 'string' ? { home } : undefined)) if (s && s.agent && s.session) keys.add(s.agent + ':' + s.session);
  } catch { /* ignore */ }
  try {
    const list = /** @type {any} */ (liveGeminiSessions)({ home, env });
    if (Array.isArray(list)) for (const s of list) if (s && s.session) keys.add('gemini:' + s.session);
  } catch { /* ignore */ }
  return keys;
}

/* ---------- listRecent ---------- */

/**
 * async listRecent(options?) -> [{ agent, session, file, size, at, title?, folder?, started? }], newest first
 *   options.dirs             Claude Code config folders (default: claudeConfigDirs())
 *   options.codexHome        Codex home folder (default: $CODEX_HOME or <home>/.codex)
 *   options.grokHome         Grok Build home folder (default: $GROK_HOME or <home>/.grok)
 *   options.antigravityHome  Antigravity home/.gemini folder (default: <home>/.gemini)
 *   options.geminiHome       Gemini CLI .gemini folder (default: $GEMINI_CLI_HOME/.gemini or <home>/.gemini)
 *   options.agents           optional array of providers to include
 *   options.live             Set of session ids or `agent:session` keys to leave out (default: live sessions across providers)
 *   options.max              most entries (LIST_MAX)
 *
 * When any provider home option is explicitly supplied, only the providers with a supplied home are scanned (so tests
 * passing `{ dirs }` never leak real sessions from other providers on the host). Never rejects: [] is "none found".
 */
async function listRecent(options = {}) {
  try {
    const o = isObject(options) ? options : {};
    const hasCustomHome = Object.values(HOME_OPTION_KEY).some(k => o[k] !== undefined);
    const allowed = Array.isArray(o.agents) ? new Set(o.agents.filter(a => C.AGENTS.includes(a))) : null;
    const want = agent => (!allowed || allowed.has(agent)) && (!hasCustomHome || o[HOME_OPTION_KEY[agent]] !== undefined);
    const asList = v => (Array.isArray(v) ? v.filter(isLocalDir) : isLocalDir(v) ? [v] : []);
    const agyDefault = path.join((process.platform === 'win32' ? process.env.USERPROFILE : process.env.HOME) || os.homedir(), '.gemini');

    const homesByAgent = {
      claude: want('claude') ? (Array.isArray(o.dirs) ? o.dirs : claudeConfigDirs()) : [],
      codex: want('codex') ? (o.codexHome !== undefined ? asList(o.codexHome) : codexConfigDirs()) : [],
      grok: want('grok') ? (o.grokHome !== undefined ? asList(o.grokHome) : grokConfigDirs()) : [],
      antigravity: want('antigravity') ? (o.antigravityHome !== undefined ? asList(o.antigravityHome) : asList(agyDefault)) : [],
      gemini: want('gemini') ? (o.geminiHome !== undefined ? asList(o.geminiHome) : asList(geminiDir())) : []
    };

    const claudeDirs = homesByAgent.claude;
    const live = o.live instanceof Set ? o.live : liveSessionKeys({ dirs: claudeDirs.length ? claudeDirs : undefined });
    const max = Number.isSafeInteger(o.max) && o.max > 0 ? Math.min(o.max, LIST_MAX) : LIST_MAX;
    const found = [];

    for (const agent of C.AGENTS) {
      const homes = homesByAgent[agent];
      if (homes && homes.length && PROVIDERS[agent]) await PROVIDERS[agent].scan(homes, live, found);
    }

    // One session in two config folders: the newer record.
    const newest = new Map();
    for (const r of found.sort((a, b) => b.at - a.at)) {
      const key = r.agent + ':' + r.session;
      if (!newest.has(key)) newest.set(key, r);
    }
    const out = [...newest.values()].slice(0, max);
    await describeEntries(out);
    return out;
  } catch {
    return [];
  }
}

/* ---------- readReplay ---------- */

/**
 * async readReplay(file, session, options?) -> { events, cut, skipped }
 *   options.agent  'claude' | 'codex' | 'grok' | 'antigravity' | 'gemini' (default: 'claude')
 *   options.facts  false to skip readFacts
 *   events         the session's events in record order, as the hub sends them (media/model.js), each with the record's time
 *   cut            true when the record's start, a subagent, or the oldest events were left out (RECORD_CAP, EVENTS_MAX)
 * Throws when the record cannot be read or fails local-path / regular-file safety checks.
 */
async function readReplay(file, session, options = {}) {
  const o = isObject(options) ? options : {};
  const agent = typeof o.agent === 'string' ? o.agent : 'claude';
  const provider = C.AGENTS.includes(agent) ? PROVIDERS[agent] : null;
  if (!provider) throw new Error('not a session record');
  if (typeof file !== 'string' || !path.isAbsolute(file) || C.isNetworkPath(file) || !C.isLocalPath(file) || !C.isSessionId(session)) {
    throw new Error('not a session record');
  }
  const st = await fs.promises.lstat(file);
  if (!st.isFile()) throw new Error('not a session record');
  const real = await fs.promises.realpath(file);
  if (!C.isLocalPath(real)) throw new Error('not a session record');

  /** @type {{ items: Array<{ at?: number, facts?: Record<string, any>, payload?: any }>, source: string, cut: boolean, skipped: number }} */
  const plan = await provider.read(file, session, st);

  let t = 0;
  const events = [];
  const normaliser = createNormaliser({ rootInfo: C.rootInfo, adapters: collectors.adapters() });
  const core = createHubCore({ normaliser, now: () => t, schedule: () => () => {}, log: () => {}, epoch: 'replay00', rootInfo: C.rootInfo });
  core.onSend = (id, message) => {
    if (message && message.type === 'records' && Array.isArray(message.records)) {
      for (const r of message.records) if (r && typeof r.ev === 'string') events.push(r);
    }
  };
  core.attach({ id: 'replay', app: 'replay', name: 'replay', pid: 0, folders: [], scope: C.ALL });

  const key = agent + ':' + session;
  const rawFacts = o.facts === false ? {} : await readFacts(file, agent);
  const hasPerTurnContext = plan.items.some(i => i.facts && i.facts.context !== undefined);
  const facts = hasPerTurnContext ? Object.fromEntries(Object.entries(rawFacts).filter(([k]) => k !== 'context' && k !== 'contextMax')) : rawFacts;
  const pendingFacts = {};
  let told = false;

  for (const item of plan.items) {
    if (Number.isFinite(item.at)) t = item.at; else if (!t) t = st.mtimeMs;
    if (item.facts) {
      if (core.session(key)) core.setFacts(key, item.facts, t);
      else Object.assign(pendingFacts, item.facts);
      continue;
    }
    core.ingest(item.payload, { source: plan.source, route: agent, t });
    if (!told && core.session(key)) {
      told = true;
      core.setFacts(key, Object.assign({}, facts, pendingFacts), t);
    }
  }

  const cut = plan.cut || events.length > EVENTS_MAX;
  return { events: events.length > EVENTS_MAX ? events.slice(-EVENTS_MAX) : events, cut, skipped: plan.skipped };
}

module.exports = { listRecent, readReplay, liveSessionKeys, LIST_MAX, RECORD_CAP, EVENTS_MAX, MAX_SUBS };
