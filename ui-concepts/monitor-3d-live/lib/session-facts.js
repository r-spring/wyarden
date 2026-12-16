// @ts-check
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const C = require('./contract.js');

const WINDOW = 512 * 1024, HEAD = 2 * 1024 * 1024, STEP = 4 * 1024 * 1024, MAX_FILES = 64, GROK_CONTEXT_MAX = 8 * 1024 * 1024;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:[\]-]{0,63}$/, EFFORT = /^[a-z]{1,12}$/, NAMES_THEM = /"type"\s*:\s*"instructions"/;
const geminiMessages = r => (C.isObject(r.$set) && Array.isArray(r.$set.messages) ? r.$set.messages : [r]);
const count = (...vals) => vals.reduce((s, v) => s + (Number.isSafeInteger(v) && v >= 0 ? v : 0), 0);
const TOKENS = n => Number.isSafeInteger(n) && n > 0 && n < 1e9;

const PICK = {
  claude: r => (r.type === 'assistant' && typeof r.message?.model === 'string' ? { model: r.message.model, effort: r.effort } : null),
  codex: r => (r.type === 'turn_context' && r.payload ? { model: r.payload.model, effort: r.payload.effort } : null),
  antigravity: r => (typeof r.model === 'string' ? { model: r.model } : null),
  grok: r => (r && typeof r === 'object' ? { model: r.current_model_id, effort: r.reasoning_effort } : null),
  gemini: r => {
    const msgs = geminiMessages(r);
    for (let i = msgs.length - 1; i >= 0; i--) { const m = msgs[i]; if (m?.type === 'gemini' && typeof m.model === 'string' && MODEL.test(m.model)) return { model: m.model }; }
    return null;
  }
};

const CONTEXT = {
  claude: r => { const u = r.type === 'assistant' && r.message?.usage; return u ? { context: count(u.input_tokens, u.cache_creation_input_tokens, u.cache_read_input_tokens, u.output_tokens) } : null; },
  codex: r => { const i = r.type === 'event_msg' && r.payload?.type === 'token_count' && r.payload.info; return i?.last_token_usage ? { context: i.last_token_usage.total_tokens, contextMax: i.model_context_window } : null; },
  grok: r => (Number.isSafeInteger(r.params?._meta?.totalTokens) ? { context: r.params._meta.totalTokens } : null),
  antigravity: r => (Number.isSafeInteger(r.input_tokens) ? { context: count(r.input_tokens, r.cache_read_tokens, r.output_tokens) } : null),
  gemini: r => {
    const msgs = geminiMessages(r);
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i], t = m?.type === 'gemini' && C.isObject(m.tokens) ? m.tokens : null;
      if (!t) continue;
      const ctx = Number.isSafeInteger(t.total) && t.total > 0 ? t.total : count(t.input, t.output, t.cached, t.thoughts, t.tool);
      if (TOKENS(ctx)) return { context: ctx };
    }
    return null;
  }
};

/** @type {Array<[RegExp, number]>} */
const CONTEXT_WINDOWS = [
  [/\[1m\]|-1m(?:$|[^a-z0-9])/, 1000000], [/^claude-(?:opus|sonnet|haiku|[345])(?:[-.]|$)/, 200000],
  [/^gemini-(?:[234](?:[.-]|$)|pro(?:[-.]|$)|flash(?:[-.]|$))/, 1000000], [/^grok-4(?:\.\d+)?-fast(?:[-.]|$)/, 2000000],
  [/^grok-(?:code-fast|4)(?:[-.]|$)/, 256000], [/^grok-3(?:[-.]|$)/, 131072],
  [/^gpt-5(?:[-.]|$)/, 400000], [/^gpt-4\.1(?:[-.]|$)/, 1047576], [/^o[34](?:[-.]|$)/, 200000]
];

function contextWindowFor(model) {
  if (typeof model !== 'string' || !MODEL.test(model)) return undefined;
  const lower = model.toLowerCase();
  return CONTEXT_WINDOWS.find(([re]) => re.test(lower))?.[1];
}

const clean = f => ({ ...(typeof f?.model === 'string' && MODEL.test(f.model) && { model: f.model }), ...(typeof f?.effort === 'string' && EFFORT.test(f.effort) && { effort: f.effort }) });

function scanBack(text, pre, extract) {
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line || line[0] !== '{' || (pre && !pre.test(line))) continue;
    let r;
    try { r = JSON.parse(line); } catch { continue; }
    const hit = r && typeof r === 'object' ? extract(r) : null;
    if (hit) return hit;
  }
  return null;
}

async function readFacts(file, agent) {
  try {
    const pick = Object.hasOwn(PICK, agent) ? PICK[agent] : null;
    if (!pick || !C.isLocalAbs(file) || !path.isAbsolute(file)) return {};
    const real = await C.localReal(file);
    if (!real) return {};
    const st = await fs.promises.stat(real);
    if (!st.isFile()) return {};
    const tail = (await C.readRange(real, Math.max(0, st.size - WINDOW), Math.min(WINDOW, st.size))).toString('utf8');
    const context = (CONTEXT[agent] && scanBack(tail, /token/i, r => {
      const f = CONTEXT[agent](r);
      return f && TOKENS(f.context) ? (TOKENS(f.contextMax) ? { context: f.context, contextMax: f.contextMax } : { context: f.context }) : null;
    })) || {};
    let out;
    if (agent === 'grok') {
      const summary = await C.localReal(path.join(path.dirname(real), 'summary.json'));
      const sst = summary ? await fs.promises.stat(summary).catch(() => null) : null;
      let fromSummary = {};
      if (sst?.isFile() && sst.size <= WINDOW) try { fromSummary = clean(pick(JSON.parse(await fs.promises.readFile(summary, 'utf8')))); } catch {}
      out = { ...fromSummary, ...context };
    } else {
      const findModel = txt => scanBack(txt, /"model"/, r => { const c = clean(pick(r)); return c.model ? c : null; });
      const found = findModel(tail) || (st.size > WINDOW ? findModel((await C.readRange(real, 0, WINDOW)).toString('utf8')) : null);
      out = { ...found, ...context };
    }
    if (out.context && !out.contextMax && out.model) {
      const known = contextWindowFor(out.model);
      if (TOKENS(known) && known >= out.context) out.contextMax = known;
    }
    return out;
  } catch { return {}; }
}

function instructionsIn(text, out) {
  for (const line of text.split('\n')) {
    if (out.length >= MAX_FILES) return;
    if (line[0] !== '{' || !NAMES_THEM.test(line)) continue;
    let r;
    try { r = JSON.parse(line); } catch { continue; }
    const a = r?.type === 'attachment' && r.isSidechain !== true ? r.attachment : null;
    if (!a || typeof a !== 'object' || a.type !== 'instructions' || !Array.isArray(a.files)) continue;
    const at = typeof r.timestamp === 'string' ? Date.parse(r.timestamp) : NaN;
    for (const f of a.files) {
      if (out.length >= MAX_FILES) return;
      if (C.isLocalAbs(f?.path)) out.push(Number.isFinite(at) ? { path: f.path, at } : { path: f.path });
    }
  }
}

async function readInstructions(file, agent, state) {
  const out = [];
  try {
    if (!state || typeof state !== 'object' || (agent !== 'claude' && agent !== 'grok') || !C.isLocalAbs(file) || !path.isAbsolute(file)) return out;
    const real = await C.localReal(file);
    if (!real) return out;
    if (agent === 'grok') {
      const ctx = await C.localReal(path.join(path.dirname(real), 'prompt_context.json'));
      if (!ctx) return out;
      const st = await fs.promises.stat(ctx), stamp = `${st.size}:${st.mtimeMs}`;
      if (!st.isFile() || st.size > GROK_CONTEXT_MAX || state.stamp === stamp) return out;
      const list = JSON.parse(await fs.promises.readFile(ctx, 'utf8'))?.agents_md_files;
      state.stamp = stamp;
      for (const f of Array.isArray(list) ? list.slice(0, MAX_FILES) : []) if (C.isLocalAbs(f?.file_path)) out.push({ path: f.file_path });
      return out;
    }
    const st = await fs.promises.stat(real);
    if (!st.isFile()) return out;
    if (state.file !== real || !(st.size >= state.pos)) Object.assign(state, { file: real, pos: 0, head: false, cut: false });
    for (let reads = 0; reads < 2 && state.pos < st.size; reads++) {
      if (state.head && st.size - state.pos > STEP) { state.pos = st.size - STEP; state.cut = true; }
      const cap = state.head ? STEP : HEAD, buf = await C.readRange(real, state.pos, Math.min(cap, st.size - state.pos));
      state.head = true;
      let start = 0;
      if (state.cut) {
        const nl = buf.indexOf(0x0a);
        if (nl < 0) { state.pos += buf.length; if (!buf.length) break; continue; }
        start = nl + 1; state.cut = false;
      }
      const end = buf.lastIndexOf(0x0a) + 1;
      if (end <= start) { if (buf.length >= cap) { state.pos += buf.length; state.cut = true; continue; } state.pos += start; break; }
      instructionsIn(buf.toString('utf8', start, end), out);
      state.pos += end;
    }
  } catch {}
  return out;
}

module.exports = { readFacts, readInstructions, contextWindowFor, WINDOW };
