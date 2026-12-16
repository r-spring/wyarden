// @ts-check
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const C = require('./contract.js');

const WIN = process.platform === 'win32';
const MAX_COMMAND = 16 * 1024, MAX_ITEMS = 600, MAX_WORD = 1024, MAX_ARGS = 24, MAX_LOOSE = 8;
const MAX_STATS = 240, MAX_TOUCHES = 12, MAX_DEPTH = 3, MAX_HOPS = 8, MAX_VARS = 64, MAX_VALUES = 12;
const RANK = { unknown: 0, search: 1, read: 1, write: 2 };

const set = text => new Set(text.split(' '));
const WRAPPERS = set('sudo doas env time nohup command exec builtin xargs nice timeout do then else elif if while until !');
const TEXT = set('echo printf write-output write-host write-error write-warning write-verbose export set unset alias sleep start-sleep exit return basename dirname');
const CD = set('cd chdir pushd set-location sl push-location');
const SHELLS = new Map([['bash', 'posix'], ['sh', 'posix'], ['zsh', 'posix'], ['dash', 'posix'], ['ksh', 'posix'],
  ['pwsh', 'powershell'], ['powershell', 'powershell'], ['cmd', 'powershell']]);
const INTERPRETERS = set('node nodejs deno bun python python3 py ruby perl php tsx ts-node');
const CODE_FLAGS = set('-e -c -p -m -r --eval --print --require');

const SPECS = new Map();
const spec = (names, s) => { for (const name of names.split(' ')) SPECS.set(name, s); };
spec('cat bat less more head tail wc file stat type get-content gc get-item gi test-path resolve-path get-filehash sort uniq cut diff cmp ' +
  'md5sum sha1sum sha256sum strings xxd hexdump od nl tac source . import-csv get-acl code open xdg-open start invoke-item ii ' +
  'ls ll dir tree du get-childitem gci test [ [[', { op: 'read' });
spec('find fd', { op: 'read', dir: 'search' });
spec('grep egrep fgrep rg ag ack awk gawk jq yq findstr select-string sls', { op: 'read', dir: 'search', pattern: true, values: set('-e --regexp -f --file') });
spec('sed', { op: 'read', dir: 'search', pattern: true, inPlace: true, values: set('-e --expression -f --file') });
spec('touch tee', { op: 'write', certain: true, values: set('-d -t -r --date --reference') });
spec('set-content add-content out-file tee-object clear-content', { op: 'write', certain: true, max: 1 });
spec('new-item ni', { op: 'write', certain: true, max: 1, item: true });
spec('mkdir md', { op: 'write', certain: true, kind: 'dir', values: set('-m --mode') });
spec('rm del erase remove-item ri unlink', { op: 'write', certain: true, gone: true });
spec('rmdir rd', { op: 'write', certain: true, kind: 'dir' });
spec('chmod chown chgrp truncate dos2unix unix2dos', { op: 'write' });
spec('cp copy copy-item cpi ln', { op: 'read', dest: true });
spec('mv move move-item mi', { op: 'write', certain: true, dest: true });
spec('ren rename rename-item rni', { op: 'write', certain: true, dest: true, rename: true });

const PATH_PARAMS = set('-path -literalpath -filepath -pspath -inputfile');
const DEST_PARAMS = set('-destination -outfile -destinationpath');
const OUT_FLAGS = set('-o --output --out --outfile --out-file --output-file');
const VALUE_PARAMS = set('-pattern -value -filter -include -exclude -encoding -itemtype -type -name -first -last -tail -head -totalcount -skip ' +
  '-depth -property -expandproperty -erroraction -ea -delimiter -variable -argumentlist -args -uri -method -headers -body -contenttype ' +
  '-credential -replace -match -notmatch -eq -ne -like -notlike -gt -lt -ge -le -join -split -and -or -in -notin -contains -is -as');
const GIT_WRITE = set('checkout restore clean apply stash reset revert rm mv');
const GIT_READ = set('add diff log show blame status grep ls-files commit cat-file');
const GIT_SPEC = { values: set('-m --message -b --author --date --grep --since --until --format --pretty') };

const HOME_WORD = /^(?:~|\$HOME|\$\{HOME\}|\$env:USERPROFILE|\$env:HOME|\$\{env:USERPROFILE\}|%USERPROFILE%|%HOME%)(?=$|[\\/])/i;
const DEVICE = /^(?:nul|con|prn|aux|com\d|lpt\d)(?:\..*)?$/i;
const SEP = Object.freeze({ sep: true });
const PIPE = Object.freeze({ sep: true, pipe: true, plain: true });
const BARE_PIPE = Object.freeze({ sep: true, pipe: true });
const DECLARE = set('export local declare typeset readonly');
const ENV_FOLDERS = ['TEMP', 'TMP', 'TMPDIR', 'APPDATA', 'LOCALAPPDATA'];
const NAME_REF = { posix: /\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))/g, powershell: /\$(?:\{((?:[A-Za-z]+:)?[A-Za-z_]\w*)\}|((?:[A-Za-z]+:)?[A-Za-z_]\w*))/g };
const PS_NAME = /^\$(?:\{((?:[A-Za-z]+:)?[A-Za-z_]\w*)\}|((?:[A-Za-z]+:)?[A-Za-z_]\w*))$/;
const HEREDOC = /^<<-?[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|\\?([^\s;&|<>()'"]+))/;

function afterHeredocs(text, from, marks) {
  let at = from;
  for (const mark of marks) {
    while (at < text.length) {
      let end = text.indexOf('\n', at);
      if (end < 0) end = text.length;
      const line = text.slice(at, end).replace(/\r$/, '').replace(/^\t+/, '');
      at = end + 1;
      if (line === mark) break;
    }
  }
  marks.length = 0;
  return Math.min(at, text.length);
}

function closing(text, at, posix = true) {
  const marks = [];
  let depth = 0;
  for (let j = at; j < text.length; j++) {
    const c = text[j];
    if (c === "'") {
      for (j++; j < text.length; j++) if (text[j] === "'") { if (!posix && text[j + 1] === "'") j++; else break; }
    } else if (c === '"') {
      for (j++; j < text.length; j++) {
        if (text[j] === '"') { if (!posix && text[j + 1] === '"') j++; else break; }
        else if ((posix && text[j] === '\\') || (!posix && text[j] === '`')) j++;
      }
    } else if ((posix && c === '\\') || (!posix && c === '`')) j++;
    else if (c === '<' && text[j + 1] === '<' && text[j + 2] !== '<') {
      const m = HEREDOC.exec(text.slice(j, j + 200));
      if (m) { marks.push(m[1] ?? m[2] ?? m[3]); j += m[0].length - 1; }
    } else if (c === '\n' && marks.length) j = afterHeredocs(text, j + 1, marks) - 1;
    else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return j;
  }
  return text.length;
}

function lex(text, mode, nested) {
  const posix = mode === 'posix', n = text.length, out = [], heredocs = [], brackets = [];
  /** @type {{ w: string, q: boolean, q0: boolean, dyn: boolean, lit: boolean, call: boolean } | null} */
  let word = null;
  let braces = 0, i = 0, called = false;
  const open = () => (word ||= { w: '', q: false, q0: false, dyn: false, lit: false, call: (called && !(called = false)) });
  const quoted = () => { const fresh = !word, w = open(); w.q = true; if (fresh) w.q0 = true; return w; };
  const close = () => { if (word) { out.push(word); word = null; braces = 0; } };
  const sep = () => { close(); if (out.length && !out[out.length - 1].sep) out.push(SEP); };
  const pipe = () => { close(); if (!out.length) return; if (out[out.length - 1].sep) out[out.length - 1] = BARE_PIPE; else out.push(PIPE); };
  const stream = () => { if (word && !word.q && /^(?:\d+|\*)$/.test(word.w)) word = null; close(); };
  const redirect = kind => { stream(); out.push({ redir: kind }); };

  while (i < n && out.length < MAX_ITEMS) {
    const c = text[i], d = text[i + 1];
    if (c === '\n' || c === '\r') { sep(); i++; if (c === '\n' && heredocs.length) i = afterHeredocs(text, i, heredocs); continue; }
    if (c === ' ' || c === '\t') { close(); i++; continue; }
    if (c === "'") {
      const w = quoted();
      for (i++; i < n; i++) {
        if (text[i] !== "'") { w.w += text[i]; if (text[i] === '$') w.lit = true; continue; }
        if (!posix && text[i + 1] === "'") { w.w += "'"; i++; continue; }
        break;
      }
      i++; continue;
    }
    if (c === '"') {
      const w = quoted();
      for (i++; i < n; i++) {
        const e = text[i];
        if (e === '"') { if (!posix && text[i + 1] === '"') { w.w += '"'; i++; continue; } break; }
        if (e === '\\' && posix && i + 1 < n && '$`"\\\n'.includes(text[i + 1])) {
          i++;
          if (text[i] === '$' || text[i] === '`') w.dyn = true;
          else if (text[i] !== '\n') w.w += text[i];
          continue;
        }
        if (e === '`') {
          w.dyn = true;
          if (!posix) { i++; continue; }
          let end = i + 1;
          while (end < n && text[end] !== '`') { if (text[end] === '\\') end++; end++; }
          if (end < n) { nested.push(text.slice(i + 1, end)); i = end; } else i = n;
          continue;
        }
        if (e === '$' && text[i + 1] === '(') { const end = closing(text, i + 1, posix); nested.push(text.slice(i + 2, end)); w.dyn = true; i = end; continue; }
        w.w += e;
      }
      i++; continue;
    }
    if (c === '\\' && posix) {
      if (d === '\n') { i += 2; continue; }
      if (d === '\r' && text[i + 2] === '\n') { i += 3; continue; }
      if (i + 1 < n) { const w = quoted(); w.w += d; if (d === '$') w.lit = true; }
      i += 2; continue;
    }
    if (c === '`') {
      if (!posix && d === '\n') { i += 2; continue; }
      if (!posix && d === '\r' && text[i + 2] === '\n') { i += 3; continue; }
      open().dyn = true;
      if (!posix) { i += 2; continue; }
      const end = text.indexOf('`', i + 1);
      if (end < 0) i = n; else { nested.push(text.slice(i + 1, end)); i = end + 1; }
      continue;
    }
    if (c === '$' && d === '(') { const end = closing(text, i + 1, posix); nested.push(text.slice(i + 2, end)); open().dyn = true; i = end + 1; continue; }
    if (c === '#' && !word) { while (i < n && text[i] !== '\n') i++; continue; }
    if (c === '@' && !posix && !word && (d === "'" || d === '"') && /^[ \t]*\r?\n/.test(text.slice(i + 2, i + 66))) {
      const end = text.indexOf('\n' + d + '@', i + 2);
      open().dyn = true; i = end < 0 ? n : end + 3; continue;
    }
    if (c === '|') { if (d === '|') sep(); else pipe(); i += d === '|' || d === '&' ? 2 : 1; continue; }
    if (c === ';') { sep(); i++; continue; }
    if (c === '&') {
      if (d === '>') { redirect('write'); i += text[i + 2] === '>' ? 3 : 2; continue; }
      sep(); called = !posix && d !== '&'; i += d === '&' ? 2 : 1; continue;
    }
    if (c === '@' && d === '(' && !posix && !word) { brackets.push(true); i += 2; continue; }
    if (c === '(') { brackets.push(false); sep(); i++; continue; }
    if (c === ')') { if (brackets.pop()) close(); else sep(); i++; continue; }
    if (c === '{') { if (!word && d === '}') { open().dyn = true; i += 2; continue; } if (word) { word.w += c; braces++; } else sep(); i++; continue; }
    if (c === '}') { if (word && braces > 0) { word.w += c; braces--; } else sep(); i++; continue; }
    if (c === '<') {
      if (d === '#') { const end = text.indexOf('#>', i + 2); close(); i = end < 0 ? n : end + 2; continue; }
      if (d === '<') {
        if (text[i + 2] === '<') { redirect('text'); i += 3; continue; }
        stream(); i += 2; if (text[i] === '-') i++; while (text[i] === ' ' || text[i] === '\t') i++;
        let mark = '';
        const q = text[i] === "'" || text[i] === '"' ? text[i] : '';
        if (q) { const end = text.indexOf(q, i + 1); mark = text.slice(i + 1, end < 0 ? n : end); i = end < 0 ? n : end + 1; }
        else { const m = /^\\?([^\s;&|<>()]+)/.exec(text.slice(i, i + 200)); if (m) { mark = m[1]; i += m[0].length; } }
        if (mark) heredocs.push(mark);
        continue;
      }
      if (d === '(') { close(); i++; continue; }
      if (d === '&') { stream(); i += 2; while (i < n && /[\d-]/.test(text[i])) i++; continue; }
      redirect('read'); i++; continue;
    }
    if (c === '>') {
      i += d === '>' || d === '|' ? 2 : 1;
      if (text[i] === '&' && /[\d-]/.test(text[i + 1] || '')) { i++; while (i < n && /[\d-]/.test(text[i])) i++; stream(); continue; }
      if (text[i] === '&') i++;
      if (text[i] === '(') { close(); continue; }
      redirect('write'); continue;
    }
    if (c === ',' && !posix) { close(); i++; continue; }
    open().w += c; i++;
  }
  close();
  return out;
}

function entry(p, st, hop) {
  if (st.real.has(p)) return st.real.get(p);
  let found = null;
  try {
    const parent = path.dirname(p);
    let at = p;
    if (parent !== p) { const up = entry(parent, st, hop); at = up?.dir ? path.join(up.at, path.basename(p)) : ''; }
    if (at && st.stats++ < MAX_STATS) {
      const stat = fs.lstatSync(at);
      if (stat.isSymbolicLink()) {
        const to = C.lexical(path.resolve(path.dirname(at), fs.readlinkSync(at).replace(/^\\\\\?\\(?=[a-z]:\\)/i, '')));
        found = hop < MAX_HOPS && C.isLocalPath(to) ? entry(to, st, hop + 1) : null;
      } else found = { at, dir: stat.isDirectory(), file: stat.isFile() };
    }
  } catch { found = null; }
  st.real.set(p, found);
  return found;
}
const kindAt = (abs, st) => { const e = entry(abs, st, 0); return !e ? null : e.dir ? 'dir' : e.file ? 'file' : null; };
function createDisk() {
  const st = { real: new Map(), stats: 0 };
  return { kind(abs) { try { return typeof abs === 'string' && C.isLocalPath(abs) ? kindAt(C.lexical(abs), st) : null; } catch { return null; } } };
}
const onDisk = abs => createDisk().kind(abs);
function hasFolder(abs, st, climb) {
  let p = path.dirname(abs);
  for (let up = 0; up < climb; up++) {
    const e = entry(p, st, 0);
    if (e) return e.dir;
    const above = path.dirname(p);
    if (above === p) return false;
    p = above;
  }
  return false;
}

function fromHome(p, home, allowSelf = false, st = null) {
  const head = st ? homeLead(p, st) : ((HOME_WORD.exec(p) || [''])[0]);
  if (!head) return p[0] === '~' ? null : p;
  const rest = p.slice(head.length).replace(/^[\\/]+/, '');
  return !home ? null : !rest ? (allowSelf ? home : null) : path.join(home, rest);
}

function toAbs(p, base, dots) {
  if (C.isNetworkPath(p)) return null;
  if (WIN) {
    const drive = /^\/(?:mnt\/)?([A-Za-z])\/(.+)$/.exec(p);
    if (drive) p = drive[1].toUpperCase() + ':\\' + drive[2];
    else if (/^[\\/]/.test(p)) return null;
    if (/^[A-Za-z]:/.test(p) ? (!/^[A-Za-z]:[\\/]/.test(p) || p.indexOf(':', 2) >= 0) : p.includes(':')) return null;
  } else if (p.includes(':') || p.includes('\\')) return null;
  if (p === '-' || (!dots && /^\.{1,2}[\\/]*$/.test(p))) return null;
  const abs = path.isAbsolute(p) ? p : base ? path.join(base, p) : '';
  if (!abs) return null;
  const lex = C.lexical(abs);
  if (WIN ? DEVICE.test(lex.split('\\').pop() || '') : /^\/(?:dev|proc|sys)(?:\/|$)/.test(lex)) return null;
  return C.isLocalPath(lex) ? lex : null;
}

function locate(word, st, base, dots) {
  if (!word || word.dyn) return null;
  let p = word.w;
  if (!p || p.length > MAX_WORD || /[\0-\x1f\x7f]/.test(p) || /^-?\d+(?:\.\d+)?$/.test(p)) return null;
  p = fromHome(p, st.home, !!dots, st);
  if (p === null || /[$`<>|"']/.test(p) || /%[A-Za-z_]\w*%/.test(p) || p.includes('://')) return null;
  const from = base === undefined ? st.cwd : base, star = p.search(/[*?[\]{}]/);
  if (star < 0) { const abs = toAbs(p, from, dots); return abs ? { abs, glob: false } : null; }
  if (word.q) { const whole = toAbs(p, from, dots); if (whole && kindAt(whole, st)) return { abs: whole, glob: false }; }
  const lead = p.slice(0, star), cut = Math.max(lead.lastIndexOf('/'), lead.lastIndexOf('\\'));
  const abs = cut < 1 ? null : toAbs(lead.slice(0, cut), from, dots);
  return abs ? { abs, glob: true } : null;
}

function add(st, abs, kind, op) {
  const key = WIN ? abs.toLowerCase() : abs, had = st.found.get(key);
  if (had) { if (RANK[op] > RANK[had.op]) had.op = op; return had; }
  if (st.found.size >= MAX_TOUCHES) return null;
  const touch = { path: abs, kind, op };
  st.found.set(key, touch);
  return touch;
}

function existing(word, st, op, dirOp) {
  const target = locate(word, st);
  if (!target) return null;
  const kind = kindAt(target.abs, st);
  if (!kind || (target.glob && kind !== 'dir')) return null;
  return add(st, target.abs, kind, kind === 'file' || op !== 'read' ? op : target.glob ? 'search' : dirOp || op);
}

function certain(word, st, guess, op) {
  const target = locate(word, st);
  if (!target) return null;
  let kind = kindAt(target.abs, st);
  if (target.glob && kind !== 'dir') return null;
  if (!kind) { if (!hasFolder(target.abs, st, guess === 'dir' ? 3 : 1)) return null; kind = guess; }
  return add(st, target.abs, kind, op);
}

function destination(word, done, st, rename) {
  const beside = rename && done.length === 1 && !/[\\/]/.test(word.w) ? path.dirname(done[0].path) : undefined;
  const target = locate(word, st, beside);
  if (!target || target.glob) return;
  const kind = kindAt(target.abs, st);
  if (kind === 'dir' && done.length) {
    for (const s of done) add(st, s.kind === 'file' ? path.join(target.abs, path.basename(s.path)) : target.abs, s.kind === 'file' ? 'file' : 'dir', 'write');
    return;
  }
  if (!kind && !hasFolder(target.abs, st, 1)) return;
  add(st, target.abs, kind || (done.some(s => s.kind === 'dir') ? 'dir' : 'file'), 'write');
}

const isFlag = w => !w.q0 && w.w.length > 1 && (w.w[0] === '-' || (WIN && /^\/[A-Za-z?]{1,2}$/.test(w.w)));
const nameOf = w => w.w.split(/[\\/]/).pop().toLowerCase().replace(/\.(?:exe|cmd|bat|com)$/, '');
const pathLike = p => !p.includes('=') && (/[\\/]/.test(p) || /\.[A-Za-z0-9_-]{1,10}$/.test(p) || /^\.[A-Za-z]/.test(p));
const assigns = w => !w.q0 && /^[A-Za-z_]\w*=/.test(w.w);

function readArgs(words, from, sp, more) {
  const a = { pos: [], named: [], dests: [], renames: [], inline: [], flags: new Map() };
  let options = true;
  for (let i = from; i < words.length; i++) {
    const word = words[i];
    if (!options || !isFlag(word)) { a.pos.push(word); continue; }
    if (word.w === '--') { options = false; continue; }
    let raw = word.w, inline = null;
    const cut = raw.startsWith('--') ? raw.indexOf('=') : /^-[A-Za-z]+:./.test(raw) ? raw.indexOf(':') : -1;
    if (cut > 0) { inline = { ...word, w: raw.slice(cut + 1) }; raw = raw.slice(0, cut); }
    const flag = /^-[A-Z]$/.test(raw) ? raw : raw.toLowerCase();
    const value = () => inline || (i + 1 < words.length ? words[++i] : null);
    let v;
    if (PATH_PARAMS.has(flag)) { if ((v = value())) a.named.push(v); }
    else if (DEST_PARAMS.has(flag) || (!sp && OUT_FLAGS.has(flag))) { if ((v = value())) a.dests.push(v); }
    else if (flag === '-newname') { if ((v = value())) a.renames.push(v); }
    else if (VALUE_PARAMS.has(flag) || sp?.values?.has(flag) || more?.has(flag)) { v = value(); a.flags.set(flag, v ? v.w : ''); }
    else { a.flags.set(flag, true); if (inline) a.inline.push(inline); }
  }
  return a;
}

function known(sp, rest, st) {
  const a = readArgs(rest, 1, sp), flags = [...a.flags.keys()];
  const pos = sp.pattern && !['-e', '--regexp', '--expression', '-f', '--file', '-pattern'].some(f => a.flags.has(f)) ? a.pos.slice(1) : a.pos;
  const op = sp.inPlace && flags.some(f => f === '--in-place' || /^-[a-z]*i/.test(f)) ? 'write' : sp.op;
  let sources = [...a.named, ...pos];
  if (sp.max) sources = sources.slice(0, sp.max);
  let dests = a.dests.length ? a.dests : a.renames;
  const rename = !!sp.rename || (!a.dests.length && a.renames.length > 0);
  if (sp.dest && !dests.length && sources.length > 1) dests = [sources.pop()];
  const recursive = flags.some(f => f === '-r' || f === '-recurse' || f === '--recursive' || (/^-[a-z]{2,3}$/.test(f) && f.includes('r')));
  const item = sp.item && /^dir/i.test(String(a.flags.get('-itemtype') || a.flags.get('-type') || '')) ? 'dir' : '';
  const guess = sp.kind || item || (sp.gone && recursive ? 'dir' : 'file');
  const done = [];
  for (const word of sources.slice(0, MAX_ARGS)) {
    const hit = sp.certain ? certain(word, st, guess, op) : existing(word, st, op, sp.dir);
    if (hit) done.push(hit);
  }
  for (const word of dests.slice(0, 2)) destination(word, done, st, rename);
}

function other(rest, name, st) {
  const runs = INTERPRETERS.has(name) || SHELLS.has(name);
  const a = readArgs(rest, 1, null, runs ? CODE_FLAGS : null);
  for (const word of a.named.slice(0, MAX_LOOSE)) existing(word, st, 'unknown');
  let looked = 0;
  for (const word of [...a.pos, ...a.inline]) {
    if (looked >= MAX_LOOSE) break;
    if (!pathLike(word.w)) continue;
    looked++;
    existing(word, st, runs ? 'read' : 'unknown');
  }
  for (const word of a.dests.slice(0, 2)) if (pathLike(word.w)) certain(word, st, 'file', 'write');
}

function git(rest, st) {
  let i = 1, cwd = st.cwd;
  for (; i < rest.length; i++) {
    if (rest[i].w === '-C' && rest[i + 1]) {
      const t = locate(rest[++i], st, cwd, true);
      cwd = t && !t.glob && kindAt(t.abs, st) === 'dir' ? t.abs : null;
    } else if (rest[i].w === '-c') i++;
    else if (!isFlag(rest[i])) break;
  }
  const sub = rest[i] ? rest[i].w.toLowerCase() : '', op = GIT_WRITE.has(sub) ? 'write' : GIT_READ.has(sub) ? 'read' : 'unknown';
  const a = readArgs(rest, i + 1, GIT_SPEC), keep = st.cwd;
  st.cwd = cwd;
  let looked = 0;
  for (const word of a.pos) {
    if (looked >= MAX_LOOSE) break;
    if (!pathLike(word.w)) continue;
    looked++;
    if (sub === 'rm' || sub === 'mv') certain(word, st, 'file', 'write'); else existing(word, st, op);
  }
  st.cwd = keep;
}

function changeDir(rest, st) {
  const a = readArgs(rest, 1, null), raw = a.named[0] || a.pos[0];
  if (!raw && st.mode === 'posix' && st.home && kindAt(st.home, st) === 'dir') { st.cwd = C.lexical(st.home); return; }
  const t = locate(raw, st, undefined, true);
  st.cwd = t && !t.glob && kindAt(t.abs, st) === 'dir' ? t.abs : null;
}

function inner(rest, name, st, depth) {
  const mode = SHELLS.get(name);
  for (let i = 1; i < rest.length; i++) {
    if (rest[i].q0) continue;
    const f = rest[i].w.toLowerCase();
    const runs = name === 'cmd' ? f === '/c' || f === '/k' : mode === 'posix' ? /^-[a-z]{0,2}c$/.test(f) : f === '-c' || f === '-command';
    if (!runs) continue;
    const script = mode === 'posix' ? (rest[i + 1] ? rest[i + 1].w : '') : rest.slice(i + 1).map(w => w.w).join(' ');
    if (script && depth < MAX_DEPTH) { const keep = st.cwd, vars = st.vars; st.vars = new Map(); read(script, mode, st, depth + 1); st.cwd = keep; st.vars = vars; }
    return true;
  }
  return false;
}

function setVar(st, name, values) {
  const key = st.mode === 'posix' ? name : name.toLowerCase();
  C.remember(st.vars, key, Array.isArray(values) && values.length && values.every(v => typeof v === 'string' && v) ? values.slice(0, MAX_VALUES) : null, MAX_VARS);
}

function envFolders(given) {
  const out = new Map(), src = given && typeof given === 'object' ? given : null;
  for (const name of ENV_FOLDERS) {
    let v;
    try { v = src ? src[name] : name === 'APPDATA' || name === 'LOCALAPPDATA' ? process.env[name] : os.tmpdir(); } catch {}
    if (typeof v === 'string' && v.length <= MAX_WORD && path.isAbsolute(v) && C.isLocalPath(v)) out.set(name, C.lexical(v));
  }
  return out;
}

function valueOf(ref, st) {
  const cut = ref.indexOf(':'), scope = cut < 0 ? '' : ref.slice(0, cut).toLowerCase(), name = cut < 0 ? ref : ref.slice(cut + 1);
  const posix = st.mode === 'posix', env = scope === 'env', key = posix ? name : (env ? 'env:' : '') + name.toLowerCase();
  if (st.vars.has(key)) return st.vars.get(key);
  const upper = name.toUpperCase();
  if ((!posix && !env && upper !== 'HOME' && upper !== 'PWD') || (posix && !WIN && name !== upper)) return null;
  if (upper === 'PWD') return st.cwd ? [st.cwd] : null;
  if (upper === 'HOME' || upper === 'USERPROFILE') return st.home ? [st.home] : null;
  const folder = st.env.get(upper);
  return folder ? [folder] : null;
}

function homeLead(w, st) {
  const head = HOME_WORD.exec(w)?.[0] || '';
  if (!head || head[0] !== '$') return head;
  const ref = head.replace(/^\$\{?|\}$/g, '');
  if (st.mode === 'posix') return ref === 'HOME' && !st.vars.has('HOME') ? head : '';
  const key = /^env:/i.test(ref) ? 'env:' + ref.slice(4).toLowerCase() : ref.toLowerCase();
  return st.vars.has(key) ? '' : head;
}

function expanded(word, st) {
  if (!word || word.dyn || word.lit || !word.w.includes('$') || word.w.length > MAX_WORD) return [word];
  const head = homeLead(word.w, st), rest = word.w.slice(head.length);
  if (!rest.includes('$')) return [word];
  const posix = st.mode === 'posix', pattern = NAME_REF[posix ? 'posix' : 'powershell'];
  let texts = [head], at = 0;
  pattern.lastIndex = 0;
  for (let m; (m = pattern.exec(rest));) {
    const plain = rest.slice(at, m.index), end = m.index + m[0].length;
    if (plain.includes('$') || (!posix && !word.q && /^(?:\.[A-Za-z_]|\[)/.test(rest.slice(end)))) return [word];
    const values = valueOf(m[1] || m[2], st);
    if (!values) return [word];
    texts = texts.flatMap(t => values.map(v => t + plain + v)).slice(0, MAX_VALUES);
    at = end;
  }
  const tail = rest.slice(at);
  return tail.includes('$') ? [word] : texts.map(t => ({ w: t + tail, q: word.q, q0: word.q0, dyn: false, lit: false, call: word.call }));
}

function valuesOf(words, st) {
  const out = [];
  for (const word of words) {
    if (word.redir || word.dyn || !word.w) return null;
    const made = expanded(word, st);
    if (made.some(w => !w.lit && w.w.slice(homeLead(w.w, st).length).includes('$'))) return null;
    for (const w of made) out.push(w.w);
  }
  return out.length ? out.slice(0, MAX_VALUES) : null;
}

const isValueList = words => words.length > 0 && !words[0].call && words.every(w => !w.redir && (w.q0 || PS_NAME.test(w.w)));
const psVarKey = name => (/^env:/i.test(name) ? 'env:' + name.slice(4) : name.slice(name.indexOf(':') + 1));

function declares(words, st, piped) {
  const first = words[0];
  if (st.mode === 'posix') {
    if (first.w === 'for' && !first.q && words[1] && /^[A-Za-z_]\w*$/.test(words[1].w)) {
      const listed = words[2]?.w === 'in' && !words[2].q ? words.slice(3) : [];
      for (const w of listed) if (!w.q && /[*?[\]]/.test(w.w)) existing(w, st, 'read');
      setVar(st, words[1].w, listed.some(w => !w.q && /[*?[\]]/.test(w.w)) ? null : valuesOf(listed, st));
      return true;
    }
    let at = 0;
    if (DECLARE.has(first.w) && !first.q) { at = 1; while (at < words.length && isFlag(words[at])) at++; }
    const rest = words.slice(at);
    if (!rest.length || !rest.every(w => assigns(w) || (at > 0 && /^[A-Za-z_]\w*$/.test(w.w)))) return false;
    for (const w of rest) {
      const cut = w.w.indexOf('=');
      if (cut > 0) setVar(st, w.w.slice(0, cut), valuesOf([{ ...w, w: w.w.slice(cut + 1) }], st));
    }
    return true;
  }
  const named = !first.q && PS_NAME.exec(first.w);
  if (!named || !words[1] || words[1].q) return false;
  const key = psVarKey(named[1] || named[2]), rest = words.slice(2);
  if (words[1].w.toLowerCase() === 'in') { setVar(st, key, isValueList(rest) ? valuesOf(rest, st) : null); return true; }
  if (!/^[-+*\/]?=$/.test(words[1].w)) return false;
  if (words[1].w !== '=' || piped) { setVar(st, key, null); return piped && isValueList(rest); }
  if (isValueList(rest)) { setVar(st, key, valuesOf(rest, st)); return true; }
  if (rest[0] && !rest[0].q && rest[0].w.toLowerCase() === 'join-path') {
    const parts = rest.slice(1).filter(w => w.q0 || !isFlag(w)).map(w => valuesOf([w], st));
    const whole = parts.length > 1 && parts.every(p => p?.length === 1);
    setVar(st, key, whole ? [parts.map(p => p[0]).reduce((a, b) => a.replace(/[\\/]+$/, '') + path.sep + b.replace(/^[\\/]+/, ''))] : null);
    return whole;
  }
  return false;
}

function command(items, st, depth, piped) {
  if (items.every(i => !i.redir) && declares(items, st, piped)) return;
  let psAssignKey = null;
  if (st.mode === 'powershell' && items.length >= 2 && !items[0].redir && !items[1].redir && !items[0].q && !items[1].q) {
    const named = PS_NAME.exec(items[0].w);
    if (named && /^[-+*\/]?=$/.test(items[1].w)) { psAssignKey = psVarKey(named[1] || named[2]); items = items.slice(2); }
  }
  items = items.flatMap(i => (i.redir ? [i] : expanded(i, st)));
  if (psAssignKey !== null) setVar(st, psAssignKey, null);
  const words = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item.redir) { words.push(item); continue; }
    const target = items[i + 1];
    if (!target || target.redir) continue;
    i++;
    if (item.redir === 'write') certain(target, st, 'file', 'write');
    else if (item.redir === 'read') existing(target, st, 'read');
  }
  let at = 0;
  for (let turn = 0; turn < 8 && at < words.length; turn++) {
    const w = words[at];
    if (assigns(w)) { at++; continue; }
    if (w.w[0] === '$' && words[at + 1] && /^[-+]?=$/.test(words[at + 1].w)) { at += 2; continue; }
    const wrapper = nameOf(w);
    if (!WRAPPERS.has(wrapper) || w.q0) break;
    at++;
    while (at < words.length && (isFlag(words[at]) || /^\d+[smhd]?$/.test(words[at].w) || (wrapper === 'env' && assigns(words[at])))) at++;
  }
  if (at >= words.length) return;
  const rest = words.slice(at), head = rest[0];
  if (head.dyn || /[$`]/.test(head.w)) return;
  if (st.mode === 'powershell' && head.q0 && !head.call) {
    for (const w of rest.slice(0, MAX_LOOSE)) if (pathLike(w.w)) existing(w, st, 'unknown');
    return;
  }
  const name = nameOf(head);
  if (/[\\/]/.test(head.w)) {
    const target = locate(head, st);
    const near = !/^(?:[\\/~%]|[A-Za-z]:)/.test(head.w) || (!!st.root && C.isInside(st.root, target ? target.abs : ''));
    if (target && !target.glob && near && kindAt(target.abs, st) === 'file') add(st, target.abs, 'file', 'read');
  }
  if (TEXT.has(name)) return;
  if (CD.has(name)) return changeDir(rest, st);
  if (name === 'popd' || name === 'pop-location') { st.cwd = null; return; }
  if (SHELLS.has(name) && inner(rest, name, st, depth)) return;
  if (name === 'git') return git(rest, st);
  const sp = SPECS.get(name);
  if (sp) known(sp, rest, st); else other(rest, name, st);
}

function pipedValues(segment, st) {
  const assigned = segment.length > 2 && !segment[0].redir && !segment[1].redir && PS_NAME.test(segment[0].w) && segment[1].w === '=' && !segment[1].q;
  const list = assigned ? segment.slice(2) : segment;
  return isValueList(list) ? valuesOf(list, st) : null;
}

function read(text, mode, st, depth) {
  const nested = [], before = st.mode;
  st.mode = mode;
  let segment = [];
  for (const item of lex(text, mode, nested)) {
    if (!item.sep) { segment.push(item); continue; }
    const given = mode === 'powershell' && item.plain ? pipedValues(segment, st) : null;
    if (segment.length && !(given && isValueList(segment))) command(segment, st, depth, !!item.pipe);
    if (mode === 'powershell' && item.pipe) setVar(st, '_', given);
    segment = [];
  }
  if (segment.length) command(segment, st, depth, false);
  if (depth < MAX_DEPTH) {
    for (const inside of nested) { const keep = st.cwd, vars = st.vars; st.vars = new Map(vars); read(inside, mode, st, depth + 1); st.cwd = keep; st.vars = vars; }
  }
  st.mode = before;
}

function shellPaths(text, options) {
  try {
    const o = options && typeof options === 'object' ? options : {};
    if (typeof text !== 'string' || !text || typeof o.cwd !== 'string' || !C.isLocalPath(o.cwd)) return [];
    const st = {
      cwd: C.lexical(o.cwd), found: new Map(), real: new Map(), stats: 0,
      home: typeof o.home === 'string' ? o.home : C.HOME,
      root: typeof o.root === 'string' && C.isLocalPath(o.root) ? o.root : '',
      vars: new Map(), env: envFolders(o.env), mode: ''
    };
    const here = entry(st.cwd, st, 0);
    if (!here?.dir) return [];
    const mode = o.shell === 'posix' || o.shell === 'powershell' ? o.shell : WIN ? 'powershell' : 'posix';
    read(text.slice(0, MAX_COMMAND), mode, st, 0);
    return [...st.found.values()];
  } catch { return []; }
}

/** @param {unknown} value @param {string} [shell] */
function commandLine(value, shell) {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value) || !value.length || value.length > 64 || !value.every(p => typeof p === 'string')) return '';
  const posix = shell === 'posix' || (shell !== 'powershell' && !WIN);
  const parts = value.map(p => /^[A-Za-z0-9_.\/:=@%+-]+$/.test(p) ? p : "'" + p.replace(/'/g, posix ? "'\\''" : "''") + "'");
  if (!posix && parts[0].startsWith("'")) parts[0] = '& ' + parts[0];
  return parts.join(' ');
}

/** @param {unknown} command @param {any} root @param {string | null | undefined} cwd @param {{ shell?: string, home?: string }} [opts] */
function shellTouches(command, root, cwd, opts) {
  if (!root || !cwd) return [];
  const o = C.isObject(opts) ? opts : {};
  const line = commandLine(command, o.shell);
  const hits = shellPaths(line, { cwd, root: root.root, ...(o.shell && { shell: o.shell }), ...(o.home !== undefined && { home: o.home }) });
  return hits.flatMap(h => {
    const p = C.keptPath(root, cwd, h.path, o.home);
    return p == null ? [] : [{ kind: h.kind, op: h.op, path: p }];
  });
}

module.exports = { shellPaths, shellTouches, commandLine, onDisk, createDisk, MAX_TOUCHES, MAX_COMMAND };
