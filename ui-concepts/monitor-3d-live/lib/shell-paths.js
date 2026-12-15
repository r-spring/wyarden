// @ts-check
/* Wyarden 3D monitor: the files and folders a shell command names.
 *
 * A shell call's input is a line of text, and none of that text is kept (docs/monitor-3d/02-live-signals.md
 * section 13). This file reads it once, to find the words that name a file or a folder, so that a file an
 * agent reads, writes or removes through a shell shows in the scene like one it used through a file tool.
 *
 * A word is kept only when a file or folder of that name is on this machine's disk. The one exception is a
 * word the command leaves no doubt it writes to or removes (a redirect, touch, mkdir, rm, a copy's
 * destination): that one is kept when the folder it would be in is there. So an option's value, a message, a
 * branch name or a secret is never taken for a path: it would have to be the name of something that exists.
 * A word that holds a variable or a command substitution is skipped, because its value is not known here.
 * A path on another machine is never looked up, and neither is one behind a link that leaves this machine.
 *
 * What comes back are absolute paths. The caller writes each through contract.keptPath, as it does for a
 * file tool. This is a reading of the text, not a trace of the process: what a script or a program opens by
 * itself is not seen.
 */
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const contract = require('./contract.js');

const WIN = process.platform === 'win32';
const MAX_COMMAND = 16 * 1024;   // a longer command is a script pasted whole: only its start is read
const MAX_ITEMS = 600;           // words and operators read from one command
const MAX_WORD = 1024;
const MAX_ARGS = 24;             // words of one command that are looked up
const MAX_LOOSE = 8;             // the same, for a command this file has no table for
const MAX_STATS = 240;           // entries looked at on disk for one command
const MAX_TOUCHES = 12;          // files and folders one command is said to touch
const MAX_DEPTH = 3;             // a command inside a command: bash -c "...", $(...)
const MAX_HOPS = 8;              // links followed on the way to one entry
const RANK = { unknown: 0, search: 1, read: 1, write: 2 };

const set = text => new Set(text.split(' '));
/* Words in front of the command they run. */
const WRAPPERS = set('sudo doas env time nohup command exec builtin xargs nice timeout do then else elif if while until !');
/* Commands whose words are text, not paths. A redirect after one still counts. */
const TEXT = set('echo printf write-output write-host write-error write-warning write-verbose export set unset alias sleep start-sleep exit return basename dirname');
const CD = set('cd chdir pushd set-location sl push-location');
const SHELLS = new Map([['bash', 'posix'], ['sh', 'posix'], ['zsh', 'posix'], ['dash', 'posix'], ['ksh', 'posix'],
  ['pwsh', 'powershell'], ['powershell', 'powershell'], ['cmd', 'powershell']]);
const INTERPRETERS = set('node nodejs deno bun python python3 py ruby perl php tsx ts-node');
/* An interpreter's options whose value is code or a module's name. */
const CODE_FLAGS = set('-e -c -p -m -r --eval --print --require');

/* What a command does to the paths it is given.
 *   op       what it does to a file: read or write
 *   dir      what it does to a folder, when that differs ("search" for grep and find)
 *   pattern  its first plain word is what to look for, not where
 *   certain  it writes or removes what it names, so the entry need not be there (its folder must be)
 *   kind     what a named entry that is not there would be
 *   dest     its last plain word is where the others go
 *   max      how many of its plain words are paths
 *   values   its options that take a value
 */
const SPECS = new Map();
const spec = (names, s) => { for (const name of names.split(' ')) SPECS.set(name, s); };
spec('cat bat less more head tail wc file stat type get-content gc get-item gi test-path resolve-path get-filehash sort uniq cut diff cmp ' +
  'md5sum sha1sum sha256sum strings xxd hexdump od nl tac source . import-csv get-acl code open xdg-open start invoke-item ii ' +
  'ls ll dir tree du get-childitem gci test [ [[', { op: 'read' });
spec('find fd', { op: 'read', dir: 'search' });
spec('grep egrep fgrep rg ag ack awk gawk jq yq findstr select-string sls', { op: 'read', dir: 'search', pattern: true });
spec('sed', { op: 'read', dir: 'search', pattern: true, inPlace: true });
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

/* Options, lower case. PowerShell's take their value as the next word, or after a colon. */
const PATH_PARAMS = set('-path -literalpath -filepath -pspath -inputfile');
const DEST_PARAMS = set('-destination -outfile -destinationpath');
/* Where a command this file has no table for says its output goes. */
const OUT_FLAGS = set('-o --output --out --outfile --out-file --output-file');
/* Options whose value is not a path, and PowerShell's operators, whose right side is not one either. */
const VALUE_PARAMS = set('-pattern -value -filter -include -exclude -encoding -itemtype -type -name -first -last -tail -head -totalcount -skip ' +
  '-depth -property -expandproperty -erroraction -ea -delimiter -variable -argumentlist -args -uri -method -headers -body -contenttype ' +
  '-credential -replace -match -notmatch -eq -ne -like -notlike -gt -lt -ge -le -join -split -and -or -in -notin -contains -is -as');
const GIT_WRITE = set('checkout restore clean apply stash reset revert rm mv');
const GIT_READ = set('add diff log show blame status grep ls-files commit cat-file');
const GIT_SPEC = { values: set('-m --message -b --author --date --grep --since --until --format --pretty') };

const HOME_WORD = /^(?:~|\$HOME|\$\{HOME\}|\$env:USERPROFILE|\$env:HOME|\$\{env:USERPROFILE\}|%USERPROFILE%|%HOME%)(?=$|[\\/])/i;
const DEVICE = /^(?:nul|con|prn|aux|com\d|lpt\d)(?:\..*)?$/i;
/* Where one command ends: SEP, or a pipe. PIPE has a command's own words on its left; BARE_PIPE has a block or a bracket. */
const SEP = Object.freeze({ sep: true });
const PIPE = Object.freeze({ sep: true, pipe: true, plain: true });
const BARE_PIPE = Object.freeze({ sep: true, pipe: true });

/* Names a command may give a value, and how many values one may have (a list, a loop). */
const MAX_VARS = 64;
const MAX_VALUES = 12;
/* Words in front of an assignment: `export NAME=value`. */
const DECLARE = set('export local declare typeset readonly');
/* The folders the environment names besides the home folder. Their values are this process's own: it runs for the
   same account, so they are the same folders. No other name of the environment is ever looked up. */
const ENV_FOLDERS = ['TEMP', 'TMP', 'TMPDIR', 'APPDATA', 'LOCALAPPDATA'];
const NAME_REF = { posix: /\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))/g, powershell: /\$(?:\{((?:[A-Za-z]+:)?[A-Za-z_]\w*)\}|((?:[A-Za-z]+:)?[A-Za-z_]\w*))/g };
/* `$name`, `$env:NAME`, `$script:name`: a PowerShell name standing by itself. */
const PS_NAME = /^\$(?:\{((?:[A-Za-z]+:)?[A-Za-z_]\w*)\}|((?:[A-Za-z]+:)?[A-Za-z_]\w*))$/;

/* ---------- reading the text ---------- */

/** `<<WORD`, `<<-WORD`, `<<'WORD'`: the start of a here-document, and the word that ends it. */
const HEREDOC = /^<<-?[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|\\?([^\s;&|<>()'"]+))/;

/**
 * The index of the bracket that closes the one at `at`, or the text's length when none does. Brackets in quotes and
 * in a here-document do not count: `git commit -m "$(cat <<'EOF' ... EOF)"` holds a message, and a message holds anything.
 */
function closing(text, at, posix = true) {
  const marks = [];
  let depth = 0;
  for (let j = at; j < text.length; j++) {
    const c = text[j];
    if (c === "'") {
      for (j++; j < text.length; j++) {
        if (text[j] !== "'") continue;
        if (!posix && text[j + 1] === "'") { j++; continue; }
        break;
      }
      if (j >= text.length) break;
    } else if (c === '"') {
      for (j++; j < text.length; j++) {
        if (text[j] === '"') { if (!posix && text[j + 1] === '"') { j++; continue; } break; }
        if (posix && text[j] === '\\') j++;
        else if (!posix && text[j] === '`') j++;
      }
      if (j >= text.length) break;
    } else if (posix && c === '\\') { j++; }
    else if (!posix && c === '`') { j++; }
    else if (c === '<' && text[j + 1] === '<' && text[j + 2] !== '<') {
      const m = HEREDOC.exec(text.slice(j, j + 200));
      if (m) { marks.push(m[1] ?? m[2] ?? m[3]); j += m[0].length - 1; }
    }
    else if (c === '\n' && marks.length) j = afterHeredocs(text, j + 1, marks) - 1;
    else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return j;
  }
  return text.length;
}

/** Where the text goes on after the here-documents that start at `from`: their lines are text, not commands. */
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

/**
 * The command's words, its redirects ({redir}) and the places one command ends and the next begins (SEP, or a pipe).
 * A word is {w, q, q0, dyn, lit}: its text with the quotes taken off, whether any of it was quoted, whether it began
 * quoted, whether part of it is worked out when the command runs, and whether it holds a "$" that is only a
 * character (in single quotes, or escaped). The text of a `$(...)` goes to `nested`.
 * `mode` is "posix" (a backslash escapes) or "powershell" (a backslash is a separator, a comma parts two words).
 */
function lex(text, mode, nested) {
  const posix = mode === 'posix', n = text.length;
  const out = [], heredocs = [], brackets = [];
  /** @type {{ w: string, q: boolean, q0: boolean, dyn: boolean, lit: boolean, call: boolean } | null} */
  let word = null;
  let braces = 0, i = 0, called = false;
  // `call`: PowerShell's `&` stands in front of it, so a quoted text there is a program to run.
  const open = () => {
    if (!word) { word = { w: '', q: false, q0: false, dyn: false, lit: false, call: called }; called = false; }
    return word;
  };
  const quoted = () => { const fresh = !word, w = open(); w.q = true; if (fresh) w.q0 = true; return w; };
  const close = () => { if (word) { out.push(word); word = null; braces = 0; } };
  const sep = () => { close(); if (out.length && !out[out.length - 1].sep) out.push(SEP); };
  /* A pipe says what the next command is given: the words on its left, when they are still the last thing read. */
  const pipe = () => {
    close();
    if (!out.length) return;
    if (out[out.length - 1].sep) out[out.length - 1] = BARE_PIPE; else out.push(PIPE);
  };
  /* `2>` and `*>` name a stream, not a word. */
  const stream = () => { if (word && !word.q && /^(?:\d+|\*)$/.test(word.w)) word = null; close(); };
  const redirect = kind => { stream(); out.push({ redir: kind }); };

  while (i < n && out.length < MAX_ITEMS) {
    const c = text[i], d = text[i + 1];
    if (c === '\n' || c === '\r') {
      sep(); i++;
      if (c === '\n' && heredocs.length) i = afterHeredocs(text, i, heredocs);
      continue;
    }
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
          if (text[i] === '$' || text[i] === '`') w.dyn = true;       // a literal "$": not a variable, and not worth a guess
          else if (text[i] !== '\n') w.w += text[i];
          continue;
        }
        if (e === '`') {
          w.dyn = true;
          if (!posix) { i++; continue; }
          let end = i + 1;
          while (end < n && text[end] !== '`') { if (text[end] === '\\') end++; end++; }
          if (end < n) { nested.push(text.slice(i + 1, end)); i = end; }
          else i = n;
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
      const end = text.indexOf('\n' + d + '@', i + 2);                 // a PowerShell here-string: its lines are text
      open().dyn = true;
      i = end < 0 ? n : end + 3;
      continue;
    }
    if (c === '|') { if (d === '|') sep(); else pipe(); i += d === '|' || d === '&' ? 2 : 1; continue; }
    if (c === ';') { sep(); i++; continue; }
    if (c === '&') {
      if (d === '>') { redirect('write'); i += text[i + 2] === '>' ? 3 : 2; continue; }
      sep(); called = !posix && d !== '&'; i += d === '&' ? 2 : 1; continue;
    }
    // PowerShell's `@( ... )` is a list: its items are words of the command it stands in, not a command of their own.
    if (c === '@' && d === '(' && !posix && !word) { brackets.push(true); i += 2; continue; }
    if (c === '(') { brackets.push(false); sep(); i++; continue; }
    if (c === ')') { if (brackets.pop()) close(); else sep(); i++; continue; }
    if (c === '{') {
      if (!word && d === '}') { open().dyn = true; i += 2; continue; }  // the placeholder of xargs and find
      if (word) { word.w += c; braces++; } else sep();
      i++; continue;
    }
    if (c === '}') {
      if (word && braces > 0) { word.w += c; braces--; } else sep();
      i++; continue;
    }
    if (c === '<') {
      if (d === '#') { const end = text.indexOf('#>', i + 2); close(); i = end < 0 ? n : end + 2; continue; }
      if (d === '<') {
        if (text[i + 2] === '<') { redirect('text'); i += 3; continue; }
        stream();
        i += 2;
        if (text[i] === '-') i++;
        while (text[i] === ' ' || text[i] === '\t') i++;
        let mark = '';
        const quote = text[i] === "'" || text[i] === '"' ? text[i] : '';
        if (quote) { const end = text.indexOf(quote, i + 1); mark = text.slice(i + 1, end < 0 ? n : end); i = end < 0 ? n : end + 1; }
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
      if (text[i] === '&' && /[\d-]/.test(text[i + 1] || '')) {          // 2>&1: one stream into another, no file
        i++;
        while (i < n && /[\d-]/.test(text[i])) i++;
        stream();
        continue;
      }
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

/* ---------- what is on disk ---------- */

/**
 * What is at `p`, an absolute path of this machine: {at, dir, file}, or null when nothing is there. Each folder on
 * the way is looked at before it is entered. A link is read first and followed only to a place on this machine
 * (as lib/actions.js localReal does), so a path through a link to another machine is never opened.
 */
function entry(p, st, hop) {
  if (st.real.has(p)) return st.real.get(p);
  let found = null;
  try {
    const parent = path.dirname(p);
    let at = p;
    if (parent !== p) {
      const up = entry(parent, st, hop);
      at = up && up.dir ? path.join(up.at, path.basename(p)) : '';
    }
    if (at && st.stats++ < MAX_STATS) {
      const stat = fs.lstatSync(at);
      if (stat.isSymbolicLink()) {
        const link = fs.readlinkSync(at).replace(/^\\\\\?\\(?=[a-z]:\\)/i, '');
        const to = contract.lexical(path.resolve(path.dirname(at), link));
        found = hop < MAX_HOPS && contract.isLocalPath(to) ? entry(to, st, hop + 1) : null;
      } else found = { at, dir: stat.isDirectory(), file: stat.isFile() };
    }
  } catch { found = null; }
  st.real.set(p, found);
  return found;
}
const kindAt = (abs, st) => { const e = entry(abs, st, 0); return !e ? null : e.dir ? 'dir' : e.file ? 'file' : null; };
/**
 * A reader of this machine's disk for one call's arguments: `kind(abs)` says what an absolute path names, "file",
 * "dir", or null for nothing (or for a path that is not this machine's). It looks at MAX_STATS entries at most,
 * follows a link only to a place on this machine, and never throws.
 */
function createDisk() {
  const st = { real: new Map(), stats: 0 };
  return {
    kind(abs) {
      try { return typeof abs === 'string' && contract.isLocalPath(abs) ? kindAt(contract.lexical(abs), st) : null; } catch { return null; }
    }
  };
}
/** What one absolute path names on this machine's disk: "file", "dir" or null. */
const onDisk = abs => createDisk().kind(abs);
/** Is the folder `abs` would be in there? `climb` folders above it may be missing too (mkdir -p). */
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

/* ---------- from a word to a path ---------- */

/** The word with a leading home folder written out, or null when it names one that is not known here. */
function fromHome(p, home, allowSelf = false, st = null) {
  const head = st ? homeLead(p, st) : ((HOME_WORD.exec(p) || [''])[0]);
  if (!head) return p[0] === '~' ? null : p;                               // ~name is another account's folder
  const rest = p.slice(head.length).replace(/^[\\/]+/, '');
  if (!home) return null;
  if (!rest) return allowSelf ? home : null;                            // the home folder itself is not worth a node unless changing dir
  return path.join(home, rest);
}

/** The absolute path a word stands for, from the folder `base`; null when it is not a path of this machine. */
function toAbs(p, base, dots) {
  if (contract.isNetworkPath(p)) return null;
  if (WIN) {
    const drive = /^\/(?:mnt\/)?([A-Za-z])\/(.+)$/.exec(p);              // Git Bash and WSL write a drive as a folder
    if (drive) p = drive[1].toUpperCase() + ':\\' + drive[2];
    else if (/^[\\/]/.test(p)) return null;                              // another system's path, or a share
    if (/^[A-Za-z]:/.test(p) ? (!/^[A-Za-z]:[\\/]/.test(p) || p.indexOf(':', 2) >= 0) : p.includes(':')) return null;
  } else if (p.includes(':') || p.includes('\\')) return null;
  if (p === '-' || (!dots && /^\.{1,2}[\\/]*$/.test(p))) return null;   // the folder itself, or the one above it
  const abs = path.isAbsolute(p) ? p : base ? path.join(base, p) : '';
  if (!abs) return null;
  const lex = contract.lexical(abs);
  if (WIN) {
    if (DEVICE.test(lex.split('\\').pop() || '')) return null;
  } else if (/^\/(?:dev|proc|sys)(?:\/|$)/.test(lex)) return null;
  return contract.isLocalPath(lex) ? lex : null;
}

/**
 * Where a word points: {abs, glob}, or null when it cannot name a file here. `glob` says the word held a
 * pattern, and `abs` is then the folder the pattern is in.
 */
function locate(word, st, base, dots) {
  if (!word || word.dyn) return null;
  let p = word.w;
  if (!p || p.length > MAX_WORD || /[\0-\x1f\x7f]/.test(p) || /^-?\d+(?:\.\d+)?$/.test(p)) return null;
  p = fromHome(p, st.home, !!dots, st);
  if (p === null || /[$`<>|"']/.test(p) || /%[A-Za-z_]\w*%/.test(p) || p.includes('://')) return null;
  const from = base === undefined ? st.cwd : base;
  const star = p.search(/[*?[\]{}]/);
  if (star < 0) { const abs = toAbs(p, from, dots); return abs ? { abs, glob: false } : null; }
  if (word.q) {                                                         // in quotes it may be the name itself: app/[id]/page.js
    const whole = toAbs(p, from, dots);
    if (whole && kindAt(whole, st)) return { abs: whole, glob: false };
  }
  const lead = p.slice(0, star), cut = Math.max(lead.lastIndexOf('/'), lead.lastIndexOf('\\'));
  if (cut < 1) return null;
  const abs = toAbs(lead.slice(0, cut), from, dots);
  return abs ? { abs, glob: true } : null;
}

function add(st, abs, kind, op) {
  const key = WIN ? abs.toLowerCase() : abs;
  const had = st.found.get(key);
  if (had) { if (RANK[op] > RANK[had.op]) had.op = op; return had; }
  if (st.found.size >= MAX_TOUCHES) return null;
  const touch = { path: abs, kind, op };
  st.found.set(key, touch);
  return touch;
}

/** A word that counts only when what it names is there. */
function existing(word, st, op, dirOp) {
  const target = locate(word, st);
  if (!target) return null;
  const kind = kindAt(target.abs, st);
  if (!kind || (target.glob && kind !== 'dir')) return null;
  if (kind === 'file' || op !== 'read') return add(st, target.abs, kind, op);
  return add(st, target.abs, kind, target.glob ? 'search' : dirOp || op);
}

/** A word the command writes to or removes: it counts when it is there, or when its folder is. */
function certain(word, st, guess, op) {
  const target = locate(word, st);
  if (!target) return null;
  let kind = kindAt(target.abs, st);
  if (target.glob && kind !== 'dir') return null;
  if (!kind) {
    if (!hasFolder(target.abs, st, guess === 'dir' ? 3 : 1)) return null;
    kind = guess;
  }
  return add(st, target.abs, kind, op);
}

/** Where a copy or a move goes. Into a folder that is there, each file keeps its name. */
function destination(word, done, st, rename) {
  const beside = rename && done.length === 1 && !/[\\/]/.test(word.w) ? path.dirname(done[0].path) : undefined;
  const target = locate(word, st, beside);
  if (!target || target.glob) return;
  const kind = kindAt(target.abs, st);
  if (kind === 'dir' && done.length) {
    for (const source of done) {
      if (source.kind === 'file') add(st, path.join(target.abs, path.basename(source.path)), 'file', 'write');
      else add(st, target.abs, 'dir', 'write');
    }
    return;
  }
  if (!kind && !hasFolder(target.abs, st, 1)) return;
  add(st, target.abs, kind || (done.some(source => source.kind === 'dir') ? 'dir' : 'file'), 'write');
}

/* ---------- from a command to its paths ---------- */

const isFlag = word => !word.q0 && word.w.length > 1 && (word.w[0] === '-' || (WIN && /^\/[A-Za-z?]{1,2}$/.test(word.w)));
/** A program's name as the tables have it: no folder, lower case, no .exe. */
const nameOf = word => word.w.split(/[\\/]/).pop().toLowerCase().replace(/\.(?:exe|cmd|bat|com)$/, '');
/** A word that looks like a path by itself: it has a separator or an extension, or is a dot file. */
const pathLike = p => !p.includes('=') && (/[\\/]/.test(p) || /\.[A-Za-z0-9_-]{1,10}$/.test(p) || /^\.[A-Za-z]/.test(p));
const assigns = word => !word.q0 && /^[A-Za-z_]\w*=/.test(word.w);

/** A command's words sorted: plain ones, the values of path options, of destination options, and the options seen. */
function readArgs(words, from, sp, more) {
  const a = { pos: [], named: [], dests: [], renames: [], inline: [], flags: new Map() };
  let options = true;
  for (let i = from; i < words.length; i++) {
    const word = words[i];
    if (!options || !isFlag(word)) { a.pos.push(word); continue; }
    if (word.w === '--') { options = false; continue; }
    let flag = word.w.toLowerCase(), inline = null;
    const cut = flag.startsWith('--') ? flag.indexOf('=') : /^-[a-z]+:./.test(flag) ? flag.indexOf(':') : -1;
    if (cut > 0) { inline = Object.assign({}, word, { w: word.w.slice(cut + 1) }); flag = flag.slice(0, cut); }
    const value = () => inline || (i + 1 < words.length ? words[++i] : null);
    let v;
    if (PATH_PARAMS.has(flag)) { if ((v = value())) a.named.push(v); }
    else if (DEST_PARAMS.has(flag) || (!sp && OUT_FLAGS.has(flag))) { if ((v = value())) a.dests.push(v); }
    else if (flag === '-newname') { if ((v = value())) a.renames.push(v); }
    else if (VALUE_PARAMS.has(flag) || (sp && sp.values && sp.values.has(flag)) || (more && more.has(flag))) { v = value(); a.flags.set(flag, v ? v.w : ''); }
    else { a.flags.set(flag, true); if (inline) a.inline.push(inline); }
  }
  return a;
}

/** A command this file has a table for. */
function known(sp, rest, st) {
  const a = readArgs(rest, 1, sp), flags = [...a.flags.keys()];
  let pos = a.pos;
  if (sp.pattern && !['-e', '--regexp', '-f', '--file', '-pattern'].some(f => a.flags.has(f))) pos = pos.slice(1);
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

/** A command with no table: only a word that looks like a path by itself is looked up. */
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
      const target = locate(rest[++i], st, cwd, true);
      cwd = target && !target.glob && kindAt(target.abs, st) === 'dir' ? target.abs : null;
    } else if (rest[i].w === '-c') i++;
    else if (!isFlag(rest[i])) break;
  }
  const sub = rest[i] ? rest[i].w.toLowerCase() : '';
  const op = GIT_WRITE.has(sub) ? 'write' : GIT_READ.has(sub) ? 'read' : 'unknown';
  const a = readArgs(rest, i + 1, GIT_SPEC);
  const keep = st.cwd;
  st.cwd = cwd;
  let looked = 0;
  for (const word of a.pos) {
    if (looked >= MAX_LOOSE) break;
    if (!pathLike(word.w)) continue;                                      // a branch or a commit has neither separator nor extension, mostly
    looked++;
    if (sub === 'rm' || sub === 'mv') certain(word, st, 'file', 'write'); else existing(word, st, op);
  }
  st.cwd = keep;
}

function changeDir(rest, st) {
  const a = readArgs(rest, 1, null);
  const raw = a.named[0] || a.pos[0];
  if (!raw && st.mode === 'posix' && st.home && kindAt(st.home, st) === 'dir') { st.cwd = contract.lexical(st.home); return; }
  const target = locate(raw, st, undefined, true);
  // A folder that cannot be worked out leaves the words after it with nothing to be relative to.
  st.cwd = target && !target.glob && kindAt(target.abs, st) === 'dir' ? target.abs : null;
}

/** `bash -c "..."`, `pwsh -Command ...`, `cmd /c ...`: the command inside is read as one. */
function inner(rest, name, st, depth) {
  const mode = SHELLS.get(name);
  for (let i = 1; i < rest.length; i++) {
    if (rest[i].q0) continue;
    const f = rest[i].w.toLowerCase();
    const runs = name === 'cmd' ? f === '/c' || f === '/k' : mode === 'posix' ? /^-[a-z]{0,2}c$/.test(f) : f === '-c' || f === '-command';
    if (!runs) continue;
    const script = mode === 'posix' ? (rest[i + 1] ? rest[i + 1].w : '') : rest.slice(i + 1).map(word => word.w).join(' ');
    // Another shell: it starts where this one stands, with none of this one's names.
    if (script && depth < MAX_DEPTH) { const keep = st.cwd, vars = st.vars; st.vars = new Map(); read(script, mode, st, depth + 1); st.cwd = keep; st.vars = vars; }
    return true;
  }
  return false;
}

/* ---------- what a name stands for ---------- */

/* A command may hold a path in a name: `OUT=build/o.txt; cat "$OUT"`, `$p = Join-Path $dir 'a.txt'`,
   `for f in a b; do cat "$f"; done`, `'a', 'b' | ForEach-Object { Get-Content "src/$_" }`. The name is given its
   value only when the command says the value in plain text; a value that is worked out when the command runs is
   not known here, and a word that uses it stays unread, as before. A value is used for one thing: to make the word
   it stands in, which is then a path only under the same rule as any other word. */

function setVar(st, name, values) {
  const key = st.mode === 'posix' ? name : name.toLowerCase();
  st.vars.delete(key);
  if (st.vars.size >= MAX_VARS) st.vars.delete(st.vars.keys().next().value);
  // null: the name was given a value that is not known here, so the environment's does not show through.
  st.vars.set(key, Array.isArray(values) && values.length && values.every(v => typeof v === 'string' && v) ? values.slice(0, MAX_VALUES) : null);
}

/** The folders the environment names, by name in capitals. `given` is for tests; else this process's own, and the temporary folder. */
function envFolders(given) {
  const out = new Map();
  const source = given && typeof given === 'object' ? given : null;
  for (const name of ENV_FOLDERS) {
    let value;
    try { value = source ? source[name] : name === 'APPDATA' || name === 'LOCALAPPDATA' ? process.env[name] : os.tmpdir(); } catch { value = undefined; }
    if (typeof value === 'string' && value.length <= MAX_WORD && path.isAbsolute(value) && contract.isLocalPath(value)) out.set(name, contract.lexical(value));
  }
  return out;
}

/** The values a name has where it is used, or null when they are not known. `ref` is the name as written, scope and all. */
function valueOf(ref, st) {
  const cut = ref.indexOf(':'), scope = cut < 0 ? '' : ref.slice(0, cut).toLowerCase(), name = cut < 0 ? ref : ref.slice(cut + 1);
  const posix = st.mode === 'posix', env = scope === 'env';
  const key = posix ? name : (env ? 'env:' : '') + name.toLowerCase();
  if (st.vars.has(key)) return st.vars.get(key);
  const upper = name.toUpperCase();
  // PowerShell keeps its own names apart from the environment's, but for the two it sets itself.
  if (!posix && !env && upper !== 'HOME' && upper !== 'PWD') return null;
  if (posix && !WIN && name !== upper) return null;                      // the environment's names are spelt one way there
  if (upper === 'PWD') return st.cwd ? [st.cwd] : null;
  if (upper === 'HOME' || upper === 'USERPROFILE') return st.home ? [st.home] : null;
  const folder = st.env.get(upper);
  return folder ? [folder] : null;
}

/**
 * A word with the names in it written out: one word for each value, or the word itself, untouched, when it holds
 * no name or one that is not known. A home folder at its start is left as written: fromHome reads it.
 */
function homeLead(w, st) {
  const lead = HOME_WORD.exec(w);
  if (!lead) return '';
  const head = lead[0];
  if (head[0] !== '$') return head;
  const ref = head.replace(/^\$\{?|\}$/g, '');
  const posix = st.mode === 'posix';
  if (posix) {
    if (ref !== 'HOME' || st.vars.has('HOME')) return '';
  } else {
    const key = /^env:/i.test(ref) ? 'env:' + ref.slice(4).toLowerCase() : ref.toLowerCase();
    if (st.vars.has(key)) return '';
  }
  return head;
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
    // Outside quotes PowerShell reads `$file.Name` and `$list[0]` as part of the name: a value worked out when it runs.
    if (plain.includes('$') || (!posix && !word.q && /^(?:\.[A-Za-z_]|\[)/.test(rest.slice(end)))) return [word];
    const values = valueOf(m[1] || m[2], st);
    if (!values) return [word];
    texts = texts.flatMap(text => values.map(value => text + plain + value)).slice(0, MAX_VALUES);
    at = end;
  }
  const tail = rest.slice(at);
  if (tail.includes('$')) return [word];
  return texts.map(text => ({ w: text + tail, q: word.q, q0: word.q0, dyn: false, lit: false, call: word.call }));
}

/** The values a list of words gives, when each word is plain text or a name that is known; else null. */
function valuesOf(words, st) {
  const out = [];
  for (const word of words) {
    if (word.redir || word.dyn || !word.w) return null;
    const made = expanded(word, st);
    // Still holding a name: its value is not known. A home folder at the start is not one of those.
    if (made.some(w => !w.lit && w.w.slice(homeLead(w.w, st).length).includes('$'))) return null;
    for (const w of made) out.push(w.w);
  }
  return out.length ? out.slice(0, MAX_VALUES) : null;
}

/** PowerShell: are these words a value, or a list of them, and not a command? Each is a quoted text or a name by itself. */
const isValueList = words => words.length > 0 && !words[0].call && words.every(word => !word.redir && (word.q0 || PS_NAME.test(word.w)));

/**
 * A statement that only gives a name its value: `NAME=value`, `export NAME=value`, `for NAME in a b`,
 * `$name = 'value'`, `$name = 'a', 'b'`, `$name = Join-Path a b`, `foreach ($name in 'a', 'b')`. True when the words
 * were one, so there is no command in them to read. `piped` says a pipe follows: the name then takes what the pipe gives.
 */
function declares(words, st, piped) {
  const first = words[0];
  if (st.mode === 'posix') {
    if (first.w === 'for' && !first.q && words[1] && /^[A-Za-z_]\w*$/.test(words[1].w)) {
      const listed = words[2] && words[2].w === 'in' && !words[2].q ? words.slice(3) : [];
      // A pattern in the list is a search of its folder; the files it finds are not known here.
      for (const word of listed) if (!word.q && /[*?[\]]/.test(word.w)) existing(word, st, 'read');
      setVar(st, words[1].w, listed.some(word => !word.q && /[*?[\]]/.test(word.w)) ? null : valuesOf(listed, st));
      return true;
    }
    let at = 0;
    if (DECLARE.has(first.w) && !first.q) { at = 1; while (at < words.length && isFlag(words[at])) at++; }
    const rest = words.slice(at);
    if (!rest.length || !rest.every(word => assigns(word) || (at > 0 && /^[A-Za-z_]\w*$/.test(word.w)))) return false;
    for (const word of rest) {
      const cut = word.w.indexOf('=');
      if (cut > 0) setVar(st, word.w.slice(0, cut), valuesOf([Object.assign({}, word, { w: word.w.slice(cut + 1) })], st));
    }
    return true;
  }
  const named = !first.q && PS_NAME.exec(first.w);
  if (!named || !words[1] || words[1].q) return false;
  const name = named[1] || named[2], key = /^env:/i.test(name) ? 'env:' + name.slice(4) : name.slice(name.indexOf(':') + 1);
  const rest = words.slice(2);
  if (words[1].w.toLowerCase() === 'in') { setVar(st, key, isValueList(rest) ? valuesOf(rest, st) : null); return true; }
  if (!/^[-+*\/]?=$/.test(words[1].w)) return false;
  if (words[1].w !== '=' || piped) { setVar(st, key, null); return piped && isValueList(rest); }
  if (isValueList(rest)) { setVar(st, key, valuesOf(rest, st)); return true; }
  if (rest[0] && !rest[0].q && rest[0].w.toLowerCase() === 'join-path') {
    // `Join-Path a b`, with or without its parameters' names: the parts in the order they are written.
    const parts = rest.slice(1).filter(word => word.q0 || !isFlag(word)).map(word => valuesOf([word], st));
    const whole = parts.length > 1 && parts.every(part => part && part.length === 1);
    setVar(st, key, whole ? [parts.map(part => part[0]).reduce((a, b) => a.replace(/[\\/]+$/, '') + path.sep + b.replace(/^[\\/]+/, ''))] : null);
    return whole;
  }
  return false;
}

/** One command: its redirects, then its words by what the command is. */
function command(items, st, depth, piped) {
  if (items.every(item => !item.redir) && declares(items, st, piped)) return;
  // Detect PowerShell `$var = <command>` before expanding so RHS sees the previous value of `$var` and LHS is not expanded.
  let psAssignKey = null;
  if (st.mode === 'powershell' && items.length >= 2 && !items[0].redir && !items[1].redir && !items[0].q && !items[1].q) {
    const named = PS_NAME.exec(items[0].w);
    if (named && /^[-+*\/]?=$/.test(items[1].w)) {
      const name = named[1] || named[2];
      psAssignKey = /^env:/i.test(name) ? 'env:' + name.slice(4) : name.slice(name.indexOf(':') + 1);
      items = items.slice(2);
    }
  }
  items = items.flatMap(item => (item.redir ? [item] : expanded(item, st)));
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
    const word = words[at];
    if (assigns(word)) { at++; continue; }                                               // NAME=value before a command
    if (word.w[0] === '$' && words[at + 1] && /^[-+]?=$/.test(words[at + 1].w)) { at += 2; continue; }   // $name = command
    const wrapper = nameOf(word);
    if (!WRAPPERS.has(wrapper) || word.q0) break;
    at++;
    while (at < words.length && (isFlag(words[at]) || /^\d+[smhd]?$/.test(words[at].w) || (wrapper === 'env' && assigns(words[at])))) at++;
  }
  if (at >= words.length) return;
  const rest = words.slice(at), head = rest[0];
  if (head.dyn || /[$`]/.test(head.w)) return;                                           // a command whose name is not known here
  if (st.mode === 'powershell' && head.q0 && !head.call) {
    // PowerShell runs a quoted text only after `&`: by itself it is a value, or a list of them. Each is looked up like a loose word.
    for (const word of rest.slice(0, MAX_LOOSE)) if (pathLike(word.w)) existing(word, st, 'unknown');
    return;
  }
  const name = nameOf(head);
  if (/[\\/]/.test(head.w)) {
    // The program is a file itself. It is kept when it is the project's: named from where the command runs, or inside the root.
    const target = locate(head, st);
    const near = !/^(?:[\\/~%]|[A-Za-z]:)/.test(head.w) || (!!st.root && contract.isInside(st.root, target ? target.abs : ''));
    if (target && !target.glob && near && kindAt(target.abs, st) === 'file') add(st, target.abs, 'file', 'read');
  }
  if (TEXT.has(name)) return;
  if (CD.has(name)) { changeDir(rest, st); return; }
  if (name === 'popd' || name === 'pop-location') { st.cwd = null; return; }
  if (SHELLS.has(name) && inner(rest, name, st, depth)) return;
  if (name === 'git') { git(rest, st); return; }
  const sp = SPECS.get(name);
  if (sp) known(sp, rest, st); else other(rest, name, st);
}

function read(text, mode, st, depth) {
  const nested = [], before = st.mode;
  st.mode = mode;
  let segment = [];
  for (const item of lex(text, mode, nested)) {
    if (!item.sep) { segment.push(item); continue; }
    // What a PowerShell pipe hands on as `$_`: the list on its left when that is plain text, else something not known here.
    const given = mode === 'powershell' && item.plain ? pipedValues(segment, st) : null;
    if (segment.length && !(given && isValueList(segment))) command(segment, st, depth, !!item.pipe);
    if (mode === 'powershell' && item.pipe) setVar(st, '_', given);
    segment = [];
  }
  if (segment.length) command(segment, st, depth, false);
  if (depth < MAX_DEPTH) {
    // A `$(...)` runs in a shell of its own: it sees the names, and what it sets stays inside it.
    for (const inside of nested) { const keep = st.cwd, vars = st.vars; st.vars = new Map(vars); read(inside, mode, st, depth + 1); st.cwd = keep; st.vars = vars; }
  }
  st.mode = before;
}

/** The values the words left of a pipe are, when they are a list of plain texts, with or without `$name =` in front. */
function pipedValues(segment, st) {
  const assigned = segment.length > 2 && !segment[0].redir && !segment[1].redir && PS_NAME.test(segment[0].w) && segment[1].w === '=' && !segment[1].q;
  const list = assigned ? segment.slice(2) : segment;
  return isValueList(list) ? valuesOf(list, st) : null;
}

/**
 * The files and folders a shell command names: [{ path, kind, op }], with `path` absolute, `kind` "file" or
 * "dir", and `op` "read", "write", "search" or "unknown". At most MAX_TOUCHES of them. Never throws.
 *   options.cwd    the folder the command runs in; it must be a folder of this machine, or nothing is found
 *   options.root   the session's root: a program named by its whole path is kept only when it is inside
 *   options.shell  "posix" or "powershell"; anything else is this system's usual one
 *   options.home   the home folder that "~" and "$HOME" stand for (tests)
 *   options.env    the folders the environment names, { TEMP: ... } (tests); else this process's own
 */
function shellPaths(text, options) {
  try {
    const o = options && typeof options === 'object' ? options : {};
    if (typeof text !== 'string' || !text || typeof o.cwd !== 'string' || !contract.isLocalPath(o.cwd)) return [];
    const st = {
      cwd: contract.lexical(o.cwd), found: new Map(), real: new Map(), stats: 0,
      home: typeof o.home === 'string' ? o.home : contract.HOME,
      root: typeof o.root === 'string' && contract.isLocalPath(o.root) ? o.root : '',
      vars: new Map(), env: envFolders(o.env), mode: ''
    };
    const here = entry(st.cwd, st, 0);
    if (!here || !here.dir) return [];
    const mode = o.shell === 'posix' || o.shell === 'powershell' ? o.shell : WIN ? 'powershell' : 'posix';
    read(text.slice(0, MAX_COMMAND), mode, st, 0);
    return [...st.found.values()];
  } catch { return []; }
}

/**
 * A shell tool's command as one line. Some agents give it as a list (["bash", "-lc", "..."]): each part is then
 * quoted, so the line reads back as the same words. '' for anything else.
 * @param {unknown} value
 * @param {string} [shell]
 */
function commandLine(value, shell) {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value) || !value.length || value.length > 64 || !value.every(part => typeof part === 'string')) return '';
  const posix = shell === 'posix' || (shell !== 'powershell' && !WIN);
  const quote = part => {
    if (/^[A-Za-z0-9_.\/:=@%+-]+$/.test(part)) return part;
    return posix ? "'" + part.replace(/'/g, "'\\''") + "'" : "'" + part.replace(/'/g, "''") + "'";
  };
  const parts = value.map(quote);
  if (!posix && parts[0].startsWith("'")) parts[0] = '& ' + parts[0];
  return parts.join(' ');
}

module.exports = { shellPaths, commandLine, onDisk, createDisk, MAX_TOUCHES, MAX_COMMAND };
