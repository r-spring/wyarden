// @ts-check
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const C = require('./contract.js');
const { EVENTS: { claude: CLAUDE_EVENTS } } = require('./hook-bridge.js');

const AGENT = 'claude', FILE = 'settings.json', MAX_BYTES = 1024 * 1024, MAX_DEPTH = 256;
const MATCHED_EVENTS = ['PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionRequest'];
const EVENTS = Object.freeze(CLAUDE_EVENTS.map(name => Object.freeze({ name, matcher: MATCHED_EVENTS.includes(name) })));
const EVENT_NAMES = new Set(EVENTS.map(e => e.name));
const SYNC_EVENTS = new Set(['Stop', 'StopFailure']);
const entryFor = hub => ({ type: 'http', url: C.hookUrl(hub, AGENT), timeout: 1 });
const isOurs = (h, ev) => C.isObject(h) && ((h.type === 'http' && C.isHookUrl(h.url) && h.url.endsWith('/claude')) || C.isBridgeHook(h, AGENT, ev));
const CLAUDE_TABLE = Object.freeze({ events: EVENTS, names: EVENT_NAMES, ours: isOurs, settings: new Set() });

function hooksTable({ events, ours, settings = [] }) {
  const list = Object.freeze(events.map(({ name, matcher }) => Object.freeze({ name, matcher: !!matcher })));
  return Object.freeze({ events: list, names: new Set(list.map(e => e.name)), ours, settings: new Set(settings) });
}
const eventKeys = (hooks, table) => Object.keys(hooks).filter(k => !table.settings.has(k));
const sameValue = (a, b) => (Array.isArray(a) && Array.isArray(b) ? a.length === b.length && a.every((v, i) => v === b[i]) : a === b);
const isCurrent = (h, want) => !want || (Object.keys(h).length === Object.keys(want).length && Object.keys(want).every(k => Object.hasOwn(h, k) && sameValue(h[k], want[k])));
const checkHub = hub => { if (!hub || !C.isHookUrl(C.hookUrl(hub, AGENT))) throw new TypeError('install: a hub with a port and an ingest token is needed.'); };

/* ---------- JSON scanner ---------- */

class Refused extends Error { constructor(rule) { super(rule); this.rule = rule; } }
const NUMBER = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y, LITERAL = /true|false|null/y;
const SINGLE = new Set(['{', '}', '[', ']', ':', ',']), ESCAPES = new Set(['"', '\\', '/', 'b', 'f', 'n', 'r', 't']);

function tokenize(text) {
  const out = [], n = text.length;
  for (let i = 0; i < n;) {
    const ch = text[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') { i++; continue; }
    if (SINGLE.has(ch)) { out.push({ k: ch, s: i, e: i + 1 }); i++; continue; }
    if (ch === '"') {
      let j = i + 1;
      for (;;) {
        if (j >= n) throw new Refused('syntax');
        const c = text.charCodeAt(j);
        if (c === 34) break;
        if (c < 0x20) throw new Refused('syntax');
        if (c === 92) {
          const x = text[j + 1];
          if (x === 'u') { if (!/^[0-9a-fA-F]{4}$/.test(text.slice(j + 2, j + 6))) throw new Refused('syntax'); j += 6; }
          else if (ESCAPES.has(x)) j += 2;
          else throw new Refused('syntax');
        } else j++;
      }
      out.push({ k: 's', s: i, e: j + 1 }); i = j + 1; continue;
    }
    const re = ch === '-' || (ch >= '0' && ch <= '9') ? NUMBER : LITERAL;
    re.lastIndex = i;
    const m = re.exec(text);
    if (!m) throw new Refused('syntax');
    out.push({ k: re === NUMBER ? 'n' : 'l', s: i, e: i + m[0].length }); i += m[0].length;
  }
  return out;
}

function structure(tokens) {
  const stack = [], /** @type {Array<{ key: number, colon?: number, end?: number }>} */ members = [];
  let want = 'value';
  const top = () => stack.length === 1 && stack[0] === '{';
  const valueDone = t => { if (!stack.length) { want = 'end'; return; } if (top()) members[members.length - 1].end = t; want = 'after'; };
  for (let t = 0; t < tokens.length; t++) {
    const k = tokens[t].k;
    if (want === 'value' || want === 'value-or-close') {
      if (want === 'value-or-close' && k === ']') { stack.pop(); valueDone(t); continue; }
      if (k === '{' || k === '[') { stack.push(k); if (stack.length > MAX_DEPTH) throw new Refused('depth'); want = k === '{' ? 'key-or-close' : 'value-or-close'; }
      else if (k === 's' || k === 'n' || k === 'l') valueDone(t);
      else throw new Refused('syntax');
    } else if (want === 'key-or-close' || want === 'key') {
      if (want === 'key-or-close' && k === '}') { stack.pop(); valueDone(t); continue; }
      if (k !== 's') throw new Refused('syntax');
      if (top()) members.push({ key: t });
      want = 'colon';
    } else if (want === 'colon') {
      if (k !== ':') throw new Refused('syntax');
      if (top()) members[members.length - 1].colon = t;
      want = 'value';
    } else if (want === 'after') {
      const open = stack[stack.length - 1];
      if (k === ',') want = open === '{' ? 'key' : 'value';
      else if (k === (open === '{' ? '}' : ']')) { stack.pop(); valueDone(t); }
      else throw new Refused('syntax');
    } else throw new Refused('syntax');
  }
  if (want !== 'end') throw new Refused('syntax');
  return members;
}

function canonicalNumber(text) {
  const m = /^(-?)([0-9]+)(?:\.([0-9]+))?(?:[eE]([+-]?[0-9]+))?$/.exec(text);
  let digits = (m[2] + (m[3] || '')).replace(/^0+/, ''), exp = Number(m[4] || 0) - (m[3] || '').length;
  if (!digits) return m[1] + '0';
  while (digits.endsWith('0')) { digits = digits.slice(0, -1); exp++; }
  return m[1] + digits + 'e' + exp;
}

function survivesRoundTrip(text, tokens) {
  let rewritten, again;
  try { rewritten = JSON.stringify(JSON.parse(text)); again = tokenize(rewritten); } catch { return false; }
  if (again.length !== tokens.length) return false;
  return tokens.every((a, i) => {
    const b = again[i];
    if (a.k !== b.k) return false;
    const ta = text.slice(a.s, a.e), tb = rewritten.slice(b.s, b.e);
    return a.k === 's' ? JSON.parse(ta) === JSON.parse(tb) : a.k === 'n' ? canonicalNumber(ta) === canonicalNumber(tb) : a.k === 'l' ? ta === tb : true;
  });
}

/* ---------- formatting & validation ---------- */

const BOM = String.fromCharCode(0xfeff), NEW_STYLE = Object.freeze({ bom: '', eol: '\n', indent: '  ', final: true });
const serialize = (json, style) => style.bom + JSON.stringify(json, null, style.indent).split('\n').join(style.eol) + (style.final ? style.eol : '');
const valueText = (value, style, base) => JSON.stringify(value, null, style.indent).split('\n').join(style.eol + base);
const lineBase = (body, at) => /^[ \t]*/.exec(body.slice(body.lastIndexOf('\n', at - 1) + 1, at))[0];

function detectStyle(text, empty = false) {
  const bom = text.startsWith(BOM) ? BOM : '', body = text.slice(bom.length);
  const crlf = (body.match(/\r\n/g) || []).length, lf = (body.match(/\n/g) || []).length - crlf;
  let indent = '';
  for (const line of body.split(/\r?\n/).slice(1)) { const m = /^([ \t]+)\S/.exec(line); if (m) { indent = m[1]; break; } }
  if (indent && (!/^( +|\t+)$/.test(indent) || indent.length > 10)) indent = '  ';
  if (!indent && empty) indent = '  ';
  return { bom, eol: crlf > 0 && crlf >= lf ? '\r\n' : '\n', indent };
}

function shapeRule(hooks, table = CLAUDE_TABLE) {
  if (!C.isObject(hooks)) return 'hooks-type';
  for (const ev of eventKeys(hooks, table)) {
    if (!Array.isArray(hooks[ev])) return 'event-type';
    if (hooks[ev].some(g => !C.isObject(g) || !Array.isArray(g.hooks))) return 'group-type';
  }
  return null;
}

const RULES = {
  syntax: 'is not plain JSON (comments and trailing commas are not plain JSON)',
  depth: `is nested more than ${MAX_DEPTH} levels deep`, size: `is larger than ${MAX_BYTES / 1024 / 1024} MB`,
  utf8: 'is not UTF-8 text', top: 'does not hold a JSON object at its top level', twice: 'has the "hooks" key more than once',
  exact: 'has hooks that hold something this installer cannot rewrite exactly (a repeated key, a number-like key, or a number it cannot keep exactly)',
  'hooks-type': 'has a "hooks" value that is not an object', 'event-type': 'has an event under "hooks" whose value is not a list',
  'group-type': 'has a hook group that is not an object with a "hooks" list', link: 'is a link to a file that does not exist',
  internal: 'could not be changed exactly by this installer'
};
const refusal = (file, rule) => `The file ${file} ${RULES[rule]}, so it was left unchanged.`;

function stateOf(hooks, want, table = CLAUDE_TABLE) {
  let stale = false;
  const current = new Map();
  for (const ev of eventKeys(hooks || {}, table)) {
    for (const g of hooks[ev]) for (const h of g.hooks) {
      if (!table.ours(h, ev)) continue;
      if (!table.names.has(ev) || !isCurrent(h, want?.(ev))) stale = true;
      else current.set(ev, (current.get(ev) || 0) + 1);
    }
  }
  if (stale || [...current.values()].some(n => n > 1)) return 'stale';
  const have = table.events.filter(e => current.get(e.name) === 1).length;
  return have === table.events.length ? 'installed' : have > 0 ? 'partly' : 'missing';
}

const blank = dir => ({ dir, file: path.join(String(dir), FILE), exists: false, before: '', after: '', changed: false,
  state: 'missing', error: null, reformatted: false, added: 0, replaced: 0, collapsed: 0, removed: 0 });

function readFolder(dir, table = CLAUDE_TABLE) {
  const c = blank(dir);
  if (typeof dir !== 'string' || !dir) { c.error = 'A Claude folder was not named, so nothing was done.'; return { c }; }
  let st;
  try { st = fs.statSync(dir); } catch { c.error = `The folder ${dir} does not exist, so nothing was created there.`; return { c }; }
  if (!st.isDirectory()) { c.error = `The path ${dir} is not a folder, so nothing was created there.`; return { c }; }
  let raw;
  try {
    const lst = fs.lstatSync(c.file);
    let fst = lst;
    if (lst.isSymbolicLink()) {
      try { fst = fs.statSync(c.file); } catch (e) {
        if (e.code === 'ENOENT') { c.exists = true; c.state = 'unreadable'; c.error = refusal(c.file, 'link'); return { c }; }
        throw e;
      }
    }
    if (fst.isFile() && fst.size > MAX_BYTES) { c.exists = true; c.state = 'unreadable'; c.error = refusal(c.file, 'size'); return { c }; }
    raw = fs.readFileSync(c.file);
  } catch (e) {
    if (e.code === 'ENOENT') return { c, doc: null };
    c.exists = true; c.state = 'unreadable';
    c.error = `The file ${c.file} could not be read (${e.code || 'error'}), so it was left unchanged.`; return { c };
  }
  c.exists = true; c.state = 'unreadable';
  const refuse = rule => { c.error = refusal(c.file, rule); return { c }; };
  if (raw.length > MAX_BYTES) return refuse('size');
  const text = raw.toString('utf8');
  c.before = c.after = text;
  if (!Buffer.from(text, 'utf8').equals(raw)) return refuse('utf8');
  const bom = text.startsWith(BOM) ? BOM : '', body = text.slice(bom.length);
  let tokens, members;
  try { tokens = tokenize(body); members = structure(tokens); } catch (e) { if (e instanceof Refused) return refuse(e.rule); throw e; }
  if (tokens[0].k !== '{') return refuse('top');
  const spans = members.map(m => ({
    key: { s: tokens[m.key].s, e: tokens[m.key].e }, name: JSON.parse(body.slice(tokens[m.key].s, tokens[m.key].e)),
    colonEnd: tokens[m.colon].e, valueStart: tokens[m.colon + 1].s, valueEnd: tokens[m.end].e
  }));
  const named = spans.filter(m => m.name === 'hooks');
  if (named.length > 1) return refuse('twice');
  const member = named[0] || null;
  let hooks;
  if (member) {
    const inner = body.slice(member.valueStart, member.valueEnd);
    const innerTokens = tokens.filter(t => t.s >= member.valueStart && t.e <= member.valueEnd)
      .map(t => ({ k: t.k, s: t.s - member.valueStart, e: t.e - member.valueStart }));
    hooks = JSON.parse(inner);
    const rule = shapeRule(hooks, table);
    if (rule) return refuse(rule);
    if (!survivesRoundTrip(inner, innerTokens)) return refuse('exact');
  }
  return { c, doc: { bom, body, open: tokens[0], close: tokens[tokens.length - 1], members: spans, member, style: detectStyle(text, !spans.length), hooks } };
}

/* ---------- hook edits & text splice ---------- */

function removeFromEvent(hooks, ev, table = CLAUDE_TABLE) {
  const groups = hooks[ev];
  if (!groups.length) return 0;
  let removed = 0;
  for (let gi = groups.length - 1; gi >= 0; gi--) {
    const g = groups[gi], n = g.hooks.length;
    if (!n) continue;
    const kept = g.hooks.filter(h => !table.ours(h, ev));
    if (kept.length === n) continue;
    removed += n - kept.length;
    if (!kept.length) groups.splice(gi, 1); else g.hooks = kept;
  }
  if (removed && !groups.length) delete hooks[ev];
  return removed;
}

const EXTRA = Symbol('extra');
function setUp(hooks, want, c, table = CLAUDE_TABLE) {
  let dirty = false;
  for (const ev of eventKeys(hooks, table)) {
    if (table.names.has(ev)) continue;
    const n = removeFromEvent(hooks, ev, table);
    if (n) { c.collapsed += n; dirty = true; }
  }
  for (const { name, matcher } of table.events) {
    const wanted = want(name), groups = Object.hasOwn(hooks, name) ? hooks[name] : null;
    let first = null;
    if (groups) {
      for (const g of groups) for (let hi = 0; hi < g.hooks.length; hi++) if (table.ours(g.hooks[hi], name)) { if (!first) first = { g, hi }; else g.hooks[hi] = EXTRA; }
      for (let gi = groups.length - 1; gi >= 0; gi--) {
        const g = groups[gi], kept = g.hooks.filter(h => h !== EXTRA);
        if (kept.length === g.hooks.length) continue;
        c.collapsed += g.hooks.length - kept.length; dirty = true;
        if (!kept.length) groups.splice(gi, 1); else g.hooks = kept;
      }
    }
    if (first) {
      if (!isCurrent(first.g.hooks[first.hi], wanted)) { first.g.hooks[first.hi] = wanted; c.replaced++; dirty = true; }
      continue;
    }
    c.added++; dirty = true;
    const box = matcher ? { matcher: '*', hooks: [wanted] } : { hooks: [wanted] };
    if (!groups) { hooks[name] = [box]; continue; }
    const target = groups.find(g => g.hooks.length > 0 && (matcher ? !Object.hasOwn(g, 'matcher') || g.matcher === '*' || g.matcher === '' : !Object.hasOwn(g, 'matcher')));
    if (target) target.hooks.push(wanted); else groups.push(box);
  }
  return dirty;
}

function editText(doc, hooks) {
  const { body, open, close, members, member, style } = doc;
  const cut = (s, e, text) => body.slice(0, s) + text + body.slice(e);
  if (member && hooks) return cut(member.valueStart, member.valueEnd, valueText(hooks, style, lineBase(body, member.key.s)));
  if (member) {
    const i = members.indexOf(member);
    return i > 0 ? cut(members[i - 1].valueEnd, member.valueEnd, '') : members.length > 1 ? cut(member.key.s, members[1].key.s, '') : cut(open.e, close.s, '');
  }
  if (!members.length) {
    return cut(open.e, close.s, style.indent ? `${style.eol}${style.indent}"hooks": ${valueText(hooks, style, style.indent)}${style.eol}` : '"hooks":' + valueText(hooks, style, ''));
  }
  const last = members[members.length - 1], base = lineBase(body, last.key.s);
  const between = members.length > 1 ? body.slice(members[members.length - 2].valueEnd, last.key.s) : ',' + (style.indent ? style.eol + base : '');
  const colon = body.slice(last.key.e, last.valueStart), sep = /[\r\n]/.test(colon) ? (style.indent ? ': ' : ':') : colon;
  return cut(last.valueEnd, last.valueEnd, between + '"hooks"' + sep + valueText(hooks, style, base));
}

function finish(c, doc, hooks, dirty, emptied) {
  if (!dirty) { c.after = c.before; c.changed = false; return c; }
  const body = editText(doc, emptied ? null : hooks);
  c.after = doc.bom + body; c.changed = c.after !== c.before;
  if (doc.member && !emptied) {
    const old = doc.body.slice(doc.member.valueStart, doc.member.valueEnd);
    c.reformatted = c.changed && valueText(JSON.parse(old), doc.style, lineBase(doc.body, doc.member.key.s)) !== old;
  }
  try {
    structure(tokenize(body));
    const parsed = JSON.parse(body);
    if (!(emptied ? !Object.hasOwn(parsed, 'hooks') : JSON.stringify(parsed.hooks) === JSON.stringify(hooks))) throw new Error('mismatch');
  } catch { c.error = refusal(c.file, 'internal'); c.after = c.before; c.changed = false; c.reformatted = false; }
  return c;
}

/* ---------- planning & reviewed apply ---------- */

const PLANNED = new WeakMap();
const EARLIER_BRIDGES = new Set([
  'b23fe55869aff882a64b318a5343a70dee5b7f8a1ad812c66da62b18ae29b6ab',
  '63f650a5810cc1957fe93e1884ba747c703f0393a11f375940e0e636e73dbca8',
  '77e9229cb4a417145c3e9f58b68e7b6329ecf549ce19e8f65892a7662aca7452',
  'ea74df71825eb5c91b2dca7c0d6b403aa8f4441b47c73b52f1aa2d58e49011e6'
]);

function identity(file, io, follow) {
  try {
    const st = (follow ? io.statSync : io.lstatSync)(file, { bigint: true });
    return { key: `${st.dev}:${st.ino}:${follow ? io.realpathSync(file) : ''}`, dir: st.isDirectory(), file: st.isFile(), link: st.isSymbolicLink() };
  } catch (e) { return e.code === 'ENOENT' ? { key: '' } : null; }
}
function targetOf(file, dir, provider, io = fs) {
  const account = identity(dir, io, true), entry = identity(file, io, false);
  if (!account?.dir || !entry || (entry.key && !entry.file && !(provider === AGENT && entry.link))) return null;
  const folder = provider === 'grok' ? identity(path.dirname(file), io, false) : account;
  if (!folder || (folder.key && !folder.dir)) return null;
  const target = entry.key ? identity(file, io, true) : entry;
  return !target || (entry.key && !target.file) ? null : JSON.stringify([account.key, folder.key, entry.key, target.key]);
}
function rememberPlan(c, provider, file, dir, target, applyNative) {
  PLANNED.set(c, { provider, file, dir, target, applyNative, after: c.after, before: c.before, exists: c.exists, changed: c.changed, error: c.error });
  return c;
}
function guarded(dir, fn) {
  const file = blank(dir).file, target = targetOf(file, dir, AGENT);
  let c;
  try { c = fn(); } catch {
    c = blank(dir); c.error = refusal(c.file, 'internal'); c.state = 'unreadable';
    try { c.before = c.after = fs.readFileSync(c.file, 'utf8'); c.exists = true; } catch {}
  }
  return rememberPlan(c, AGENT, file, dir, target);
}

function planProvider(provider, hub, dirs, options) {
  const plugins = require('./collectors.js'), adapter = plugins.providers[provider];
  if (!adapter || provider === AGENT) throw new TypeError('Unknown native collector');
  return Array.from(new Set(dirs)).flatMap(dir => {
    const file = adapter.fileIn(dir), target = path.isAbsolute(dir) && targetOf(file, dir, provider);
    if (!target) return [{ dir, file, error: 'The collector target is not a safe file in its profile.' }];
    const planned = plugins.planConfig(provider, hub, { ...options, dirs: [dir] }), c = planned?.changes?.[0];
    if (planned?.changes?.length !== 1 || c?.file !== file || c.dir !== dir) return [{ dir, file, error: 'The collector could not plan a change for this profile.' }];
    return [rememberPlan(c, provider, file, dir, target, adapter.apply)];
  });
}

function planBridge(dir, file) {
  let target;
  try { C.checkedEntry(dir, true); target = targetOf(file, dir, 'bridge'); } catch {}
  const source = fs.readFileSync(require.resolve('./hook-bridge.js'), 'utf8').replace(/\r\n/g, '\n');
  const c = { dir, file, exists: false, before: '', after: source, changed: false };
  if (!target || file !== path.join(dir, 'collector-v2.js')) c.error = 'The local collector command cannot be installed safely.';
  else {
    try {
      const st = fs.lstatSync(file, { throwIfNoEntry: false });
      c.exists = !!st;
      if (!st) c.changed = true;
      else if (!st.isFile() || st.size > MAX_BYTES) c.error = 'The existing local collector command differs from Wyarden’s copy.';
      else {
        C.checkedEntry(file);
        c.before = fs.readFileSync(file, 'utf8');
        const prev = crypto.createHash('sha256').update(c.before.replace(/\r\n/g, '\n')).digest('hex');
        if (c.before === c.after) c.changed = false;
        else if (EARLIER_BRIDGES.has(prev) || c.before.replace(/\r\n/g, '\n') === c.after) c.changed = true;
        else c.error = 'The existing local collector command differs from Wyarden’s copy.';
      }
    } catch { c.error = 'The local collector command could not be read.'; }
  }
  return rememberPlan(c, 'bridge', file, dir, target);
}

/** @param {any} dirs @param {any} hub @param {{ commandFor?: (agent: string, event: string) => string, argvFor?: (agent: string, event: string) => string[] | null }} [options] */
function plan(dirs, hub, { commandFor, argvFor } = {}) {
  checkHub(hub);
  const run = ev => { const argv = argvFor?.(AGENT, ev); return argv ? { command: argv[0], args: argv.slice(1) } : { command: commandFor(AGENT, ev) }; };
  const want = commandFor ? ev => ({ type: 'command', ...run(ev), timeout: 5, onFailure: 'continue', ...(!SYNC_EVENTS.has(ev) && { async: true }) }) : () => entryFor(hub);
  return Array.from(dirs || [], dir => guarded(dir, () => addIn(dir, want, CLAUDE_TABLE)));
}

function addIn(dir, want, table) {
  const { c, doc } = readFolder(dir, table);
  if (c.error) return c;
  if (doc === null) { const hooks = {}; setUp(hooks, want, c, table); c.after = serialize({ hooks }, NEW_STYLE); c.changed = true; return c; }
  const hooks = doc.hooks === undefined ? {} : doc.hooks;
  c.state = stateOf(hooks, want, table);
  return finish(c, doc, hooks, setUp(hooks, want, c, table) || doc.hooks === undefined, false);
}

function removeFrom(dir, want, table) {
  const { c, doc } = readFolder(dir, table);
  if (c.error || doc === null) return c;
  c.state = stateOf(doc.hooks, want, table);
  if (!doc.hooks || !Object.keys(doc.hooks).length) return finish(c, doc, null, false, false);
  for (const ev of eventKeys(doc.hooks, table)) c.removed += removeFromEvent(doc.hooks, ev, table);
  const dirty = c.removed > 0;
  return finish(c, doc, doc.hooks, dirty, dirty && !Object.keys(doc.hooks).length);
}

function planRemoval(dirs, hub) {
  let want = null;
  if (hub !== undefined) { checkHub(hub); want = () => entryFor(hub); }
  return Array.from(dirs || [], dir => guarded(dir, () => removeFrom(dir, want, CLAUDE_TABLE)));
}

function planSettings(table, dirs, want, mode) {
  return Array.from(dirs || [], dir => {
    try { return mode === 'remove' ? removeFrom(dir, want, table) : addIn(dir, want, table); }
    catch { const c = blank(dir); c.error = refusal(c.file, 'internal'); c.state = 'unreadable'; return c; }
  });
}

function rollUp(changes) {
  const n = s => changes.filter(c => c.state === s).length;
  const folders = changes.length, installed = n('installed'), stale = n('stale');
  return { state: folders > 0 && installed === folders ? 'installed' : installed + stale + n('partly') > 0 ? 'partly' : 'missing', folders, installed, stale, unreadable: n('unreadable') };
}
const status = (dirs, hub, options) => rollUp(plan(dirs, hub, options));

const wait = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function renameRetrying(io, from, to, stillCurrent) {
  for (let attempt = 0; ; attempt++) {
    if (!stillCurrent()) return false;
    try { io.renameSync(from, to); return true; } catch (e) {
      if (process.platform !== 'win32' || attempt >= 5 || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e;
      wait(40 * (attempt + 1));
    }
  }
}
function unchanged(c, io) {
  if (!c.exists) { try { io.lstatSync(c.file); return false; } catch (e) { return e.code === 'ENOENT'; } }
  try { return io.readFileSync(c.file).equals(Buffer.from(c.before, 'utf8')); } catch { return false; }
}

function applyOne(c, io) {
  const file = c?.file, fail = reason => ({ file, written: false, reason });
  if (!c || typeof c.file !== 'string' || typeof c.dir !== 'string' || typeof c.before !== 'string' || typeof c.after !== 'string') return fail('not a change made by plan');
  const approved = PLANNED.get(c);
  if (!approved || file !== approved.file || c.dir !== approved.dir) return fail('not a change made by plan');
  if (c.error) return fail(c.error);
  if (!c.changed) return fail('no change');
  if (!approved.applyNative && approved.provider !== 'bridge') {
    try { const tokens = tokenize(c.after.startsWith(BOM) ? c.after.slice(1) : c.after); if (tokens[0].k !== '{') throw new Error(); structure(tokens); }
    catch { return fail('the new text is not JSON'); }
  }
  if (['before', 'after', 'exists', 'changed', 'error'].some(k => c[k] !== approved[k])) return fail('the plan changed after review');
  const sameTarget = () => approved.target && targetOf(file, c.dir, approved.provider, io) === approved.target;
  if (!sameTarget()) return fail('changed since it was shown');
  if (approved.applyNative) return approved.applyNative([c])[0];
  let tmp = null, fd = null;
  try {
    let target = c.file, mode = null;
    if (c.exists) {
      try { if (io.lstatSync(c.file).isSymbolicLink()) target = io.realpathSync(c.file); mode = io.statSync(target).mode & 0o7777; }
      catch { return fail('changed since it was shown'); }
    }
    tmp = path.join(path.dirname(target), `${path.basename(target)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
    fd = io.openSync(tmp, 'wx', mode === null ? 0o600 : mode);
    if (approved.provider === 'bridge') C.protectMonitorFile(tmp);
    io.writeFileSync(fd, c.after, 'utf8');
    if (mode !== null && process.platform !== 'win32') io.fchmodSync(fd, mode);
    io.fsyncSync(fd); io.closeSync(fd); fd = null;
    const stillCurrent = () => sameTarget() && unchanged(c, io);
    if (c.exists) { if (!renameRetrying(io, tmp, target, stillCurrent)) return fail('changed since it was shown'); tmp = null; }
    else { if (!stillCurrent()) return fail('changed since it was shown'); io.linkSync(tmp, target); }
    return { file, written: true, reason: null };
  } catch (e) {
    return fail(e.code === 'EEXIST' ? 'changed since it was shown' : `it could not be written (${e.code || 'error'})`);
  } finally {
    if (fd !== null) try { io.closeSync(fd); } catch {}
    if (tmp !== null) try { io.unlinkSync(tmp); } catch {}
  }
}
const apply = (changes, options = {}) => Array.from(changes || [], c => applyOne(c, options.io || fs));

module.exports = { EVENTS, AGENT, FILE, MAX_BYTES, MAX_DEPTH, entryFor, isOurs, plan, planRemoval, planProvider, planBridge, apply, status, detectStyle, serialize, renameRetrying, rollUp, hooksTable, planSettings };
