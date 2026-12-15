// @ts-check
/* Wyarden 3D monitor: the files and folders a call's arguments name.
 *
 * The monitor has a table for each agent's own file tools. A tool it has no table for (an MCP server's, mostly)
 * still says which file it works on, in an argument of some name: `local_path`, `filePath`, a list of `files`.
 * None of an argument's text is kept (docs/monitor-3d/02-live-signals.md section 13), so one kind of value counts
 * here and no other: a value that is, whole, the absolute path of a file or folder on this machine's disk. A
 * sentence, a query, a pattern or a secret is not that: it would have to be the path of something that exists.
 * A path on another machine is never looked up, and neither is one behind a link that leaves this machine
 * (lib/shell-paths.js createDisk).
 *
 * What comes back are absolute paths. The caller writes each through contract.keptPath, as it does for a file tool.
 */
'use strict';
const contract = require('./contract.js');
const { createDisk } = require('./shell-paths.js');

const MAX_VALUES = 64;   // values of one call's arguments that are looked at
const MAX_FOUND = 8;     // files and folders one call's arguments are said to name
const MAX_DEPTH = 2;     // an argument, an item of a list, a field of that item
const MAX_ADDRESS = 8192;
/* The argument names every agent's MCP calls are read for by name (02 section 12). */
const NAMED = Object.freeze(['path', 'file_path', 'url', 'uri']);

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (o, k) => (isObject(o) && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);

/**
 * The files and folders the arguments name: [{ path, kind }], `path` absolute and `kind` "file" or "dir". At most
 * MAX_FOUND of them, in the order they are met. `skip` lists the top arguments not to read. Never throws.
 */
function argPaths(input, skip) {
  const found = new Map();
  try {
    if (!isObject(input)) return [];
    const disk = createDisk(), skipped = new Set(Array.isArray(skip) ? skip : []);
    let left = MAX_VALUES;
    const look = (value, depth) => {
      if (left-- <= 0 || found.size >= MAX_FOUND) return;
      if (typeof value === 'string') {
        if (!value || value.length > contract.MAX_PATH || !contract.isLocalPath(value)) return;
        const abs = contract.lexical(value);
        // The top of a drive and the home folder are named by half of all calls, and neither says what a call works on.
        if (contract.isFsRoot(abs) || (contract.HOME && contract.relativeIn(contract.HOME, abs) === '.')) return;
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
  } catch { /* an argument that cannot be read names nothing */ }
  return [...found.values()];
}

/**
 * The resources an MCP call names, as the fields of its resource.touch events, each with op "unknown": the
 * arguments `path` and `file_path` when they are whole paths, `url`, `uri`, and any other argument that is the path
 * of something on disk. A relative `path` is not kept: only the server knows the folder it is relative to.
 * `root` is the session's rootInfo and `cwd` the folder the call runs in. Never throws.
 * @param {any} input
 * @param {{ root?: any, cwd?: string, server?: string, home?: string }} [options]
 */
function mcpTouches(input, options) {
  const out = [];
  try {
    const { root, cwd, server, home } = isObject(options) ? options : {};
    if (!isObject(input) || !root) return out;
    const disk = createDisk();
    const file = (abs, kind) => {
      const kept = contract.keptPath(root, cwd, abs, home);
      if (kept != null) out.push({ kind, op: 'unknown', path: kept });
    };
    for (const key of ['path', 'file_path']) {
      const value = own(input, key);
      if (typeof value !== 'string' || value.length > contract.MAX_PATH || !contract.isAbsolute(value) ||
          value !== contract.cleanText(value, contract.MAX_PATH)) continue;
      file(value, disk.kind(value) === 'dir' ? 'dir' : 'file');
    }
    const address = value => (typeof value === 'string' && value.length <= MAX_ADDRESS ? value : '');
    const url = contract.cleanUrl(address(own(input, 'url')));
    if (url) out.push({ kind: 'url', op: 'unknown', url });
    const uri = address(own(input, 'uri'));
    if (uri) {
      const kept = contract.cleanUrl(uri), scheme = /^([a-z][a-z0-9+.-]{0,31}):/i.exec(uri);
      if (kept) out.push({ kind: 'url', op: 'unknown', url: kept });
      else if (scheme && !contract.isAbsolute(uri)) out.push({ kind: 'mcp-resource', op: 'unknown', scheme: scheme[1].toLowerCase(), ...(server && { server }) });
    }
    for (const hit of argPaths(input, NAMED)) file(hit.path, hit.kind);
  } catch { /* what was found so far stands */ }
  return out;
}

module.exports = { argPaths, mcpTouches, NAMED, MAX_FOUND, MAX_VALUES };
