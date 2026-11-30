/* Wyarden 3D monitor: a session's model and effort, read from the tool's own record of it.
 *
 * Each tool writes them into its record. Seen on this machine on 30 November 2026:
 *   Claude Code 2.1.332: every reply in its transcript, {type: "assistant", effort, message: {model}}.
 *   Codex CLI: every turn's {type: "turn_context", payload: {model, effort}} in its rollout file.
 *   Grok Build 1.0.92: summary.json beside updates.jsonl, {current_model_id, reasoning_effort}.
 *   Antigravity: every model call's {model} in its transcript; the level is part of the model's name.
 *
 * The newest wins: the last WINDOW bytes are read, and when they hold none (one long turn), the first WINDOW.
 * Only the two fields leave this file, and only in the shape of a name; nothing else of a record is kept.
 * The path is the caller's (the hub's session file entry, or lib/thinking-records.js recordOf); it is checked
 * as lib/thinking.js checks one before the disk is touched. readFacts never rejects: {} is "nothing found".
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const C = require('./contract.js');

const WINDOW = 512 * 1024;
const GROK_SUMMARY = 'summary.json';
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:[\]-]{0,63}$/;
const EFFORT = /^[a-z]{1,12}$/;

/** From one parsed record, {model, effort} when it is the kind that says them, else null. */
const PICK = {
  claude: r => (r.type === 'assistant' && r.message && typeof r.message.model === 'string' ? { model: r.message.model, effort: r.effort } : null),
  codex: r => (r.type === 'turn_context' && r.payload ? { model: r.payload.model, effort: r.payload.effort } : null),
  antigravity: r => (typeof r.model === 'string' ? { model: r.model } : null),
  grok: r => ({ model: r.current_model_id, effort: r.reasoning_effort })
};

/** The fields that have a name's shape. Claude Code writes "<synthetic>" for a reply it made itself: not a model. */
function clean(found) {
  const out = {};
  if (found && typeof found.model === 'string' && MODEL.test(found.model)) out.model = found.model;
  if (found && typeof found.effort === 'string' && EFFORT.test(found.effort)) out.effort = found.effort;
  return out;
}

async function readRange(file, from, length) {
  const buf = Buffer.alloc(Math.max(0, length));
  const fh = await fs.promises.open(file, 'r');
  try { const { bytesRead } = await fh.read(buf, 0, buf.length, from); return buf.subarray(0, bytesRead); } finally { await fh.close(); }
}

/** The newest record in these lines that says a model. A line cut by the window does not parse and is passed over. */
function newest(text, pick) {
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line || line[0] !== '{') continue;
    let r;
    try { r = JSON.parse(line); } catch { continue; }
    const found = r && typeof r === 'object' ? clean(pick(r)) : {};
    if (found.model) return found;
  }
  return null;
}

/**
 * async readFacts(file, agent) -> { model?, effort? }
 *   file   the session's record: Claude's transcript, Codex's rollout, Grok's updates.jsonl, Antigravity's transcript
 *   agent  'claude' | 'codex' | 'grok' | 'antigravity'
 */
async function readFacts(file, agent) {
  try {
    const pick = Object.prototype.hasOwnProperty.call(PICK, agent) ? PICK[agent] : null;
    if (!pick || typeof file !== 'string' || file.length > C.MAX_PATH || file.includes('\0') || !path.isAbsolute(file) || C.isNetworkPath(file)) return {};
    if (agent === 'grok') file = path.join(path.dirname(file), GROK_SUMMARY);
    const st = await fs.promises.stat(file);
    if (!st.isFile()) return {};
    if (agent === 'grok') return st.size > WINDOW ? {} : clean(pick(JSON.parse(await fs.promises.readFile(file, 'utf8'))));
    const tail = await readRange(file, Math.max(0, st.size - WINDOW), Math.min(WINDOW, st.size));
    const found = newest(tail.toString('utf8'), pick) || (st.size > WINDOW ? newest((await readRange(file, 0, WINDOW)).toString('utf8'), pick) : null);
    return found || {};
  } catch {
    return {};                                       // missing, mid-write or unreadable: looked at again later
  }
}

module.exports = { readFacts, WINDOW };
