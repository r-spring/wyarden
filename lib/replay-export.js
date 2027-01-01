// @ts-check
'use strict';
const C = require('./contract.js');
const R = require('../media/replay-host.js');

const { BUNDLE_VERSION, BUNDLE_KIND, MAX_EVENTS, MAX_BYTES, MAX_MARKERS, TITLE_MAX, AGENTS, FORBIDDEN_KEYS,
  isPlain, hasForbiddenKeysDeep, cleanExportedAt, extractMarkers, defaultFilename } = R;
const NODE_OPTS = { safeId: C.safeId, safeName: C.safeName };

/** @param {unknown} raw @param {{ strictOutside?: boolean }} [options] @returns {Record<string, any> | null} */
const sanitizeEvent = (raw, options) => R.sanitizeEvent(raw, { ...NODE_OPTS, strictOutside: Boolean(options?.strictOutside) });

/** @param {unknown[]} events @param {{ exportedAt?: string | number, agent?: string, title?: string, cut?: boolean }} [meta] @param {{ strictOutside?: boolean }} [options] */
const buildBundle = (events, meta = {}, options = {}) =>
  R.buildBundle(events, meta, { ...NODE_OPTS, ...(options?.strictOutside ? { strictOutside: true } : {}) });

/** @param {string} text @param {{ maxBytes?: number, maxEvents?: number }} [options] */
function parseReplayBundle(text, options = {}) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('replay bundle is empty');
  const maxBytes = Number.isSafeInteger(options?.maxBytes) && /** @type {number} */ (options.maxBytes) > 0 ? Math.min(/** @type {number} */ (options.maxBytes), MAX_BYTES) : MAX_BYTES;
  const maxEvents = Number.isSafeInteger(options?.maxEvents) && /** @type {number} */ (options.maxEvents) > 0 ? Math.min(/** @type {number} */ (options.maxEvents), MAX_EVENTS) : MAX_EVENTS;
  if (Buffer.byteLength(text, 'utf8') > maxBytes) throw new Error('replay bundle exceeds ' + maxBytes + ' bytes');

  let parsed;
  try {
    parsed = JSON.parse(text, (key, value) => {
      if (FORBIDDEN_KEYS.has(key)) throw new Error('forbidden property "' + key + '" in replay bundle');
      return value;
    });
  } catch (e) { throw new Error('invalid replay JSON: ' + (e instanceof Error ? e.message : String(e))); }

  if (!isPlain(parsed) || hasForbiddenKeysDeep(parsed)) throw new Error('replay bundle must be a plain JSON object');
  if (parsed.v !== BUNDLE_VERSION || parsed.kind !== BUNDLE_KIND) throw new Error('unsupported replay bundle format');
  const exportedAt = cleanExportedAt(parsed.exportedAt);
  if (!exportedAt) throw new Error('replay bundle is missing a valid exportedAt timestamp');

  let agent, title, cut;
  if (parsed.agent !== undefined) {
    if (typeof parsed.agent !== 'string' || !AGENTS.has(parsed.agent)) throw new Error('replay bundle names an unknown agent');
    agent = parsed.agent;
  }
  if (parsed.title !== undefined) {
    if (typeof parsed.title !== 'string') throw new Error('replay bundle title must be text');
    const cleaned = C.cleanText(parsed.title, TITLE_MAX);
    if (cleaned) title = cleaned;
  }
  if (parsed.cut !== undefined) {
    if (typeof parsed.cut !== 'boolean') throw new Error('replay bundle cut flag must be boolean');
    cut = parsed.cut;
  }
  if (!Array.isArray(parsed.events)) throw new Error('replay bundle events must be an array');
  if (parsed.events.length > maxEvents) throw new Error('replay bundle exceeds ' + maxEvents + ' events');

  const events = parsed.events.map((ev, i) => {
    const clean = sanitizeEvent(ev, { strictOutside: true });
    if (!clean) throw new Error('invalid event at index ' + i);
    return clean;
  });
  return { v: BUNDLE_VERSION, kind: BUNDLE_KIND, exportedAt, ...(agent && { agent }), ...(title && { title }), ...(cut !== undefined && { cut }), events };
}

module.exports = {
  BUNDLE_VERSION, BUNDLE_KIND, MAX_EVENTS, MAX_BYTES, MAX_MARKERS, TITLE_MAX,
  sanitizeEvent, extractMarkers, buildBundle, parseReplayBundle, defaultFilename, hasForbiddenKeysDeep
};
