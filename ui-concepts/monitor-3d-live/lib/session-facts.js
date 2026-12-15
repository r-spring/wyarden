// @ts-check
/* Wyarden 3D monitor: a session's model, effort and context size, read from the tool's own record of it.
 *
 * Each tool writes them into its record. Seen on this machine on 30 November 2026:
 *   Claude Code 2.1.332: every reply in its transcript, {type: "assistant", effort, message: {model}}.
 *   Codex CLI: every turn's {type: "turn_context", payload: {model, effort}} in its rollout file.
 *   Grok Build 1.0.92: summary.json beside updates.jsonl, {current_model_id, reasoning_effort}.
 *   Antigravity: every model call's {model} in its transcript; the level is part of the model's name.
 *   Gemini CLI 0.62.0: every answer's {type: "gemini", model} in its chats record (its bundle; seen here as keys only).
 *
 * The newest wins: the last WINDOW bytes are read, and when they hold none (one long turn), the first WINDOW.
 * Only the model and effort leave this file, and only in the shape of a name, with the context's token counts (CONTEXT below);
 * nothing else of a record is kept.
 * The path is the caller's (the hub's session file entry, or lib/thinking-records.js recordOf); it is checked
 * as lib/thinking.js checks one before the disk is touched. readFacts never rejects: {} is "nothing found".
 *
 * The instruction files a session loaded (CLAUDE.md, AGENTS.md, a memory file) are read from the same records
 * by readInstructions. No tool call reads them, so no hook and no transcript call names them. Seen on this
 * machine on 5 December 2026:
 *   Claude Code 2.1.335: {type: "attachment", attachment: {type: "instructions", files: [{path, type, content}]}}
 *     in its transcript, first near the start, and again when a file is loaded later.
 *   Grok Build: prompt_context.json beside updates.jsonl, {agents_md_files: [{file_path, file_name, content}]}.
 *   Codex CLI, Antigravity and Gemini CLI write no such list; nothing is read for them.
 * Only each file's path leaves this file, never its content.
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const C = require('./contract.js');

const WINDOW = 512 * 1024;
const GROK_SUMMARY = 'summary.json';
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:[\]-]{0,63}$/;
const EFFORT = /^[a-z]{1,12}$/;

const geminiMessages = r => (r.$set && typeof r.$set === 'object' && Array.isArray(r.$set.messages) ? r.$set.messages : [r]);

/** From one parsed record, {model, effort} when it is the kind that says them, else null. */
const PICK = {
  claude: r => (r.type === 'assistant' && r.message && typeof r.message.model === 'string' ? { model: r.message.model, effort: r.effort } : null),
  codex: r => (r.type === 'turn_context' && r.payload ? { model: r.payload.model, effort: r.payload.effort } : null),
  antigravity: r => (typeof r.model === 'string' ? { model: r.model } : null),
  grok: r => (r && typeof r === 'object' ? { model: r.current_model_id, effort: r.reasoning_effort } : null),
  gemini: r => {
    const messages = geminiMessages(r);
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m && typeof m === 'object' && m.type === 'gemini' && typeof m.model === 'string' && MODEL.test(m.model)) return { model: m.model };
    }
    return null;
  }
};

/**
 * How full the session's context is: the tokens its last model call held, read from the newest record that says it.
 * Seen on this machine on 6 December 2026:
 *   Claude Code 2.1.335: a reply's message.usage, {input_tokens, cache_creation_input_tokens, cache_read_input_tokens, output_tokens}.
 *   Codex CLI 0.173: {type: "event_msg", payload: {type: "token_count", info: {last_token_usage: {total_tokens}, model_context_window}}}.
 *   Grok Build 1.0.104: an update's params._meta.totalTokens in updates.jsonl.
 *   Antigravity: each model call's {input_tokens, cache_read_tokens, output_tokens} in its transcript.
 *   Gemini CLI 0.62.0: a gemini message's tokens ({input, output, cached, thoughts, tool, total}), in a message line or $set.messages.
 * Only Codex says how large the context is; for others, contextWindowFor supplies a known model's documented size. Numbers only leave this file.
 */
const count = (...values) => { let sum = 0; for (const v of values) if (Number.isSafeInteger(v) && v >= 0) sum += v; return sum; };
const TOKENS = n => Number.isSafeInteger(n) && n > 0 && n < 1e9;
const CONTEXT = {
  claude: r => { const u = r.type === 'assistant' && r.message && r.message.usage; return u ? { context: count(u.input_tokens, u.cache_creation_input_tokens, u.cache_read_input_tokens, u.output_tokens) } : null; },
  codex: r => { const i = r.type === 'event_msg' && r.payload && r.payload.type === 'token_count' && r.payload.info; return i && i.last_token_usage ? { context: i.last_token_usage.total_tokens, contextMax: i.model_context_window } : null; },
  grok: r => (r.params && r.params._meta && Number.isSafeInteger(r.params._meta.totalTokens) ? { context: r.params._meta.totalTokens } : null),
  antigravity: r => (Number.isSafeInteger(r.input_tokens) ? { context: count(r.input_tokens, r.cache_read_tokens, r.output_tokens) } : null),
  gemini: r => {
    const messages = geminiMessages(r);
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (!m || typeof m !== 'object' || m.type !== 'gemini' || !m.tokens || typeof m.tokens !== 'object' || Array.isArray(m.tokens)) continue;
      const t = m.tokens;
      const context = Number.isSafeInteger(t.total) && t.total > 0 ? t.total : count(t.input, t.output, t.cached, t.thoughts, t.tool);
      if (TOKENS(context)) return { context };
    }
    return null;
  }
};

/** @type {Array<[RegExp, number]>} */
const CONTEXT_WINDOWS = [
  [/\[1m\]|-1m(?:$|[^a-z0-9])/, 1000000],
  [/^claude-(?:opus|sonnet|haiku|[345])(?:[-.]|$)/, 200000],
  [/^gemini-(?:[234](?:[.-]|$)|pro(?:[-.]|$)|flash(?:[-.]|$))/, 1000000],
  [/^grok-4(?:\.\d+)?-fast(?:[-.]|$)/, 2000000],
  [/^grok-(?:code-fast|4)(?:[-.]|$)/, 256000],
  [/^grok-3(?:[-.]|$)/, 131072],
  [/^gpt-5(?:[-.]|$)/, 400000],
  [/^gpt-4\.1(?:[-.]|$)/, 1047576],
  [/^o[34](?:[-.]|$)/, 200000]
];

/** Documented context window (in tokens) for a known model name, or undefined when unknown. */
function contextWindowFor(model) {
  if (typeof model !== 'string' || !MODEL.test(model)) return undefined;
  const lower = model.toLowerCase();
  for (const [pattern, size] of CONTEXT_WINDOWS) if (pattern.test(lower)) return size;
  return undefined;
}
/** The newest record in these lines that says how full the context is: {context, contextMax?}, or null. A reply with no tokens (Claude Code's own) is passed over. */
function newestContext(text, pick) {
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line || line[0] !== '{' || !/token/i.test(line)) continue;
    let r;
    try { r = JSON.parse(line); } catch { continue; }
    const found = r && typeof r === 'object' ? pick(r) : null;
    if (!found || !TOKENS(found.context)) continue;
    return TOKENS(found.contextMax) ? { context: found.context, contextMax: found.contextMax } : { context: found.context };
  }
  return null;
}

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
 * async readFacts(file, agent) -> { model?, effort?, context?, contextMax? }
 *   file   the session's record: Claude's transcript, Codex's rollout, Grok's updates.jsonl, Antigravity's transcript,
 *          Gemini CLI's chats record
 *   agent  'claude' | 'codex' | 'grok' | 'antigravity' | 'gemini'
 */
async function readFacts(file, agent) {
  try {
    const pick = Object.prototype.hasOwnProperty.call(PICK, agent) ? PICK[agent] : null;
    if (!pick || typeof file !== 'string' || file.length > C.MAX_PATH || file.includes('\0') || !path.isAbsolute(file) || C.isNetworkPath(file)) return {};
    const st = await fs.promises.stat(file);
    if (!st.isFile()) return {};
    // The context is in the record's last lines, as a model name is (Grok Build's, in updates.jsonl, not its summary).
    const tail = (await readRange(file, Math.max(0, st.size - WINDOW), Math.min(WINDOW, st.size))).toString('utf8');
    const context = (CONTEXT[agent] && newestContext(tail, CONTEXT[agent])) || {};   // a provider with no picker says no context
    let out;
    if (agent === 'grok') {
      const summary = path.join(path.dirname(file), GROK_SUMMARY), sst = await fs.promises.stat(summary).catch(() => null);
      let fromSummary = {};
      if (sst && sst.isFile() && sst.size <= WINDOW) {
        try {
          const parsed = JSON.parse(await fs.promises.readFile(summary, 'utf8'));
          fromSummary = clean(pick(parsed)) || {};
        } catch { /* keep context from updates.jsonl if summary is mid-write or invalid */ }
      }
      out = Object.assign({}, fromSummary, context);
    } else {
      const found = newest(tail, pick) || (st.size > WINDOW ? newest((await readRange(file, 0, WINDOW)).toString('utf8'), pick) : null);
      out = Object.assign(found || {}, context);
    }
    if (out.context && !out.contextMax && out.model) {
      const known = contextWindowFor(out.model);
      if (TOKENS(known) && known >= out.context) out.contextMax = known;
    }
    return out;
  } catch {
    return {};                                       // missing, mid-write or unreadable: looked at again later
  }
}

/* ---------- the instruction files a session loaded ---------- */

const HEAD = 2 * 1024 * 1024;            // the files a session began with are named this near the start of its record
const STEP = 4 * 1024 * 1024;            // most bytes read past the start in one look; more than this new is jumped over
const MAX_FILES = 64;                    // files taken from one look
const GROK_CONTEXT = 'prompt_context.json';
const GROK_CONTEXT_MAX = 8 * 1024 * 1024;
const NL = 0x0a;
const NAMES_THEM = /"type"\s*:\s*"instructions"/;   // as a record writes it; inside a text the quotes are escaped, so a mention does not match

const usable =p => typeof p === 'string' && !!p && p.length <= C.MAX_PATH && !p.includes('\0') && C.isAbsolute(p) && !C.isNetworkPath(p);

/** The files these whole lines name, added to `out`. A line is parsed only when it holds the word; its content is dropped with it. */
function instructionsIn(text, out) {
  for (const line of text.split('\n')) {
    if (out.length >= MAX_FILES) return;
    if (line[0] !== '{' || !NAMES_THEM.test(line)) continue;
    let r;
    try { r = JSON.parse(line); } catch { continue; }
    const a = r && r.type === 'attachment' && r.isSidechain !== true ? r.attachment : null;
    if (!a || typeof a !== 'object' || a.type !== 'instructions' || !Array.isArray(a.files)) continue;
    const at = typeof r.timestamp === 'string' ? Date.parse(r.timestamp) : NaN;
    for (const f of a.files.slice(0, MAX_FILES)) {
      if (f && typeof f === 'object' && usable(f.path)) out.push(Number.isFinite(at) ? { path: f.path, at } : { path: f.path });
    }
  }
}

/**
 * async readInstructions(file, agent, state) -> [{ path, at? }]
 *   file, agent  as for readFacts
 *   state        the caller's own object for this record, kept between calls: what was read is not read again
 * The paths are absolute, as the record wrote them; `at` is the record's own time for them (ms). A file may be
 * named again by a later call; the caller says each once. Never rejects: [] is "nothing new".
 *
 * Claude's transcript: the first HEAD bytes once, then only what is new, whole lines only. A record that grew by
 * more than STEP since the last look is read from its last STEP bytes, so a file loaded in the part jumped over is missed.
 */
async function readInstructions(file, agent, state) {
  const out = [];
  try {
    if (!state || typeof state !== 'object' || (agent !== 'claude' && agent !== 'grok')) return out;
    if (typeof file !== 'string' || file.length > C.MAX_PATH || file.includes('\0') || !path.isAbsolute(file) || C.isNetworkPath(file)) return out;
    if (agent === 'grok') {
      const context = path.join(path.dirname(file), GROK_CONTEXT);
      const st = await fs.promises.stat(context), stamp = st.size + ':' + st.mtimeMs;
      if (!st.isFile() || st.size > GROK_CONTEXT_MAX || state.stamp === stamp) return out;
      const parsed = JSON.parse(await fs.promises.readFile(context, 'utf8'));
      const list = parsed && typeof parsed === 'object' ? parsed.agents_md_files : null;
      state.stamp = stamp;
      for (const f of Array.isArray(list) ? list.slice(0, MAX_FILES) : []) if (f && typeof f === 'object' && usable(f.file_path)) out.push({ path: f.file_path });
      return out;
    }
    const st = await fs.promises.stat(file);
    if (!st.isFile()) return out;
    // Another record, or this one written again from its start: begin again.
    if (state.file !== file || !(st.size >= state.pos)) Object.assign(state, { file, pos: 0, head: false, cut: false });
    for (let reads = 0; reads < 2 && state.pos < st.size; reads++) {
      if (state.head && st.size - state.pos > STEP) { state.pos = st.size - STEP; state.cut = true; }
      const cap = state.head ? STEP : HEAD;
      const buf = await readRange(file, state.pos, Math.min(cap, st.size - state.pos));
      state.head = true;
      let start = 0;
      if (state.cut) {                                  // the bytes up to the next newline are the end of a line not read
        const nl = buf.indexOf(NL);
        if (nl < 0) { state.pos += buf.length; if (!buf.length) break; continue; }
        start = nl + 1; state.cut = false;
      }
      const end = buf.lastIndexOf(NL) + 1;
      if (end <= start) {
        // No whole line: one longer than a look is passed over; one still being written waits for its end.
        if (buf.length >= cap) { state.pos += buf.length; state.cut = true; continue; }
        state.pos += start;
        break;
      }
      instructionsIn(buf.toString('utf8', start, end), out);
      state.pos += end;
    }
  } catch { /* missing, mid-write or unreadable: looked at again later */ }
  return out;
}

module.exports = { readFacts, readInstructions, contextWindowFor, WINDOW };
