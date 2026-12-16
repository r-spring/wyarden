// @ts-check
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

const LIST_MAX = 30, EVENTS_MAX = 20000;
const HOME_KEY = Object.freeze({ claude: 'dirs', codex: 'codexHome', grok: 'grokHome', antigravity: 'antigravityHome', gemini: 'geminiHome' });

/** @param {{ dirs?: string[], home?: string, env?: NodeJS.ProcessEnv }} [options] */
function liveSessionKeys({ dirs, home, env = process.env } = {}) {
  const keys = new Set();
  try { for (const s of liveClaudeSessions(Array.isArray(dirs) ? dirs : claudeConfigDirs({ home, env }))) keys.add('claude:' + s.session); } catch {}
  try { for (const s of heldSessions(undefined, typeof home === 'string' ? { home } : undefined)) if (s?.agent && s.session) keys.add(s.agent + ':' + s.session); } catch {}
  try {
    const list = /** @type {any} */ (liveGeminiSessions)({ home, env });
    if (Array.isArray(list)) for (const s of list) if (s?.session) keys.add('gemini:' + s.session);
  } catch {}
  return keys;
}

async function listRecent(options = {}) {
  try {
    const o = isObject(options) ? options : {};
    const custom = Object.values(HOME_KEY).some(k => o[k] !== undefined);
    const allowed = Array.isArray(o.agents) ? new Set(o.agents.filter(a => C.AGENTS.includes(a))) : null;
    const want = a => (!allowed || allowed.has(a)) && (!custom || o[HOME_KEY[a]] !== undefined);
    const asList = v => (Array.isArray(v) ? v.filter(isLocalDir) : isLocalDir(v) ? [v] : []);
    const agyDefault = path.join((process.platform === 'win32' ? process.env.USERPROFILE : process.env.HOME) || os.homedir(), '.gemini');
    const homesBy = {
      claude: want('claude') ? (Array.isArray(o.dirs) ? o.dirs : claudeConfigDirs()) : [],
      codex: want('codex') ? (o.codexHome !== undefined ? asList(o.codexHome) : codexConfigDirs()) : [],
      grok: want('grok') ? (o.grokHome !== undefined ? asList(o.grokHome) : grokConfigDirs()) : [],
      antigravity: want('antigravity') ? (o.antigravityHome !== undefined ? asList(o.antigravityHome) : asList(agyDefault)) : [],
      gemini: want('gemini') ? (o.geminiHome !== undefined ? asList(o.geminiHome) : asList(geminiDir())) : []
    };
    const live = o.live instanceof Set ? o.live : liveSessionKeys({ dirs: homesBy.claude.length ? homesBy.claude : undefined });
    const max = Number.isSafeInteger(o.max) && o.max > 0 ? Math.min(o.max, LIST_MAX) : LIST_MAX;
    const buckets = await Promise.all(C.AGENTS.map(async agent => {
      const list = [];
      if (homesBy[agent].length && PROVIDERS[agent]) await PROVIDERS[agent].scan(homesBy[agent], live, list);
      return list;
    }));
    const found = buckets.flat();
    const newest = new Map();
    for (const r of found.sort((a, b) => b.at - a.at)) { const k = r.agent + ':' + r.session; if (!newest.has(k)) newest.set(k, r); }
    const out = [...newest.values()].slice(0, max);
    await describeEntries(out);
    return out;
  } catch { return []; }
}

async function readReplay(file, session, options = {}) {
  const o = isObject(options) ? options : {}, agent = typeof o.agent === 'string' ? o.agent : 'claude';
  const provider = C.AGENTS.includes(agent) ? PROVIDERS[agent] : null;
  if (!provider || !C.isLocalPath(file) || !C.isSessionId(session)) throw new Error('not a session record');
  const st = await fs.promises.lstat(file);
  if (!st.isFile() || !(await C.localReal(file))) throw new Error('not a session record');

  /** @type {{ items: Array<{ at?: number, facts?: Record<string, any>, payload?: any }>, source: string, cut: boolean, skipped: number }} */
  const plan = await provider.read(file, session, st);
  let t = 0;
  const events = [];
  const core = createHubCore({
    normaliser: createNormaliser({ rootInfo: C.rootInfo, adapters: collectors.adapters() }),
    now: () => t, schedule: () => () => {}, log: () => {}, epoch: 'replay00', rootInfo: C.rootInfo
  });
  core.onSend = (_id, msg) => {
    if (msg?.type === 'records' && Array.isArray(msg.records)) for (const r of msg.records) if (typeof r?.ev === 'string') events.push(r);
  };
  core.attach({ id: 'replay', app: 'replay', name: 'replay', pid: 0, folders: [], scope: C.ALL });

  const key = agent + ':' + session, rawFacts = o.facts === false ? {} : await readFacts(file, agent);
  const hasCtx = plan.items.some(i => i.facts?.context !== undefined);
  const hasCtxMax = plan.items.some(i => i.facts?.contextMax !== undefined);
  const facts = hasCtx || hasCtxMax
    ? Object.fromEntries(Object.entries(rawFacts).filter(([k]) => !(hasCtx && k === 'context') && !(hasCtxMax && k === 'contextMax'))) : rawFacts;
  const pending = {};
  let told = false;
  for (const item of plan.items) {
    if (Number.isFinite(item.at)) t = item.at; else if (!t) t = st.mtimeMs;
    if (item.facts) { if (core.session(key)) core.setFacts(key, item.facts, t); else Object.assign(pending, item.facts); continue; }
    core.ingest(item.payload, { source: plan.source, route: agent, t });
    if (!told && core.session(key)) { told = true; core.setFacts(key, { ...facts, ...pending }, t); }
  }
  return { events: events.length > EVENTS_MAX ? events.slice(-EVENTS_MAX) : events, cut: plan.cut || events.length > EVENTS_MAX, skipped: plan.skipped };
}

module.exports = { listRecent, readReplay, liveSessionKeys, LIST_MAX, RECORD_CAP, EVENTS_MAX, MAX_SUBS };
