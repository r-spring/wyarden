// @ts-check
'use strict';

const FORMATS = Object.freeze(['claude', 'codex', 'grok', 'antigravity', 'gemini']);
const isObject = v => !!v && typeof v === 'object' && !Array.isArray(v);
const msOf = v => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
};

/**
 * @param {any} row
 * @param {{ session?: string, sub?: string, inline?: boolean }} [options]
 */
function claudeSessionRow(row, options) {
  const { session, sub, inline } = isObject(options) ? options : {};
  if (session && (row.sessionId ?? row.session_id) !== session) return false;
  if (!sub) return row.isSidechain !== true;
  return inline ? row.isSidechain === true && row.agentId === sub : row.agentId == null || row.agentId === sub;
}

function claudeItems(r, opts) {
  if (!isObject(r) || r.type !== 'assistant' || !claudeSessionRow(r, opts)) return [];
  const m = r.message;
  if (!isObject(m) || !Array.isArray(m.content)) return [];
  const id = typeof m.id === 'string' ? m.id : '', at = msOf(r.timestamp), items = [];
  for (const b of m.content) {
    if (!isObject(b) || (b.type !== 'thinking' && b.type !== 'redacted_thinking')) continue;
    const text = b.type === 'thinking' && typeof b.thinking === 'string' ? b.thinking : '';
    const key = typeof b.signature === 'string' && b.signature ? 'sig\n' + b.signature
      : b.type === 'redacted_thinking' && typeof b.data === 'string' && b.data ? 'data\n' + b.data
      : `id\n${id}\n${typeof b.thinking === 'string' ? b.thinking : ''}`;
    items.push({ key, at, text });
  }
  return items;
}

function codexItems(r) {
  if (!isObject(r) || r.type !== 'response_item' || !isObject(r.payload) || r.payload.type !== 'reasoning') return [];
  const p = r.payload;
  const text = (Array.isArray(p.summary) ? p.summary : [])
    .filter(e => isObject(e) && typeof e.text === 'string' && e.text.trim())
    .map(e => e.text).join('\n\n');
  const at = msOf(r.timestamp);
  const key = typeof p.id === 'string' && p.id ? 'id\n' + p.id
    : !text && typeof p.encrypted_content === 'string' && p.encrypted_content ? 'enc\n' + p.encrypted_content
    : !text ? `at\n${at}\n${text}` : 'text\n' + text;
  return [{ key, at, text }];
}

function grokItems(r) {
  const u = isObject(r) && isObject(r.params) ? r.params.update : null;
  if (!isObject(u) || u.sessionUpdate !== 'agent_thought_chunk' || !isObject(u.content) || typeof u.content.text !== 'string') return [];
  const meta = r.params._meta;
  const at = isObject(meta) && typeof meta.agentTimestampMs === 'number' && Number.isFinite(meta.agentTimestampMs) ? meta.agentTimestampMs : null;
  return [{ key: `at\n${at}\n${u.content.text}`, at, text: u.content.text }];
}

function antigravityItems(r) {
  if (!isObject(r) || r.type !== 'PLANNER_RESPONSE' || typeof r.thinking !== 'string' || !r.thinking.trim()) return [];
  const at = msOf(r.created_at), text = r.thinking;
  const key = typeof r.step_index === 'number' && Number.isFinite(r.step_index) ? 'step\n' + r.step_index : `at\n${at}\n${text}`;
  return [Array.isArray(r.truncated_fields) && r.truncated_fields.includes('thinking') ? { key, at, text, cut: true } : { key, at, text }];
}

function geminiItems(r) {
  if (!isObject(r)) return [];
  const messages = isObject(r.$set) && Array.isArray(r.$set.messages) ? r.$set.messages : [r], items = [];
  for (const m of messages) {
    if (!isObject(m) || m.type !== 'gemini' || !Array.isArray(m.thoughts)) continue;
    const id = typeof m.id === 'string' ? m.id : '';
    for (const t of m.thoughts) {
      if (!isObject(t)) continue;
      const s = typeof t.subject === 'string' ? t.subject.trim() : '';
      const d = typeof t.description === 'string' ? t.description.trim() : '';
      const text = s && d ? `${s}\n\n${d}` : s || d;
      if (!text) continue;
      const at = msOf(t.timestamp) ?? msOf(m.timestamp);
      items.push({ key: `thought\n${id}\n${at}\n${text}`, at, text });
    }
  }
  return items;
}

const reader = (mark, items, tellsUnrecorded) => Object.freeze({ mark, items, tellsUnrecorded });
const READERS = Object.freeze({
  claude: reader('thinking"', claudeItems, true),
  codex: reader('"reasoning"', codexItems, true),
  grok: reader('agent_thought_chunk', grokItems, false),
  antigravity: reader('"thinking"', antigravityItems, false),
  gemini: reader('"thoughts"', geminiItems, false)
});

module.exports = { FORMATS, READERS, claudeSessionRow, claudeItems, codexItems, grokItems, antigravityItems, geminiItems };
