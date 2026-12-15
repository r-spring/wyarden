// @ts-check
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const C = require('./contract.js');
const { FORMATS, READERS } = require('./thinking-formats.js');

const LIMITS = Object.freeze({ lookback: 4 * 1024 * 1024, thoughts: 40, chars: 60000, thought: 12000 });
const EMPTY = Buffer.alloc(0);
const code = String.fromCharCode;
const CONTROL = new RegExp(`[${code(0)}-${code(8)}${code(0x0b)}-${code(0x1f)}${code(0x7f)}-${code(0x9f)}${code(0x2028, 0x2029)}]`, 'g');

function limitsOf(given) {
  const g = C.isObject(given) ? given : {};
  const out = {};
  for (const k of Object.keys(LIMITS)) out[k] = Number.isInteger(g[k]) && g[k] > 0 ? g[k] : LIMITS[k];
  return out;
}

const cleanThought = v => v.replace(/\r\n?/g, '\n').replace(CONTROL, ' ').trim().replace(/\n{3,}/g, '\n\n');

function cutThought(text, max) {
  if (text.length <= max) return { text };
  let end = max - 1;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end--;
  return { text: text.slice(0, end).trimEnd() + '\u2026', cut: true };
}

function readerOf(opts) {
  const f = opts && typeof opts === 'object' && opts.format !== undefined ? opts.format : 'claude';
  return typeof f === 'string' && FORMATS.includes(f) && Object.hasOwn(READERS, f) ? READERS[f] : null;
}

function readerIn(lines, reader, limits) {
  const max = limitsOf(limits);
  const seen = new Set(), found = [];
  let unrecorded = 0;
  for (const line of Array.isArray(lines) ? lines : []) {
    if (typeof line !== 'string' || !line.includes(reader.mark)) continue;
    let r;
    try { r = JSON.parse(line); } catch { continue; }
    if (!C.isObject(r)) continue;
    const items = reader.items(r, limits);
    for (const item of Array.isArray(items) ? items : []) {
      if (!item || typeof item !== 'object') continue;
      const text = typeof item.text === 'string' ? cleanThought(item.text) : '';
      if (!text && !reader.tellsUnrecorded) continue;
      const key = crypto.createHash('sha256').update(typeof item.key === 'string' ? item.key : 'text\n' + text).digest('hex').slice(0, 16);
      if (seen.has(key)) continue;
      seen.add(key);
      const at = typeof item.at === 'number' && Number.isFinite(item.at) ? item.at : null;
      if (text) found.push({ at, text, tool: item.cut === true });
      else unrecorded++;
    }
  }
  const thoughts = [];
  let used = 0;
  for (let i = found.length - 1; i >= 0 && thoughts.length < max.thoughts; i--) {
    const { text, cut } = cutThought(found[i].text, max.thought);
    if (thoughts.length && used + text.length > max.chars) break;
    used += text.length;
    thoughts.push(cut || found[i].tool ? { at: found[i].at, text, cut: true } : { at: found[i].at, text });
  }
  return { thoughts, recorded: found.length, unrecorded, more: found.length - thoughts.length };
}

const failed = why => ({ ok: false, why });
const gone = e => !!e && (e.code === 'ENOENT' || e.code === 'ENOTDIR');

async function hasNetworkLink(file) {
  let target = path.normalize(file);
  for (let hop = 0; hop < 32; hop++) {
    if (C.isNetworkPath(target)) return true;
    const drive = path.parse(target).root;
    const parts = target.slice(drive.length).split(path.sep).filter(Boolean);
    let at = drive, redirected = false;
    for (let i = 0; i < parts.length; i++) {
      at = path.join(at, parts[i]);
      let lst, link;
      try { lst = await fs.promises.lstat(at); } catch { return false; }
      if (!lst.isSymbolicLink()) continue;
      try { link = await fs.promises.readlink(at); } catch { return false; }
      const dest = path.resolve(path.dirname(at), link.replace(/^\\\\\?\\(?=[a-z]:\\)/i, ''));
      if (C.isNetworkPath(dest)) return true;
      target = path.join(dest, ...parts.slice(i + 1));
      redirected = true;
      break;
    }
    if (!redirected) return false;
  }
  return true;
}

async function readThinking(file, opts) {
  try {
    const reader = readerOf(opts);
    if (!reader) return failed('unreadable');
    if (typeof file !== 'string' || file.length > C.MAX_PATH || file.includes('\0') || !path.isAbsolute(file) || C.isNetworkPath(file)) return failed('missing');
    if (await hasNetworkLink(file)) return failed('missing');
    const max = limitsOf(opts);
    let st;
    try { st = await fs.promises.stat(file); } catch (e) { return failed(gone(e) ? 'missing' : 'unreadable'); }
    if (!st.isFile()) return failed('not-a-file');
    const start = Math.max(0, st.size - max.lookback), from = start > 0 ? start - 1 : 0;
    const buf = await C.readRange(file, from, st.size - from);
    const nl = start > 0 ? buf.indexOf(0x0a) : -1;
    const body = start > 0 ? (nl < 0 ? EMPTY : buf.subarray(nl + 1)) : buf;
    return { ok: true, size: st.size, mtimeMs: st.mtimeMs, whole: start === 0, ...readerIn(body.toString('utf8').split('\n'), reader, opts) };
  } catch (e) { return failed(gone(e) ? 'missing' : 'unreadable'); }
}

module.exports = { readThinking, readerIn, readRange: C.readRange, LIMITS };
