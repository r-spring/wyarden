// @ts-check
/* Wyarden 3D monitor: a session that has ended, replayed from its record (Wyarden 3D Monitor: Replay a Recent Session…).
 *
 * The list comes from the records on disk across all five providers, read when the owner asks, so it survives a restart
 * and keeps nothing of its own, newest first, without the sessions that are live now:
 *   Claude Code  <config>/projects/<folder>/<uuid>.jsonl
 *   Codex        <codexHome>/sessions/YYYY/MM/DD/rollout-<ts>-<id>.jsonl
 *   Grok Build   <grokHome>/sessions/<parent>/<id>/updates.jsonl
 *   Antigravity  <home>/.gemini/<antigravity-cli|antigravity|antigravity-ide>/brain/<id>/.system_generated/logs/transcript_full.jsonl (or transcript.jsonl)
 *   Gemini CLI   <geminiHome>/tmp/<project>/chats/session-<ts>-<id8>.jsonl
 * An entry is named by its record's title (or index title), else by its folder; never by a prompt.
 *
 * A replay reads the record (its last RECORD_CAP bytes) and translates it into payloads fed through the hub's own
 * normaliser (lib/normalise.js + provider adapters) and hub core (lib/hub-core.js), so what a replay shows is what the
 * live monitor would have shown, under the exact same privacy boundary. Claude Code replays also merge sibling subagent
 * transcripts (<dir>/<session>/subagents/agent-*.jsonl and workflows/<run>/agent-*.jsonl) chronologically.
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
const { followFile } = require('./transcript.js');
const { heldSessions } = require('./procs.js');
const { configDirs: codexConfigDirs, codexTitles } = require('./providers/codex.js');
const { configDirs: grokConfigDirs } = require('./providers/grok.js');
const { liveGeminiSessions } = require('./providers/gemini.js');
const { geminiDir } = require('./providers/gemini-config.js');

const LIST_MAX = 30;                     // entries offered
const MAX_LOOKS = 5000;                  // records looked at (one lstat each) per provider
const MAX_SUBS = 32;                     // Claude Code subagent transcripts merged into one replay
const MAX_SUB_NAMES = 1000;              // directory entries scanned per subagent folder
const MAX_RUNS = 16;                     // workflow folders scanned per Claude Code session
const MAX_META = 64 * 1024;              // most bytes of a subagent meta.json
const MAX_SUMMARY = 512 * 1024;          // most bytes of a Grok summary.json
const HEAD = 64 * 1024;                  // bytes read from a record's start for its first time / metadata
const TAIL = 256 * 1024;                 // bytes read from its end for its title and folder
const RECORD_CAP = 32 * 1024 * 1024;     // most bytes of a record replayed: its last ones
const EVENTS_MAX = 20000;                // most events in one replay: the last ones
const TITLE_MAX = 80;
const NL = 0x0a;

const SESSION_FILE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i;
const SUB_FILE = /^agent-([A-Za-z0-9_-]{1,128})\.jsonl$/;
const RUN_NAME = /^[A-Za-z0-9_.-]{1,128}$/;
const YEAR = /^\d{4}$/;
const TWO_DIGITS = /^\d{2}$/;
const CODEX_ROLLOUT = /^rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-(.+)\.jsonl$/;
const GEMINI_RECORD = /^session-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-([A-Za-z0-9_-]{1,8})\.jsonl$/;
const ANTIGRAVITY_ROOTS = Object.freeze(['antigravity-cli', 'antigravity', 'antigravity-ide']);
const ANTIGRAVITY_FILES = Object.freeze(['transcript_full.jsonl', 'transcript.jsonl']);
const GROK_RECORD = 'updates.jsonl';
const GROK_SUMMARY = 'summary.json';
const CODEX_SHELL_TOOLS = new Set(['shell', 'exec_command', 'shell_command', 'container.exec', 'Bash']);

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isLocalDir = dir => typeof dir === 'string' && dir.length > 0 && dir.length <= C.MAX_PATH &&
  !dir.includes('\0') && C.isAbsolute(dir) && !C.isNetworkPath(dir) && path.isAbsolute(dir);
const isAbsCwd = v => typeof v === 'string' && v.length > 0 && v.length <= C.MAX_PATH &&
  !v.includes('\0') && C.isAbsolute(v) && !C.isNetworkPath(v) && v === C.cleanText(v, C.MAX_PATH);

function timeOf(value) {
  if (typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 8.64e15) return value;
  if (typeof value !== 'string') return undefined;
  const t = Date.parse(value);
  return Number.isFinite(t) && Math.abs(t) <= 8.64e15 ? t : undefined;
}

function isoOf(ms) {
  return new Date(Number.isFinite(ms) ? ms : 0).toISOString();
}

function folderName(cwd) {
  if (!isAbsCwd(cwd)) return undefined;
  const name = C.cleanName(C.flavour(cwd).basename(cwd));
  return name || undefined;
}

async function readRangeBuf(file, from, length) {
  const len = Math.max(0, length);
  if (!len) return Buffer.alloc(0);
  const buf = Buffer.allocUnsafe(len);
  const fh = await fs.promises.open(file, 'r');
  let got = 0;
  try {
    while (got < len) {
      const { bytesRead } = await fh.read(buf, got, len - got, from + got);
      if (bytesRead === 0) break;
      got += bytesRead;
    }
  } finally {
    await fh.close();
  }
  return got === len ? buf : buf.subarray(0, got);
}

async function readRange(file, from, length) {
  return (await readRangeBuf(file, from, length)).toString('utf8');
}

const parsed = line => {
  try {
    const r = JSON.parse(line);
    return isObject(r) ? r : null;
  } catch {
    return null;
  }
};

/** True when `file`'s real path is inside `root`'s real path (and is not `root` itself). */
async function within(root, file) {
  try {
    const realRoot = await fs.promises.realpath(root);
    const realFile = await fs.promises.realpath(file);
    if (typeof realRoot !== 'string' || typeof realFile !== 'string') return false;
    const rel = C.relativeIn(realRoot, realFile);
    return rel !== null && rel !== '.';
  } catch {
    return false;
  }
}

/** A small regular JSON file as an object; {} when missing, linked, oversized, or invalid. */
async function readSmallJson(file, cap = MAX_META) {
  try {
    if (!isLocalDir(file)) return {};
    const st = await fs.promises.lstat(file);
    if (!st.isFile() || st.size <= 0 || st.size > cap) return {};
    const value = JSON.parse(await fs.promises.readFile(file, 'utf8'));
    return isObject(value) ? value : {};
  } catch {
    return {};
  }
}

/** Read the last `cap` bytes of a JSONL file as parsed objects, dropping a cut first line when windowed. */
async function readTailRows(file, size, cap = RECORD_CAP) {
  const from = Math.max(0, size - cap);
  const readStart = from > 0 ? from - 1 : 0;
  let buf = await readRangeBuf(file, readStart, size - readStart);
  if (from > 0) {
    const nl = buf.indexOf(NL);
    buf = nl < 0 ? Buffer.alloc(0) : buf.subarray(nl + 1);
  }
  const rows = [];
  let skipped = 0;
  for (const raw of buf.toString('utf8').split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (!line.trim()) continue;
    const r = parsed(line);
    if (r) rows.push(r); else skipped++;
  }
  return { rows, cut: from > 0, skipped };
}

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
    for (const s of heldSessions()) if (s && s.agent && s.session) keys.add(s.agent + ':' + s.session);
  } catch { /* ignore */ }
  try {
    const list = /** @type {any} */ (liveGeminiSessions)({ home, env });
    if (Array.isArray(list)) for (const s of list) if (s && s.session) keys.add('gemini:' + s.session);
  } catch { /* ignore */ }
  return keys;
}

const isLive = (live, agent, session) => live.has(agent + ':' + session) || live.has(session);

/* ---------- describing entries for listRecent ---------- */

/** Claude Code: { title?, folder?, started? } from tail and head. Never reads a prompt. */
async function describeClaude(file, size) {
  const out = {};
  try {
    const tail = await readRange(file, Math.max(0, size - TAIL), Math.min(TAIL, size));
    const lines = tail.split('\n');
    for (let i = lines.length - 1; i >= 0 && (!out.title || !out.folder); i--) {
      const line = lines[i];
      if (!line || line[0] !== '{' || !/title|"cwd"/.test(line)) continue;
      const r = parsed(line);
      if (!r) continue;
      const named = r.type === 'custom-title' ? r.customTitle : r.type === 'ai-title' ? r.aiTitle : undefined;
      if (!out.title && typeof named === 'string' && C.cleanText(named, TITLE_MAX)) out.title = C.cleanText(named, TITLE_MAX);
      if (!out.folder && typeof r.cwd === 'string' && C.isAbsolute(r.cwd)) out.folder = folderName(r.cwd);
    }
    const head = await readRange(file, 0, Math.min(HEAD, size));
    for (const line of head.split('\n')) {
      if (!line.includes('"timestamp"')) continue;
      const r = parsed(line), t = r ? timeOf(r.timestamp) : undefined;
      if (t !== undefined) { out.started = t; break; }
    }
  } catch { /* unreadable now: named by its file's time only */ }
  return out;
}

/** Codex: title from session_index.jsonl, folder from session_meta/turn_context cwd, started from first timestamp. */
async function describeCodex(file, size, session, titles) {
  const out = {};
  const indexed = titles && titles.get(session);
  if (typeof indexed === 'string' && C.cleanText(indexed, TITLE_MAX)) out.title = C.cleanText(indexed, TITLE_MAX);
  try {
    const head = await readRange(file, 0, Math.min(HEAD, size));
    for (const line of head.split('\n')) {
      if (!line || line[0] !== '{') continue;
      const r = parsed(line);
      if (!r) continue;
      if (out.started === undefined) {
        const t = timeOf(r.timestamp);
        if (t !== undefined) out.started = t;
      }
      if (!out.folder && (r.type === 'session_meta' || r.type === 'turn_context')) {
        const name = folderName(r.payload?.cwd);
        if (name) out.folder = name;
      }
      if (out.started !== undefined && out.folder) break;
    }
    if (!out.folder && size > HEAD) {
      const tail = await readRange(file, Math.max(0, size - TAIL), Math.min(TAIL, size));
      const lines = tail.split('\n');
      for (let i = lines.length - 1; i >= 0 && !out.folder; i--) {
        const line = lines[i];
        if (!line || line[0] !== '{' || !line.includes('"cwd"')) continue;
        const r = parsed(line);
        const name = folderName(r?.payload?.cwd);
        if (name) out.folder = name;
      }
    }
  } catch { /* unreadable now */ }
  return out;
}

function decodeGrokParent(file) {
  try {
    const parent = path.basename(path.dirname(path.dirname(file)));
    const decoded = decodeURIComponent(parent);
    return isAbsCwd(decoded) ? decoded : null;
  } catch {
    return null;
  }
}

/** Grok Build: title and folder from summary.json (or parent folder), started from first update timestamp. */
async function describeGrok(file, size) {
  const out = {};
  try {
    const summary = await readSmallJson(path.join(path.dirname(file), GROK_SUMMARY), MAX_SUMMARY);
    const title = typeof summary.title === 'string' ? summary.title : typeof summary.name === 'string' ? summary.name : '';
    if (title && C.cleanText(title, TITLE_MAX)) out.title = C.cleanText(title, TITLE_MAX);
    const sumCwd = summary.cwd ?? summary.workspace_root ?? summary.workspaceRoot;
    const sumFolder = folderName(sumCwd);
    if (sumFolder) out.folder = sumFolder;
    const sumStart = timeOf(summary.created_at ?? summary.started_at ?? summary.createdAt);
    if (sumStart !== undefined) out.started = sumStart;
  } catch { /* ignore */ }
  try {
    const head = await readRange(file, 0, Math.min(HEAD, size));
    for (const line of head.split('\n')) {
      if (!line || line[0] !== '{') continue;
      const r = parsed(line);
      if (!r) continue;
      const t = timeOf(r.params?._meta?.agentTimestampMs ?? r.timestamp);
      if (t !== undefined) { out.started = t; break; }
    }
  } catch { /* ignore */ }
  if (!out.folder) {
    const decoded = decodeGrokParent(file);
    if (decoded) out.folder = folderName(decoded);
  }
  return out;
}

/** Antigravity: started from first created_at/timestamp, folder from workspace_paths/cwd/tool args, optional title. */
async function describeAntigravity(file, size) {
  const out = {};
  try {
    const head = await readRange(file, 0, Math.min(HEAD, size));
    for (const line of head.split('\n')) {
      if (!line || line[0] !== '{') continue;
      const r = parsed(line);
      if (!r) continue;
      if (out.started === undefined) {
        const t = timeOf(r.created_at ?? r.timestamp);
        if (t !== undefined) out.started = t;
      }
      if (!out.title && r.type !== 'USER_INPUT' && typeof r.title === 'string' && C.cleanText(r.title, TITLE_MAX)) {
        out.title = C.cleanText(r.title, TITLE_MAX);
      }
      if (!out.folder) {
        const ws = Array.isArray(r.workspace_paths) ? r.workspace_paths[0] : Array.isArray(r.workspacePaths) ? r.workspacePaths[0] : undefined;
        let cwd = isAbsCwd(r.cwd) ? r.cwd : isAbsCwd(ws) ? ws : undefined;
        if (!cwd && r.type === 'PLANNER_RESPONSE' && Array.isArray(r.tool_calls)) {
          for (const tc of r.tool_calls) {
            const a = isObject(tc?.args) ? tc.args : null;
            if (!a) continue;
            const candidate = a.Cwd ?? a.DirectoryPath ?? a.SearchDirectory ?? a.SearchPath;
            if (isAbsCwd(candidate)) { cwd = candidate; break; }
            const fileArg = a.Path ?? a.TargetFile ?? a.AbsolutePath;
            if (isAbsCwd(fileArg)) {
              const dir = C.flavour(fileArg).dirname(fileArg);
              if (isAbsCwd(dir) && !C.isFsRoot(dir)) { cwd = dir; break; }
            }
          }
        }
        const name = folderName(cwd);
        if (name) out.folder = name;
      }
      if (out.started !== undefined && out.folder && out.title) break;
    }
  } catch { /* ignore */ }
  return out;
}

async function readGeminiProjectRoot(projectDir) {
  try {
    const file = path.join(projectDir, '.project_root');
    const st = await fs.promises.lstat(file);
    if (!st.isFile() || st.size <= 0 || st.size > C.MAX_PATH) return null;
    const text = (await fs.promises.readFile(file, 'utf8')).replace(/\r?\n$/, '');
    return isAbsCwd(text) ? text : null;
  } catch {
    return null;
  }
}

async function readGeminiMeta(file) {
  try {
    const text = await readRange(file, 0, 16 * 1024);
    const nl = text.indexOf('\n');
    const line = (nl >= 0 ? text.slice(0, nl) : text).replace(/\r$/, '');
    return parsed(line);
  } catch {
    return null;
  }
}

/* ---------- scanning each provider for listRecent ---------- */

async function scanClaude(dirs, live, found) {
  let looks = 0;
  for (const dir of dirs) {
    if (!isLocalDir(dir)) continue;
    const projects = path.join(dir, 'projects');
    let folders = [];
    try { folders = await fs.promises.readdir(projects, { withFileTypes: true }); } catch { continue; }
    for (const folder of folders) {
      if (!folder.isDirectory()) continue;
      let names = [];
      try { names = await fs.promises.readdir(path.join(projects, folder.name)); } catch { continue; }
      for (const name of names) {
        const m = SESSION_FILE.exec(name);
        if (!m || isLive(live, 'claude', m[1]) || looks >= MAX_LOOKS) continue;
        looks++;
        const file = path.join(projects, folder.name, name);
        const st = await fs.promises.lstat(file).catch(() => null);
        if (st && st.isFile() && st.size > 0) found.push({ agent: 'claude', session: m[1], file, size: st.size, at: st.mtimeMs });
      }
    }
  }
}

async function scanCodex(homes, live, found) {
  let looks = 0;
  for (const home of homes) {
    if (!isLocalDir(home)) continue;
    const sessions = path.join(home, 'sessions');
    const subDirs = async (dir, re) => {
      try {
        const entries = await fs.promises.readdir(dir, { withFileTypes: true });
        return entries.filter(e => e.isDirectory() && re.test(e.name)).map(e => e.name).sort().reverse();
      } catch {
        return [];
      }
    };
    for (const year of await subDirs(sessions, YEAR)) {
      if (looks >= MAX_LOOKS) break;
      const yDir = path.join(sessions, year);
      for (const month of await subDirs(yDir, TWO_DIGITS)) {
        if (looks >= MAX_LOOKS) break;
        const mDir = path.join(yDir, month);
        for (const day of await subDirs(mDir, TWO_DIGITS)) {
          if (looks >= MAX_LOOKS) break;
          const dDir = path.join(mDir, day);
          let entries = [];
          try { entries = await fs.promises.readdir(dDir, { withFileTypes: true }); } catch { continue; }
          for (const e of entries) {
            if (looks >= MAX_LOOKS) break;
            if (!e.isFile()) continue;
            const m = CODEX_ROLLOUT.exec(e.name);
            if (!m || !C.isSessionId(m[1]) || isLive(live, 'codex', m[1])) continue;
            looks++;
            const file = path.join(dDir, e.name);
            const st = await fs.promises.lstat(file).catch(() => null);
            if (st && st.isFile() && st.size > 0 && await within(sessions, file)) {
              found.push({ agent: 'codex', session: m[1], file, size: st.size, at: st.mtimeMs, _home: home });
            }
          }
        }
      }
    }
  }
}

async function scanGrok(homes, live, found) {
  let looks = 0;
  for (const home of homes) {
    if (!isLocalDir(home)) continue;
    const sessions = path.join(home, 'sessions');
    let parents = [];
    try { parents = await fs.promises.readdir(sessions, { withFileTypes: true }); } catch { continue; }
    for (const parent of parents) {
      if (!parent.isDirectory() || looks >= MAX_LOOKS) continue;
      const pDir = path.join(sessions, parent.name);
      let children = [];
      try { children = await fs.promises.readdir(pDir, { withFileTypes: true }); } catch { continue; }
      for (const child of children) {
        if (!child.isDirectory() || !C.isSessionId(child.name) || isLive(live, 'grok', child.name) || looks >= MAX_LOOKS) continue;
        looks++;
        const file = path.join(pDir, child.name, GROK_RECORD);
        const st = await fs.promises.lstat(file).catch(() => null);
        if (st && st.isFile() && st.size > 0 && await within(sessions, file)) {
          found.push({ agent: 'grok', session: child.name, file, size: st.size, at: st.mtimeMs });
        }
      }
    }
  }
}

function antigravityBrainDirs(base) {
  if (!isLocalDir(base)) return [];
  const candidates = [];
  for (const root of ANTIGRAVITY_ROOTS) {
    candidates.push(path.join(base, root, 'brain'));
    candidates.push(path.join(base, '.gemini', root, 'brain'));
  }
  candidates.push(path.join(base, 'brain'));
  const seen = new Set(), out = [];
  for (const dir of candidates) {
    const key = process.platform === 'win32' ? dir.toLowerCase() : dir;
    if (!seen.has(key)) { seen.add(key); out.push(dir); }
  }
  return out;
}

async function scanAntigravity(homes, live, found) {
  let looks = 0;
  for (const home of homes) {
    for (const brain of antigravityBrainDirs(home)) {
      if (looks >= MAX_LOOKS) break;
      let entries = [];
      try { entries = await fs.promises.readdir(brain, { withFileTypes: true }); } catch { continue; }
      for (const e of entries) {
        if (!e.isDirectory() || !C.isSessionId(e.name) || isLive(live, 'antigravity', e.name) || looks >= MAX_LOOKS) continue;
        looks++;
        const convDir = path.join(brain, e.name);
        const sysDir = path.join(convDir, '.system_generated');
        const logsDir = path.join(sysDir, 'logs');
        const sysSt = await fs.promises.lstat(sysDir).catch(() => null);
        if (!sysSt || !sysSt.isDirectory()) continue;
        const logsSt = await fs.promises.lstat(logsDir).catch(() => null);
        if (!logsSt || !logsSt.isDirectory()) continue;
        for (const name of ANTIGRAVITY_FILES) {
          const file = path.join(logsDir, name);
          const st = await fs.promises.lstat(file).catch(() => null);
          if (st && st.isFile() && st.size > 0 && await within(brain, file)) {
            found.push({ agent: 'antigravity', session: e.name, file, size: st.size, at: st.mtimeMs });
            break;
          }
        }
      }
    }
  }
}

async function scanGemini(homes, live, found) {
  let looks = 0;
  for (const home of homes) {
    if (!isLocalDir(home)) continue;
    let tmp = path.join(home, 'tmp');
    let projects = null;
    try { projects = await fs.promises.readdir(tmp, { withFileTypes: true }); } catch { /* try .gemini/tmp */ }
    if (!projects) {
      tmp = path.join(home, '.gemini', 'tmp');
      try { projects = await fs.promises.readdir(tmp, { withFileTypes: true }); } catch { continue; }
    }
    for (const project of projects) {
      if (!project.isDirectory() || looks >= MAX_LOOKS) continue;
      const projDir = path.join(tmp, project.name);
      const chats = path.join(projDir, 'chats');
      const chatsSt = await fs.promises.lstat(chats).catch(() => null);
      if (!chatsSt || !chatsSt.isDirectory()) continue;
      let entries = [];
      try { entries = await fs.promises.readdir(chats, { withFileTypes: true }); } catch { continue; }
      for (const e of entries) {
        if (looks >= MAX_LOOKS || !e.isFile()) continue;
        const m = GEMINI_RECORD.exec(e.name);
        if (!m) continue;
        looks++;
        const file = path.join(chats, e.name);
        const st = await fs.promises.lstat(file).catch(() => null);
        if (!st || !st.isFile() || st.size <= 0 || !(await within(tmp, file))) continue;
        const meta = await readGeminiMeta(file);
        const session = meta && typeof meta.sessionId === 'string' && C.isSessionId(meta.sessionId) &&
          meta.sessionId.startsWith(m[1]) && (meta.kind === undefined || meta.kind === 'main') ? meta.sessionId : null;
        if (!session || isLive(live, 'gemini', session)) continue;
        const entry = { agent: 'gemini', session, file, size: st.size, at: st.mtimeMs, _projDir: projDir };
        const started = timeOf(meta.startTime);
        if (started !== undefined) entry.started = started;
        const title = typeof meta.title === 'string' ? meta.title : typeof meta.summary === 'string' ? meta.summary : '';
        if (title && C.cleanText(title, TITLE_MAX)) entry.title = C.cleanText(title, TITLE_MAX);
        found.push(entry);
      }
    }
  }
}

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
    const hasCustomHome = o.dirs !== undefined || o.codexHome !== undefined || o.grokHome !== undefined ||
      o.antigravityHome !== undefined || o.geminiHome !== undefined;
    const allowed = Array.isArray(o.agents) ? new Set(o.agents.filter(a => C.AGENTS.includes(a))) : null;
    const want = agent => {
      if (allowed && !allowed.has(agent)) return false;
      if (!hasCustomHome) return true;
      if (agent === 'claude') return o.dirs !== undefined;
      if (agent === 'codex') return o.codexHome !== undefined;
      if (agent === 'grok') return o.grokHome !== undefined;
      if (agent === 'antigravity') return o.antigravityHome !== undefined;
      if (agent === 'gemini') return o.geminiHome !== undefined;
      return false;
    };
    const asList = v => Array.isArray(v) ? v.filter(isLocalDir) : isLocalDir(v) ? [v] : [];
    const claudeDirs = want('claude') ? (Array.isArray(o.dirs) ? o.dirs : claudeConfigDirs()) : [];
    const codexHomes = want('codex') ? (o.codexHome !== undefined ? asList(o.codexHome) : codexConfigDirs()) : [];
    const grokHomes = want('grok') ? (o.grokHome !== undefined ? asList(o.grokHome) : grokConfigDirs()) : [];
    const agyDefault = path.join((process.platform === 'win32' ? process.env.USERPROFILE : process.env.HOME) || os.homedir(), '.gemini');
    const agyHomes = want('antigravity') ? (o.antigravityHome !== undefined ? asList(o.antigravityHome) : asList(agyDefault)) : [];
    const geminiDefault = geminiDir();
    const geminiHomes = want('gemini') ? (o.geminiHome !== undefined ? asList(o.geminiHome) : asList(geminiDefault)) : [];

    const live = o.live instanceof Set ? o.live : liveSessionKeys({ dirs: claudeDirs.length ? claudeDirs : undefined });
    const max = Number.isSafeInteger(o.max) && o.max > 0 ? Math.min(o.max, LIST_MAX) : LIST_MAX;
    const found = [];

    if (claudeDirs.length) await scanClaude(claudeDirs, live, found);
    if (codexHomes.length) await scanCodex(codexHomes, live, found);
    if (grokHomes.length) await scanGrok(grokHomes, live, found);
    if (agyHomes.length) await scanAntigravity(agyHomes, live, found);
    if (geminiHomes.length) await scanGemini(geminiHomes, live, found);

    // One session in two config folders: the newer record.
    const newest = new Map();
    for (const r of found.sort((a, b) => b.at - a.at)) {
      const key = r.agent + ':' + r.session;
      if (!newest.has(key)) newest.set(key, r);
    }
    const out = [...newest.values()].slice(0, max);

    // Load Codex session_index titles once for any Codex entries in the top `max`.
    const codexUsedHomes = [...new Set(out.filter(r => r.agent === 'codex' && r._home).map(r => r._home))];
    const titles = codexUsedHomes.length ? codexTitles(codexUsedHomes) : null;

    for (const r of out) {
      if (r.agent === 'claude') Object.assign(r, await describeClaude(r.file, r.size));
      else if (r.agent === 'codex') Object.assign(r, await describeCodex(r.file, r.size, r.session, titles));
      else if (r.agent === 'grok') Object.assign(r, await describeGrok(r.file, r.size));
      else if (r.agent === 'antigravity') Object.assign(r, await describeAntigravity(r.file, r.size));
      else if (r.agent === 'gemini' && r._projDir) {
        const root = await readGeminiProjectRoot(r._projDir);
        const name = folderName(root);
        if (name) r.folder = name;
      }
      delete r._home;
      delete r._projDir;
    }
    return out;
  } catch {
    return [];
  }
}

/* ---------- Claude Code replay (parent + sibling subagents) ---------- */

/** Discover regular subagent transcript files under `<dir>/<session>/subagents` (and `workflows/<run>`). */
async function discoverClaudeSubagents(parentFile) {
  const dir = path.dirname(parentFile);
  const stem = path.basename(parentFile, '.jsonl');
  const sessionDir = path.join(dir, stem);
  const subagentsDir = path.join(sessionDir, 'subagents');
  const sessionSt = await fs.promises.lstat(sessionDir).catch(() => null);
  if (!sessionSt || !sessionSt.isDirectory()) return [];
  const baseSt = await fs.promises.lstat(subagentsDir).catch(() => null);
  if (!baseSt || !baseSt.isDirectory()) return [];
  if (!(await within(dir, subagentsDir))) return [];

  const folders = [subagentsDir];
  const workflowsDir = path.join(subagentsDir, 'workflows');
  const wfSt = await fs.promises.lstat(workflowsDir).catch(() => null);
  if (wfSt && wfSt.isDirectory() && await within(subagentsDir, workflowsDir)) {
    const runs = await fs.promises.readdir(workflowsDir, { withFileTypes: true }).catch(() => []);
    for (const entry of runs.filter(e => e.isDirectory() && RUN_NAME.test(e.name)).slice(-MAX_RUNS)) {
      const runDir = path.join(workflowsDir, entry.name);
      if (await within(subagentsDir, runDir)) folders.push(runDir);
    }
  }

  const found = [], seen = new Set();
  for (const folder of folders) {
    const names = await fs.promises.readdir(folder).catch(() => []);
    for (const name of names.slice(0, MAX_SUB_NAMES).sort()) {
      const m = SUB_FILE.exec(name);
      if (!m || seen.has(m[1]) || !C.isSessionId(m[1])) continue;
      const record = path.join(folder, name);
      const st = await fs.promises.lstat(record).catch(() => null);
      if (!st || !st.isFile() || st.size <= 0 || !(await within(subagentsDir, record))) continue;
      seen.add(m[1]);
      found.push({ id: m[1], file: record, size: st.size, mtimeMs: st.mtimeMs });
      if (found.length >= MAX_SUBS) return found;
    }
  }
  return found;
}

async function readClaudeReplay(file, session, st) {
  const from = Math.max(0, st.size - RECORD_CAP);
  const tail = followFile(file, { session, from, cap: RECORD_CAP });
  let parentPayloads;
  try { parentPayloads = tail.poll() || []; } finally { tail.close(); }
  let skipped = tail.skipped;
  let cut = from > 0;
  let remaining = Math.max(0, RECORD_CAP - Math.min(st.size, RECORD_CAP));

  let parentCwd;
  const parentFirstAt = parentPayloads.find(p => Number.isFinite(p?._wy?.at))?._wy?.at;
  const parentCallAt = new Map();
  for (const p of parentPayloads) {
    if (!parentCwd && typeof p.cwd === 'string' && p.cwd) parentCwd = p.cwd;
    if (p.hook_event_name === 'PreToolUse' && p.tool_use_id && Number.isFinite(p._wy?.at)) {
      parentCallAt.set(p.tool_use_id, p._wy.at);
    }
  }

  const merged = [];
  let seq = 0;
  let lastParentAt = Number.isFinite(parentFirstAt) ? parentFirstAt : st.mtimeMs;
  for (const p of parentPayloads) {
    const at = Number.isFinite(p?._wy?.at) ? p._wy.at : lastParentAt;
    lastParentAt = at;
    const order = p.hook_event_name === 'PreToolUse' ? 0 : 4;
    merged.push({ payload: p, at, order, seq: seq++ });
  }

  const subs = await discoverClaudeSubagents(file);
  for (const sub of subs) {
    if (remaining <= 0) { cut = true; break; }
    const subCap = Math.min(sub.size, remaining);
    const subFrom = Math.max(0, sub.size - subCap);
    if (subFrom > 0) cut = true;
    remaining -= subCap;

    const subTail = followFile(sub.file, { session, cwd: parentCwd, from: subFrom, cap: subCap, agent: sub.id });
    let subPayloads;
    try { subPayloads = subTail.poll() || []; } finally { subTail.close(); }
    skipped += subTail.skipped;
    if (!subPayloads.length) continue;

    const metaFile = sub.file.replace(/\.jsonl$/, '.meta.json');
    const meta = await readSmallJson(metaFile, MAX_META);
    const type = typeof meta.agentType === 'string' ? meta.agentType : '';
    const parentId = typeof meta.toolUseId === 'string' ? meta.toolUseId : '';
    const subCwd = subPayloads.find(p => typeof p.cwd === 'string' && p.cwd)?.cwd || parentCwd;

    const firstSubAt = subPayloads.find(p => Number.isFinite(p?._wy?.at))?._wy?.at;
    let lastSubAt = Number.isFinite(firstSubAt) ? firstSubAt : (parentCallAt.get(parentId) ?? sub.mtimeMs);
    const startAt = lastSubAt;

    const startWy = { src: 'transcript', at: startAt };
    if (parentId) startWy.parent = parentId;
    const startPayload = { hook_event_name: 'SubagentStart', session_id: session, cwd: subCwd, agent_id: sub.id, _wy: startWy };
    if (type) startPayload.agent_type = type;
    merged.push({ payload: startPayload, at: startAt, order: 1, seq: seq++ });

    for (const p of subPayloads) {
      const at = Number.isFinite(p?._wy?.at) ? p._wy.at : lastSubAt;
      lastSubAt = at;
      merged.push({ payload: p, at, order: 2, seq: seq++ });
    }

    const stopPayload = { hook_event_name: 'SubagentStop', session_id: session, cwd: subCwd, agent_id: sub.id, _wy: { src: 'transcript', at: lastSubAt } };
    if (type) stopPayload.agent_type = type;
    merged.push({ payload: stopPayload, at: lastSubAt, order: 3, seq: seq++ });
  }

  merged.sort((a, b) => (a.at - b.at) || (a.order - b.order) || (a.seq - b.seq));
  return { items: merged.map(m => ({ payload: m.payload, at: m.at })), source: 'transcript', cut, skipped };
}

/* ---------- Codex replay (rollout JSONL -> Codex adapter hook payloads) ---------- */

function codexExitCode(output) {
  if (typeof output === 'string') {
    const parsedOut = parsed(output);
    if (parsedOut) {
      const code = parsedOut.metadata?.exit_code ?? parsedOut.exit_code;
      if (Number.isInteger(code)) return code;
    }
    const m = /(?:Process exited with code|Exit code:)\s*(-?\d+)/i.exec(output);
    if (m) return Number(m[1]);
  } else if (isObject(output)) {
    const code = output.metadata?.exit_code ?? output.exit_code;
    if (Number.isInteger(code)) return code;
  }
  return undefined;
}

function codexPatchHeader(changes) {
  if (!isObject(changes)) return '';
  const lines = ['*** Begin Patch'];
  let n = 0;
  for (const [filePath, info] of Object.entries(changes)) {
    if (typeof filePath !== 'string' || !filePath || /[\r\n]/.test(filePath)) continue;
    const kind = info?.type === 'add' ? 'Add File' : info?.type === 'delete' ? 'Delete File' : 'Update File';
    lines.push('*** ' + kind + ': ' + filePath);
    if (typeof info?.move_path === 'string' && info.move_path && !/[\r\n]/.test(info.move_path)) {
      lines.push('*** Move to: ' + info.move_path);
    }
    if (++n >= 32) break;
  }
  if (lines.length === 1) return '';
  lines.push('*** End Patch');
  return lines.join('\n');
}

async function readCodexReplay(file, session, st) {
  const { rows, cut, skipped } = await readTailRows(file, st.size, RECORD_CAP);
  // Find initial cwd (check head too if truncated) and initial model.
  let cwd = null, model = 'codex';
  if (cut) {
    const head = await readRange(file, 0, Math.min(HEAD, st.size));
    for (const line of head.split('\n')) {
      const r = parsed(line);
      if (isAbsCwd(r?.payload?.cwd)) { cwd = r.payload.cwd; break; }
    }
  }
  for (const r of rows) {
    if (!cwd) {
      const c = r.payload?.cwd ?? r.payload?.item?.cwd ?? r.payload?.action?.working_directory;
      if (isAbsCwd(c)) cwd = c;
    }
    if (model === 'codex' && r.type === 'turn_context' && typeof r.payload?.model === 'string' && r.payload.model) {
      model = r.payload.model;
    }
    if (cwd && model !== 'codex') break;
  }
  if (!cwd) cwd = path.parse(file).root;

  const items = [];
  const openCalls = new Map();       // call_id -> { tool, input, cwd }
  const seenCalls = new Set();       // call_ids already started
  const closedCalls = new Set();     // call_ids already ended
  let sessionStarted = false;
  let turnNum = 0;
  let turnId = 'turn-1';
  let seq = 0;
  let lastAt = st.mtimeMs;
  for (const r of rows) { const t = timeOf(r.timestamp); if (t !== undefined) { lastAt = t; break; } }

  const push = (event, at, extra = {}) => {
    /** @type {Record<string, any>} */
    const base = {
      hook_event_name: event,
      session_id: session,
      transcript_path: null,
      cwd: extra.cwd || cwd,
      ...(event === 'SessionEnd' ? { reason: 'other' } : { model, permission_mode: 'default' })
    };
    if (event !== 'SessionStart' && event !== 'SessionEnd') base.turn_id = turnId;
    items.push({ payload: Object.assign(base, extra), at });
  };
  const ensureSession = at => {
    if (sessionStarted) return;
    sessionStarted = true;
    push('SessionStart', at, { source: 'startup' });
  };
  const startCall = (callId, tool, input, at, callCwd) => {
    if (!callId || seenCalls.has(callId)) return;
    ensureSession(at);
    seenCalls.add(callId);
    openCalls.set(callId, { tool, input, cwd: callCwd || cwd });
    push('PreToolUse', at, { tool_name: tool, tool_use_id: callId, tool_input: input, cwd: callCwd || cwd });
  };
  const endCall = (callId, at, response, fallbackTool, fallbackInput, fallbackCwd) => {
    if (!callId || closedCalls.has(callId)) return;
    if (!seenCalls.has(callId) && fallbackTool) startCall(callId, fallbackTool, fallbackInput || {}, at, fallbackCwd);
    const open = openCalls.get(callId);
    if (!open) return;
    openCalls.delete(callId);
    closedCalls.add(callId);
    push('PostToolUse', at, { tool_name: open.tool, tool_use_id: callId, tool_input: open.input, tool_response: response || {}, cwd: open.cwd });
  };

  for (const row of rows) {
    const at = timeOf(row.timestamp) ?? lastAt;
    lastAt = at;
    const p = isObject(row.payload) ? row.payload : null;
    if (!p) continue;

    if (row.type === 'session_meta') {
      if (isAbsCwd(p.cwd)) cwd = p.cwd;
      ensureSession(at);
      continue;
    }
    if (row.type === 'turn_context') {
      if (isAbsCwd(p.cwd)) cwd = p.cwd;
      if (typeof p.model === 'string' && p.model) model = p.model;
      ensureSession(at);
      const facts = {};
      if (typeof p.model === 'string' && p.model) facts.model = p.model;
      if (typeof p.effort === 'string' && p.effort) facts.effort = p.effort;
      if (Object.keys(facts).length) items.push({ facts, at });
      continue;
    }
    if (row.type === 'event_msg') {
      if (p.thread_id && p.thread_id !== session) continue;
      if (p.type === 'task_started') {
        ensureSession(at);
        turnId = typeof p.turn_id === 'string' && p.turn_id ? p.turn_id : 'turn-' + (++turnNum);
        push('UserPromptSubmit', at);
      } else if (p.type === 'task_complete') {
        ensureSession(at);
        push('Stop', at);
      } else if (p.type === 'turn_aborted') {
        ensureSession(at);
        push('Interrupt', at);
      } else if (p.type === 'token_count') {
        const info = p.info;
        const total = info?.last_token_usage?.total_tokens;
        const max = info?.model_context_window;
        const facts = {};
        if (Number.isSafeInteger(total) && total > 0 && total < 1e9) facts.context = total;
        if (Number.isSafeInteger(max) && max > 0 && max < 1e9) facts.contextMax = max;
        if (Object.keys(facts).length) items.push({ facts, at });
      } else if (p.type === 'item_started' || p.type === 'item_completed') {
        const item = isObject(p.item) ? p.item : null;
        if (!item) continue;
        const callId = typeof item.id === 'string' && item.id ? item.id : 'item-' + (++seq);
        const completed = p.type === 'item_completed';
        if (item.type === 'CommandExecution') {
          const callCwd = isAbsCwd(item.cwd) ? item.cwd : cwd;
          const input = { command: item.command };
          if (!completed) startCall(callId, 'Bash', input, at, callCwd);
          else {
            const exitCode = Number.isInteger(item.exit_code) ? item.exit_code : item.status === 'failed' ? 1 : undefined;
            endCall(callId, at, exitCode !== undefined ? { exit_code: exitCode } : {}, 'Bash', input, callCwd);
          }
        } else if (item.type === 'FileChange') {
          const header = codexPatchHeader(item.changes);
          const input = header ? { command: header } : {};
          if (!completed) startCall(callId, 'apply_patch', input, at, cwd);
          else endCall(callId, at, {}, 'apply_patch', input, cwd);
        } else if (item.type === 'McpToolCall') {
          const toolName = typeof item.server === 'string' && item.server && typeof item.tool === 'string' && item.tool
            ? 'mcp__' + item.server + '__' + item.tool : (typeof item.tool === 'string' && item.tool ? item.tool : 'mcp');
          const input = isObject(item.arguments) ? item.arguments : {};
          if (!completed) startCall(callId, toolName, input, at, cwd);
          else {
            const failed = Boolean(item.error) || item.status === 'failed';
            endCall(callId, at, failed ? { isError: true } : {}, toolName, input, cwd);
          }
        } else if (item.type === 'WebSearch' || (item.type === 'Extension' && typeof item.kind === 'string' && /^web\./.test(item.kind))) {
          if (!completed) startCall(callId, 'WebSearch', {}, at, cwd);
          else endCall(callId, at, {}, 'WebSearch', {}, cwd);
        } else if (item.type === 'ImageView') {
          if (!completed) startCall(callId, 'ImageView', {}, at, cwd);
          else endCall(callId, at, {}, 'ImageView', {}, cwd);
        }
      }
      continue;
    }
    if (row.type === 'response_item') {
      if (p.type === 'function_call') {
        const callId = typeof p.call_id === 'string' && p.call_id ? p.call_id : 'fc-' + (++seq);
        const rawName = typeof p.name === 'string' ? p.name : '';
        if (!rawName || rawName === 'exec') continue;
        let args = {};
        if (typeof p.arguments === 'string') args = parsed(p.arguments) || {};
        else if (isObject(p.arguments)) args = p.arguments;
        if (CODEX_SHELL_TOOLS.has(rawName)) {
          startCall(callId, 'Bash', { command: args.cmd ?? args.command }, at, isAbsCwd(args.workdir) ? args.workdir : cwd);
        } else {
          startCall(callId, rawName, args, at, cwd);
        }
      } else if (p.type === 'custom_tool_call') {
        const callId = typeof p.call_id === 'string' && p.call_id ? p.call_id : 'ctc-' + (++seq);
        const rawName = typeof p.name === 'string' && p.name ? p.name : 'custom_tool';
        const input = rawName === 'apply_patch'
          ? { command: typeof p.input === 'string' ? p.input : '' }
          : (isObject(p.input) ? p.input : {});
        startCall(callId, rawName, input, at, cwd);
      } else if (p.type === 'local_shell_call') {
        const callId = (typeof p.call_id === 'string' && p.call_id) || (typeof p.id === 'string' && p.id) || 'lsc-' + (++seq);
        const callCwd = isAbsCwd(p.action?.working_directory) ? p.action.working_directory : cwd;
        const input = { command: p.action?.command };
        startCall(callId, 'Bash', input, at, callCwd);
        if (p.status === 'completed') endCall(callId, at, {}, 'Bash', input, callCwd);
      } else if (p.type === 'web_search_call') {
        const callId = (typeof p.call_id === 'string' && p.call_id) || (typeof p.id === 'string' && p.id) || 'wsc-' + (++seq);
        startCall(callId, 'WebSearch', {}, at, cwd);
        if (p.status === 'completed' || p.status === undefined) endCall(callId, at, {}, 'WebSearch', {}, cwd);
      } else if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output' || p.type === 'local_shell_call_output') {
        const callId = typeof p.call_id === 'string' ? p.call_id : '';
        const open = openCalls.get(callId);
        if (!open) continue;
        const response = {};
        if (open.tool === 'Bash') {
          const code = codexExitCode(p.output);
          if (code !== undefined) response.exit_code = code;
        } else if (/^mcp__/.test(open.tool)) {
          const outObj = typeof p.output === 'string' ? parsed(p.output) : isObject(p.output) ? p.output : null;
          if (outObj && (outObj.isError === true || outObj.error)) response.isError = true;
        }
        endCall(callId, at, response);
      }
    }
  }
  return { items, source: 'hook', cut, skipped };
}

/* ---------- Grok Build replay (updates.jsonl + summary.json -> Grok adapter hook payloads) ---------- */

async function readGrokReplay(file, session, st) {
  const { rows, cut, skipped } = await readTailRows(file, st.size, RECORD_CAP);
  const summary = await readSmallJson(path.join(path.dirname(file), GROK_SUMMARY), MAX_SUMMARY);
  let cwd = [summary.cwd, summary.workspace_root, summary.workspaceRoot, decodeGrokParent(file)].find(isAbsCwd) || null;
  if (!cwd) {
    for (const r of rows) {
      const u = r.params?.update;
      const candidate = r.params?.cwd ?? r.cwd ?? u?.rawInput?.target_directory;
      if (isAbsCwd(candidate)) { cwd = candidate; break; }
      const fileArg = u?.rawInput?.target_file ?? u?.rawInput?.file_path;
      if (isAbsCwd(fileArg)) {
        const dir = C.flavour(fileArg).dirname(fileArg);
        if (isAbsCwd(dir) && !C.isFsRoot(dir)) { cwd = dir; break; }
      }
    }
  }
  if (!cwd) cwd = path.parse(file).root;

  const items = [];
  const calls = new Map();           // toolCallId -> { name, input, at, started, ended }
  let sessionStarted = false;
  let openPromptId = null;
  let lastAt = st.mtimeMs;
  for (const r of rows) {
    const t = timeOf(r.params?._meta?.agentTimestampMs ?? r.timestamp);
    if (t !== undefined) { lastAt = t; break; }
  }

  const push = (event, at, extra = {}) => {
    /** @type {Record<string, any>} */
    const payload = Object.assign({
      hookEventName: event,
      sessionId: session,
      cwd,
      timestamp: isoOf(at)
    }, extra);
    if (openPromptId && !payload.promptId) payload.promptId = openPromptId;
    items.push({ payload, at });
  };
  const ensureSession = at => {
    if (sessionStarted) return;
    sessionStarted = true;
    push('SessionStart', at, { source: 'new' });
  };

  for (const row of rows) {
    if (row.method !== 'session/update') continue;
    if (row.params?.sessionId && row.params.sessionId !== session) continue;
    const u = isObject(row.params?.update) ? row.params.update : null;
    if (!u) continue;
    const meta = isObject(row.params?._meta) ? row.params._meta : {};
    const at = timeOf(meta.agentTimestampMs ?? row.timestamp) ?? lastAt;
    lastAt = at;

    if (Number.isSafeInteger(meta.totalTokens) && meta.totalTokens > 0 && meta.totalTokens < 1e9) {
      items.push({ facts: { context: meta.totalTokens }, at });
    }

    const promptId = typeof meta.promptId === 'string' && meta.promptId ? meta.promptId : null;
    if (u.sessionUpdate === 'user_message_chunk') {
      ensureSession(at);
      const nextId = promptId || 'prompt-' + at;
      if (openPromptId !== nextId) {
        if (openPromptId) push('Stop', at, { reason: 'end_turn', promptId: openPromptId });
        openPromptId = nextId;
        push('UserPromptSubmit', at, { promptId: openPromptId });
      }
      continue;
    }
    if (u.sessionUpdate === 'agent_message_chunk') {
      ensureSession(at);
      if (promptId && openPromptId !== promptId) {
        if (openPromptId) push('Stop', at, { reason: 'end_turn', promptId: openPromptId });
        openPromptId = promptId;
        push('UserPromptSubmit', at, { promptId: openPromptId });
      }
      continue;
    }
    if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') {
      const callId = typeof u.toolCallId === 'string' ? u.toolCallId : '';
      if (!callId) continue;
      ensureSession(at);
      if (promptId && !openPromptId) {
        openPromptId = promptId;
        push('UserPromptSubmit', at, { promptId: openPromptId });
      }
      const named = u._meta?.['x.ai/tool']?.name;
      const inner = u.rawInput?.tool_name;
      const resolvedName = named === 'use_tool' && typeof inner === 'string' ? inner
        : typeof named === 'string' && named ? named
        : typeof u.toolName === 'string' && u.toolName ? u.toolName
        : u.kind === 'execute' ? 'run_terminal_command' : undefined;
      const rawInput = isObject(u.rawInput) ? u.rawInput : undefined;
      const state = calls.get(callId) || { name: undefined, input: {}, at, started: false, ended: false };
      if (resolvedName && !state.name) state.name = resolvedName;
      if (rawInput && (!state.started || !Object.keys(state.input).length)) state.input = rawInput;
      calls.set(callId, state);

      if (!state.started && state.name) {
        state.started = true;
        state.at = at;
        push('PreToolUse', at, { toolName: state.name, toolUseId: callId, toolInput: state.input });
      }

      const status = typeof u.status === 'string' ? u.status.toLowerCase() : '';
      const terminal = ['completed', 'failed', 'error', 'cancelled', 'canceled', 'denied'].includes(status) ||
        (u.sessionUpdate === 'tool_call_update' && u.rawOutput !== undefined);
      if (terminal && !state.ended && state.name) {
        state.ended = true;
        const outObj = isObject(u.rawOutput) ? u.rawOutput : null;
        const exitCode = outObj?.exit_code;
        const fileNotFound = outObj && Object.hasOwn(outObj, 'FileNotFound');
        const denied = status === 'denied';
        const failed = ['failed', 'error', 'cancelled', 'canceled'].includes(status) ||
          (Number.isInteger(exitCode) && exitCode !== 0) || Boolean(outObj?.error);
        const event = denied ? 'PermissionDenied' : failed ? 'PostToolUseFailure' : 'PostToolUse';
        const extra = {
          toolName: state.name,
          toolUseId: callId,
          ...(at >= state.at ? { durationMs: Math.round(at - state.at) } : {}),
          ...(fileNotFound ? { toolResult: { FileNotFound: true } } : {})
        };
        push(event, at, extra);
      }
    }
  }
  if (openPromptId) push('Stop', lastAt, { reason: 'end_turn', promptId: openPromptId });
  return { items, source: 'hook', cut, skipped };
}

/* ---------- Antigravity replay (transcript_full.jsonl -> Antigravity adapter hook payloads) ---------- */

async function readAntigravityReplay(file, session, st) {
  const { rows, cut, skipped } = await readTailRows(file, st.size, RECORD_CAP);
  let cwd = null, initialModel;
  for (const r of rows) {
    if (!initialModel && r.type === 'PLANNER_RESPONSE' && typeof r.model === 'string' && r.model) initialModel = r.model;
    if (!cwd) {
      const ws = Array.isArray(r.workspace_paths) ? r.workspace_paths[0] : Array.isArray(r.workspacePaths) ? r.workspacePaths[0] : undefined;
      const direct = isAbsCwd(r.cwd) ? r.cwd : isAbsCwd(ws) ? ws : undefined;
      if (direct) cwd = direct;
      else if (r.type === 'PLANNER_RESPONSE' && Array.isArray(r.tool_calls)) {
        for (const tc of r.tool_calls) {
          const a = isObject(tc?.args) ? tc.args : null;
          if (!a) continue;
          const dirArg = a.Cwd ?? a.DirectoryPath ?? a.SearchDirectory ?? a.SearchPath;
          if (isAbsCwd(dirArg)) { cwd = dirArg; break; }
          const fileArg = a.Path ?? a.TargetFile ?? a.AbsolutePath;
          if (isAbsCwd(fileArg)) {
            const dir = C.flavour(fileArg).dirname(fileArg);
            if (isAbsCwd(dir) && !C.isFsRoot(dir)) { cwd = dir; break; }
          }
        }
      }
    }
    if (cwd && initialModel) break;
  }
  const workspacePaths = cwd ? [cwd] : [];

  const items = [];
  const openCalls = new Map();       // stepIdx -> { name, args }
  let sessionStarted = false;
  let turnOpen = false;
  let execNum = 0;
  let stepCounter = 0;
  let lastAt = st.mtimeMs;
  for (const r of rows) { const t = timeOf(r.created_at ?? r.timestamp); if (t !== undefined) { lastAt = t; break; } }

  const push = (event, at, extra = {}) => {
    items.push({
      payload: Object.assign({
        hookEventName: event,
        conversationId: session,
        workspacePaths,
        ...(cwd ? { cwd } : {})
      }, extra),
      at
    });
  };
  const ensureSession = (at, modelName) => {
    if (sessionStarted) return;
    sessionStarted = true;
    const m = modelName || initialModel;
    push('SessionStart', at, m ? { modelName: m } : {});
  };
  const openTurn = (at, stepIdx) => {
    if (turnOpen) return;
    turnOpen = true;
    push('PreInvocation', at, { invocationNum: 0, initialNumSteps: Number.isSafeInteger(stepIdx) && stepIdx >= 0 ? stepIdx : stepCounter });
  };
  const closeTurn = at => {
    if (!turnOpen) return;
    turnOpen = false;
    push('Stop', at, { executionNum: execNum++, fullyIdle: true, terminationReason: 'completed' });
  };

  for (const row of rows) {
    const at = timeOf(row.created_at ?? row.timestamp) ?? lastAt;
    lastAt = at;

    if (row.type === 'USER_INPUT') {
      ensureSession(at);
      closeTurn(at);
      openTurn(at, row.step_index);
      continue;
    }
    if (row.type === 'PLANNER_RESPONSE') {
      const modelName = typeof row.model === 'string' && row.model ? row.model : undefined;
      ensureSession(at, modelName);
      const facts = {};
      if (modelName) facts.model = modelName;
      if (Number.isSafeInteger(row.input_tokens)) {
        const total = row.input_tokens +
          (Number.isSafeInteger(row.cache_read_tokens) && row.cache_read_tokens > 0 ? row.cache_read_tokens : 0) +
          (Number.isSafeInteger(row.output_tokens) && row.output_tokens > 0 ? row.output_tokens : 0);
        if (total > 0 && total < 1e9) facts.context = total;
      }
      if (Object.keys(facts).length) items.push({ facts, at });

      openTurn(at, row.step_index);
      if (Array.isArray(row.tool_calls)) {
        row.tool_calls.forEach((tc, index) => {
          if (!isObject(tc) || typeof tc.name !== 'string' || !tc.name) return;
          const stepIdx = Number.isSafeInteger(row.step_index) && row.step_index >= 0 ? row.step_index + 1 + index : ++stepCounter;
          const args = isObject(tc.args) ? tc.args : {};
          openCalls.set(stepIdx, { name: tc.name, args });
          push('PreToolUse', at, { stepIdx, toolCall: { name: tc.name, args } });
        });
      }
      continue;
    }
    if (Number.isSafeInteger(row.step_index) && openCalls.has(row.step_index)) {
      const open = openCalls.get(row.step_index);
      openCalls.delete(row.step_index);
      const failed = Boolean(row.error) || row.status === 'ERROR' || row.status === 'FAILED';
      push('PostToolUse', at, { stepIdx: row.step_index, toolCall: { name: open.name, args: open.args }, ...(failed ? { error: 'failed' } : {}) });
    }
  }
  closeTurn(lastAt);
  return { items, source: 'hook', cut, skipped };
}

/* ---------- Gemini CLI replay (session-*.jsonl -> Gemini adapter hook payloads) ---------- */

async function readGeminiReplay(file, session, st) {
  const { rows, cut, skipped } = await readTailRows(file, st.size, RECORD_CAP);
  const projectDir = path.dirname(path.dirname(file));
  let cwd = await readGeminiProjectRoot(projectDir);
  if (!cwd) {
    outer: for (const row of rows) {
      const msgs = Array.isArray(row.$set?.messages) ? row.$set.messages : [row];
      for (const m of msgs) {
        for (const tc of m?.type === 'gemini' && Array.isArray(m.toolCalls) ? m.toolCalls : []) {
          const a = isObject(tc?.args) ? tc.args : null;
          if (!a) continue;
          if (isAbsCwd(a.dir_path)) { cwd = a.dir_path; break outer; }
          if (isAbsCwd(a.file_path)) {
            const dir = C.flavour(a.file_path).dirname(a.file_path);
            if (isAbsCwd(dir) && !C.isFsRoot(dir)) { cwd = dir; break outer; }
          }
        }
      }
    }
  }
  if (!cwd) cwd = path.parse(file).root;

  const items = [];
  const seenUsers = new Set();
  const toolStates = new Map();      // tcId -> { started, finished }
  let sessionStarted = false;
  let turnOpen = false;
  let lastAt = st.mtimeMs;
  for (const r of rows) {
    const t = timeOf(r.startTime ?? r.timestamp);
    if (t !== undefined) { lastAt = t; break; }
  }

  const push = (event, at, extra = {}) => {
    items.push({
      payload: Object.assign({
        hook_event_name: event,
        session_id: session,
        cwd,
        timestamp: isoOf(at)
      }, extra),
      at
    });
  };
  const ensureSession = at => {
    if (sessionStarted) return;
    sessionStarted = true;
    push('SessionStart', at, { source: 'startup' });
  };
  const mcpOf = tc => {
    const srv = typeof tc.serverName === 'string' && tc.serverName ? tc.serverName
      : typeof tc.mcpServer === 'string' && tc.mcpServer ? tc.mcpServer : '';
    if (srv) return { server_name: srv, tool_name: typeof tc.toolName === 'string' && tc.toolName ? tc.toolName : tc.name };
    const m = typeof tc.name === 'string' && /^mcp__(.+?)__(.+)$/.exec(tc.name);
    return m ? { server_name: m[1], tool_name: m[2] } : undefined;
  };

  for (const row of rows) {
    if (typeof row.sessionId === 'string' && !row.type && !row.$set) {
      const at = timeOf(row.startTime) ?? lastAt;
      lastAt = at;
      ensureSession(at);
      continue;
    }
    const msgs = Array.isArray(row.$set?.messages) ? row.$set.messages : [row];
    for (const m of msgs) {
      if (!isObject(m) || (m.type !== 'user' && m.type !== 'gemini')) continue;
      const at = timeOf(m.timestamp) ?? lastAt;
      lastAt = at;
      ensureSession(at);

      if (m.type === 'user') {
        const key = typeof m.id === 'string' && m.id ? m.id : 'u:' + at;
        if (!seenUsers.has(key)) {
          seenUsers.add(key);
          if (turnOpen) { push('AfterAgent', at); turnOpen = false; }
          push('BeforeAgent', at);
          turnOpen = true;
        }
        continue;
      }

      const facts = {};
      if (typeof m.model === 'string' && m.model) facts.model = m.model;
      if (isObject(m.tokens)) {
        const total = Number.isSafeInteger(m.tokens.total) ? m.tokens.total
          : Number.isSafeInteger(m.tokens.totalTokens) ? m.tokens.totalTokens
          : (Number.isSafeInteger(m.tokens.input) ? m.tokens.input : 0) +
            (Number.isSafeInteger(m.tokens.output) ? m.tokens.output : 0) +
            (Number.isSafeInteger(m.tokens.cached) ? m.tokens.cached : 0);
        if (Number.isSafeInteger(total) && total > 0 && total < 1e9) facts.context = total;
      }
      if (Object.keys(facts).length) items.push({ facts, at });

      const tcs = Array.isArray(m.toolCalls) ? m.toolCalls : [];
      tcs.forEach((tc, idx) => {
        if (!isObject(tc) || typeof tc.name !== 'string' || !tc.name) return;
        const tcId = typeof tc.id === 'string' && tc.id ? tc.id : (typeof m.id === 'string' ? m.id : 'm') + ':' + idx;
        const state = toolStates.get(tcId) || { started: false, finished: false };
        const tcAt = timeOf(tc.timestamp) ?? at;
        lastAt = Math.max(lastAt, tcAt);
        const input = isObject(tc.args) ? tc.args : {};
        const mcp = mcpOf(tc);
        if (!state.started) {
          state.started = true;
          toolStates.set(tcId, state);
          push('BeforeTool', tcAt, { tool_name: tc.name, tool_input: input, ...(mcp ? { mcp_context: mcp } : {}) });
        }
        const status = typeof tc.status === 'string' ? tc.status.toLowerCase() : '';
        const done = status === 'success' || status === 'error' || status === 'cancelled' || status === 'canceled';
        if (done && !state.finished) {
          state.finished = true;
          toolStates.set(tcId, state);
          const failed = status !== 'success';
          push('AfterTool', tcAt, {
            tool_name: tc.name,
            tool_input: input,
            tool_response: failed ? { error: 'tool_error' } : {},
            ...(mcp ? { mcp_context: mcp } : {})
          });
        }
      });
    }
  }
  if (turnOpen) push('AfterAgent', lastAt);
  return { items, source: 'hook', cut, skipped };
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
  if (!C.AGENTS.includes(agent)) throw new Error('not a session record');
  if (typeof file !== 'string' || !path.isAbsolute(file) || C.isNetworkPath(file) || !C.isLocalPath(file) || !C.isSessionId(session)) {
    throw new Error('not a session record');
  }
  const st = await fs.promises.lstat(file);
  if (!st.isFile()) throw new Error('not a session record');
  const real = await fs.promises.realpath(file);
  if (!C.isLocalPath(real)) throw new Error('not a session record');

  /** @type {{ items: Array<{ at?: number, facts?: Record<string, any>, payload?: any }>, source: string, cut: boolean, skipped: number }} */
  let plan;
  if (agent === 'claude') plan = await readClaudeReplay(file, session, st);
  else if (agent === 'codex') plan = await readCodexReplay(file, session, st);
  else if (agent === 'grok') plan = await readGrokReplay(file, session, st);
  else if (agent === 'antigravity') plan = await readAntigravityReplay(file, session, st);
  else if (agent === 'gemini') plan = await readGeminiReplay(file, session, st);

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
  const facts = o.facts === false ? {} : await readFacts(file, agent);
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
