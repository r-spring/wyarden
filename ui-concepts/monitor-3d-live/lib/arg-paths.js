// @ts-check
'use strict';
const C = require('./contract.js');
const { createDisk } = require('./shell-paths.js');

const MAX_VALUES = 64, MAX_FOUND = 8, MAX_DEPTH = 2, MAX_ADDRESS = 8192;
const NAMED = Object.freeze(['path', 'file_path', 'url', 'uri']);

function argPaths(input, skip) {
  const found = new Map();
  try {
    if (!C.isObject(input)) return [];
    const disk = createDisk(), skipped = new Set(Array.isArray(skip) ? skip : []);
    let left = MAX_VALUES;
    const look = (value, depth) => {
      if (left-- <= 0 || found.size >= MAX_FOUND) return;
      if (typeof value === 'string') {
        if (!value || value.length > C.MAX_PATH || !C.isLocalPath(value)) return;
        const abs = C.lexical(value);
        if (C.isFsRoot(abs) || (C.HOME && C.relativeIn(C.HOME, abs) === '.')) return;
        const kind = disk.kind(abs);
        if (kind) found.set(process.platform === 'win32' ? abs.toLowerCase() : abs, { path: abs, kind });
        return;
      }
      if (depth >= MAX_DEPTH || value === null || typeof value !== 'object') return;
      for (const item of Array.isArray(value) ? value : Object.values(value)) {
        if (left <= 0 || found.size >= MAX_FOUND) return;
        look(item, depth + 1);
      }
    };
    for (const key of Object.keys(input)) if (!skipped.has(key)) look(input[key], 0);
  } catch {}
  return [...found.values()];
}

/** @param {any} input @param {{ root?: any, cwd?: string, server?: string, home?: string }} [options] */
function mcpTouches(input, options) {
  const out = [];
  try {
    const { root, cwd, server, home } = C.isObject(options) ? options : {};
    if (!C.isObject(input) || !root) return out;
    const disk = createDisk();
    const file = (abs, kind) => {
      const kept = C.keptPath(root, cwd, abs, home);
      if (kept != null) out.push({ kind, op: 'unknown', path: kept });
    };
    for (const key of ['path', 'file_path']) {
      const value = C.own(input, key);
      if (C.cleanAbs(value)) file(value, disk.kind(value) === 'dir' ? 'dir' : 'file');
    }
    const addr = k => { const v = C.own(input, k); return typeof v === 'string' && v.length <= MAX_ADDRESS ? v : ''; };
    const url = C.cleanUrl(addr('url'));
    if (url) out.push({ kind: 'url', op: 'unknown', url });
    const uri = addr('uri');
    if (uri) {
      const kept = C.cleanUrl(uri), scheme = /^([a-z][a-z0-9+.-]{0,31}):/i.exec(uri);
      if (kept) out.push({ kind: 'url', op: 'unknown', url: kept });
      else if (scheme && !C.isAbsolute(uri)) out.push({ kind: 'mcp-resource', op: 'unknown', scheme: scheme[1].toLowerCase(), ...(server && { server }) });
    }
    for (const hit of argPaths(input, NAMED)) file(hit.path, hit.kind);
  } catch {}
  return out;
}

module.exports = { argPaths, mcpTouches, NAMED, MAX_FOUND, MAX_VALUES };
