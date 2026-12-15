// @ts-check
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const C = require('./contract.js');

const AGENTS = Object.freeze(['codex', 'grok', 'antigravity', 'gemini']);
const MAX_CODEX_FOLDERS = 5000, MAX_GROK_PARENTS = 5000, MAX_GEMINI_PROJECTS = 5000;
const YEAR = /^\d{4}$/, TWO_DIGITS = /^\d{2}$/;
const ROLLOUT = /^rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-(.+)\.jsonl$/;
const GEMINI_RECORD = /^session-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-([A-Za-z0-9_-]{1,8})\.jsonl$/;
const ANTIGRAVITY_ROOTS = Object.freeze(['antigravity-cli', 'antigravity', 'antigravity-ide']);
const ANTIGRAVITY_FILES = Object.freeze(['transcript_full.jsonl', 'transcript.jsonl']);

const checked = dir => {
  if (!C.isLocalPath(dir)) return null;
  const normal = path.normalize(dir);
  return C.isLocalPath(normal) ? normal : null;
};
const capOf = (v, max) => (Number.isSafeInteger(v) && v >= 0 && v < max ? v : max);

function toolHome(agent, env, home) {
  const local = v => typeof v === 'string' && !C.isNetworkPath(v);
  if (agent === 'codex') return checked((env && env.CODEX_HOME) || (local(home) ? path.join(home, '.codex') : ''));
  if (agent === 'grok') {
    const ov = env && env.GROK_HOME;
    return checked(typeof ov === 'string' && ov.trim() ? (local(ov) ? path.resolve(ov) : '') : local(home) ? path.join(home, '.grok') : '');
  }
  if (agent === 'gemini') {
    const base = env && typeof env.GEMINI_CLI_HOME === 'string' && env.GEMINI_CLI_HOME ? env.GEMINI_CLI_HOME : home;
    return local(base) ? checked(path.join(base, '.gemini')) : null;
  }
  if (agent === 'antigravity') {
    const base = home || (env && (process.platform === 'win32' ? env.USERPROFILE : env.HOME)) || os.homedir();
    return local(base) ? checked(path.join(base, '.gemini')) : null;
  }
  return null;
}

async function fileAt(root, from, parts) {
  let at = from;
  for (let i = 0; i < parts.length; i++) {
    at = path.join(at, parts[i]);
    if (at.length > C.MAX_PATH) return null;
    let st;
    try { st = await fs.promises.lstat(at); } catch { return null; }
    if (!st || !(i === parts.length - 1 ? st.isFile() : st.isDirectory())) return null;
  }
  return (await C.within(root, at)) ? at : null;
}

async function listing(dir, budget) {
  if (budget.left <= 0) return null;
  budget.left--;
  try { const e = await fs.promises.readdir(dir, { withFileTypes: true }); return Array.isArray(e) ? e : []; } catch { return []; }
}

async function subfolders(dir, shape, budget) {
  const entries = await listing(dir, budget);
  if (entries === null) return null;
  return entries.filter(e => e && typeof e.name === 'string' && shape.test(e.name) && e.isDirectory())
    .map(e => e.name).sort().reverse().map(n => path.join(dir, n));
}

async function sortedDirs(dir, cap) {
  let entries;
  try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return null; }
  if (!Array.isArray(entries)) return null;
  return entries.filter(e => e && typeof e.name === 'string' && e.isDirectory()).map(e => e.name).sort().slice(0, cap);
}

async function listChats(chatsDir) {
  try {
    const st = await fs.promises.lstat(chatsDir);
    if (!st || !st.isDirectory()) return null;
    const entries = await fs.promises.readdir(chatsDir, { withFileTypes: true });
    return Array.isArray(entries) ? entries : null;
  } catch { return null; }
}

async function codexRecord(sessions, id, cap) {
  const budget = { left: cap };
  const years = await subfolders(sessions, YEAR, budget);
  if (!years) return null;
  for (const year of years) {
    const months = await subfolders(year, TWO_DIGITS, budget);
    if (!months) return null;
    for (const month of months) {
      const days = await subfolders(month, TWO_DIGITS, budget);
      if (!days) return null;
      for (const day of days) {
        const entries = await listing(day, budget);
        if (!entries) return null;
        for (const e of entries) {
          if (!e || typeof e.name !== 'string' || ROLLOUT.exec(e.name)?.[1] !== id || !e.isFile()) continue;
          const file = await fileAt(sessions, day, [e.name]);
          if (file) return file;
        }
      }
    }
  }
  return null;
}

async function grokRecord(sessions, id, cap) {
  const parents = await sortedDirs(sessions, cap);
  if (!parents) return null;
  for (const parent of parents) {
    const file = await fileAt(sessions, path.join(sessions, parent), [id, 'updates.jsonl']);
    if (file) return file;
  }
  return null;
}

async function antigravityRecord(gemini, id) {
  for (const root of ANTIGRAVITY_ROOTS) {
    const brain = path.join(gemini, root, 'brain');
    for (const name of ANTIGRAVITY_FILES) {
      const file = await fileAt(brain, brain, [id, '.system_generated', 'logs', name]);
      if (file) return file;
    }
  }
  return null;
}

async function geminiRecord(gemini, id, cap) {
  const tmp = path.join(gemini, 'tmp'), projects = await sortedDirs(tmp, cap);
  if (!projects) return null;
  const start = id.slice(0, 8);
  let best = null;
  for (const project of projects) {
    const entries = await listChats(path.join(tmp, project, 'chats'));
    if (!entries) continue;
    for (const e of entries) {
      if (!e || typeof e.name !== 'string' || GEMINI_RECORD.exec(e.name)?.[1] !== start || !e.isFile()) continue;
      if (!best || e.name > best.name) best = { project, name: e.name };
    }
  }
  return best ? fileAt(tmp, tmp, [best.project, 'chats', best.name]) : null;
}

async function geminiSubagentRecord(gemini, parentId, subId, cap) {
  const tmp = path.join(gemini, 'tmp'), projects = await sortedDirs(tmp, cap);
  if (!projects) return null;
  const fileName = subId + '.jsonl';
  for (const project of projects) {
    const file = await fileAt(tmp, tmp, [project, 'chats', parentId, fileName]);
    if (file) return file;
  }
  const prefix = parentId.slice(0, 8);
  for (const project of projects) {
    const dirs = await listChats(path.join(tmp, project, 'chats'));
    if (!dirs) continue;
    const matched = dirs
      .filter(e => e && typeof e.name === 'string' && e.isDirectory() && C.isSessionId(e.name) &&
        (e.name.startsWith(parentId) || (e.name.length >= 8 && parentId.startsWith(e.name)) || (prefix.length === 8 && e.name === prefix)))
      .map(e => e.name).sort();
    for (const folder of matched) {
      const file = await fileAt(tmp, tmp, [project, 'chats', folder, fileName]);
      if (file) return file;
    }
  }
  return null;
}

async function recordOf(agent, sessionId, options) {
  try {
    if (typeof agent !== 'string' || !AGENTS.includes(agent) || !C.isSessionId(sessionId)) return null;
    const o = options && typeof options === 'object' ? options : {};
    const env = o.env && typeof o.env === 'object' ? o.env : process.env;
    const dir = toolHome(agent, env, agent === 'antigravity' || o.home !== undefined ? o.home : os.homedir());
    if (!dir) return null;
    const file = agent === 'codex' ? await codexRecord(path.join(dir, 'sessions'), sessionId, capOf(o.maxCodexFolders, MAX_CODEX_FOLDERS))
      : agent === 'grok' ? await grokRecord(path.join(dir, 'sessions'), sessionId, capOf(o.maxGrokParents, MAX_GROK_PARENTS))
      : agent === 'antigravity' ? await antigravityRecord(dir, sessionId)
      : await geminiRecord(dir, sessionId, capOf(o.maxGeminiProjects, MAX_GEMINI_PROJECTS));
    return typeof file === 'string' && file ? { file, format: agent } : null;
  } catch { return null; }
}

async function subagentRecordOf(agent, parentId, subId, options) {
  try {
    if (typeof agent !== 'string' || !AGENTS.includes(agent) || !C.isSessionId(parentId) || !C.isSessionId(subId) || subId === parentId) return null;
    if (agent !== 'gemini') return await recordOf(agent, subId, options);
    const o = options && typeof options === 'object' ? options : {};
    const dir = toolHome('gemini', o.env && typeof o.env === 'object' ? o.env : process.env, o.home !== undefined ? o.home : os.homedir());
    if (!dir) return null;
    const file = await geminiSubagentRecord(dir, parentId, subId, capOf(o.maxGeminiProjects, MAX_GEMINI_PROJECTS));
    return typeof file === 'string' && file ? { file, format: 'gemini' } : null;
  } catch { return null; }
}

module.exports = { recordOf, subagentRecordOf, AGENTS, MAX_CODEX_FOLDERS, MAX_GROK_PARENTS, MAX_GEMINI_PROJECTS };
