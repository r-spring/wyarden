// @ts-check
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const C = require('./contract.js');
const { followFile } = require('./transcript.js');
const { codexTitles } = require('./providers/codex.js');

const MAX_LOOKS = 5000, MAX_SUBS = 32, MAX_SUB_NAMES = 1000, MAX_RUNS = 16, MAX_META = 64 * 1024;
const MAX_SUMMARY = 512 * 1024, HEAD = 64 * 1024, TAIL = 256 * 1024, RECORD_CAP = 32 * 1024 * 1024, TITLE_MAX = 80;
const SESSION_FILE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i;
const SUB_FILE = /^agent-([A-Za-z0-9_-]{1,128})\.jsonl$/, RUN_NAME = /^[A-Za-z0-9_.-]{1,128}$/;
const YEAR = /^\d{4}$/, TWO_DIGITS = /^\d{2}$/;
const CODEX_ROLLOUT = /^rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-(.+)\.jsonl$/;
const GEMINI_RECORD = /^session-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-([A-Za-z0-9_-]{1,8})\.jsonl$/;
const ANTIGRAVITY_ROOTS = Object.freeze(['antigravity-cli', 'antigravity', 'antigravity-ide']);
const ANTIGRAVITY_FILES = Object.freeze(['transcript_full.jsonl', 'transcript.jsonl']);
const GROK_RECORD = 'updates.jsonl', GROK_SUMMARY = 'summary.json';
const CODEX_SHELL_TOOLS = new Set(['shell', 'exec_command', 'shell_command', 'container.exec', 'Bash']);

const isObject = C.isObject;
const isLocalDir = dir => C.isLocalAbs(dir) && path.isAbsolute(dir);
const isAbsCwd = v => C.isLocalAbs(v) && v === C.cleanText(v, C.MAX_PATH);
const isLive = (live, agent, session) => live.has(agent + ':' + session) || live.has(session);
const cleanTitle = v => (typeof v === 'string' ? C.cleanText(v, TITLE_MAX) : '');
const isoOf = ms => new Date(Number.isFinite(ms) ? ms : 0).toISOString();
const folderName = cwd => (isAbsCwd(cwd) ? C.cleanName(C.flavour(cwd).basename(cwd)) || undefined : undefined);
const lstatSafe = p => fs.promises.lstat(p).catch(() => null);
const readdirTypes = p => fs.promises.readdir(p, { withFileTypes: true }).catch(() => null);
const readText = async (file, from, len) => (await C.readRange(file, from, len)).toString('utf8');
const parsed = line => { try { const r = JSON.parse(line); return isObject(r) ? r : null; } catch { return null; } };
const posInt = n => Number.isSafeInteger(n) && n > 0 && n < 1e9;

function timeOf(v) {
  const t = typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(t) && Math.abs(t) <= 8.64e15 ? t : undefined;
}
function parentDirIfLocal(fileArg) {
  if (!isAbsCwd(fileArg)) return undefined;
  const dir = C.flavour(fileArg).dirname(fileArg);
  return isAbsCwd(dir) && !C.isFsRoot(dir) ? dir : undefined;
}
function firstTimestamp(rows, pick, fallback) {
  for (const r of rows) { const t = timeOf(pick(r)); if (t !== undefined) return t; }
  return fallback;
}
async function readSmallJson(file, cap = MAX_META) {
  try {
    if (!isLocalDir(file)) return {};
    const st = await fs.promises.lstat(file);
    if (!st.isFile() || st.size <= 0 || st.size > cap) return {};
    const v = JSON.parse(await fs.promises.readFile(file, 'utf8'));
    return isObject(v) ? v : {};
  } catch { return {}; }
}
async function readTailRows(file, size, cap = RECORD_CAP) {
  const from = Math.max(0, size - cap), start = from > 0 ? from - 1 : 0;
  let buf = await C.readRange(file, start, size - start);
  if (from > 0) { const nl = buf.indexOf(0x0a); buf = nl < 0 ? Buffer.alloc(0) : buf.subarray(nl + 1); }
  const rows = [];
  let skipped = 0;
  for (const raw of buf.toString('utf8').split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (!line.trim()) continue;
    const r = parsed(line);
    if (r) rows.push(r); else skipped++;
  }
  return { rows, cut: from > 0, skipped };
}

/* ---------- describing entries ---------- */

async function describeClaude(file, size) {
  const out = {};
  try {
    const lines = (await readText(file, Math.max(0, size - TAIL), Math.min(TAIL, size))).split('\n');
    for (let i = lines.length - 1; i >= 0 && (!out.title || !out.folder); i--) {
      const line = lines[i];
      if (!line || line[0] !== '{' || !/title|"cwd"/.test(line)) continue;
      const r = parsed(line);
      if (!r) continue;
      const title = cleanTitle(r.type === 'custom-title' ? r.customTitle : r.type === 'ai-title' ? r.aiTitle : undefined);
      if (!out.title && title) out.title = title;
      if (!out.folder && typeof r.cwd === 'string' && C.isAbsolute(r.cwd)) out.folder = folderName(r.cwd);
    }
    for (const line of (await readText(file, 0, Math.min(HEAD, size))).split('\n')) {
      if (!line.includes('"timestamp"')) continue;
      const t = timeOf(parsed(line)?.timestamp);
      if (t !== undefined) { out.started = t; break; }
    }
  } catch {}
  return out;
}

async function describeCodex(file, size, session, titles) {
  const out = {};
  const indexed = cleanTitle(titles?.get(session));
  if (indexed) out.title = indexed;
  try {
    for (const line of (await readText(file, 0, Math.min(HEAD, size))).split('\n')) {
      if (!line || line[0] !== '{') continue;
      const r = parsed(line);
      if (!r) continue;
      if (out.started === undefined) { const t = timeOf(r.timestamp); if (t !== undefined) out.started = t; }
      if (!out.folder && (r.type === 'session_meta' || r.type === 'turn_context')) { const n = folderName(r.payload?.cwd); if (n) out.folder = n; }
      if (out.started !== undefined && out.folder) break;
    }
    if (!out.folder && size > HEAD) {
      const lines = (await readText(file, Math.max(0, size - TAIL), Math.min(TAIL, size))).split('\n');
      for (let i = lines.length - 1; i >= 0 && !out.folder; i--) {
        if (!lines[i] || lines[i][0] !== '{' || !lines[i].includes('"cwd"')) continue;
        const n = folderName(parsed(lines[i])?.payload?.cwd);
        if (n) out.folder = n;
      }
    }
  } catch {}
  return out;
}

function decodeGrokParent(file) {
  try { const d = decodeURIComponent(path.basename(path.dirname(path.dirname(file)))); return isAbsCwd(d) ? d : null; } catch { return null; }
}

async function describeGrok(file, size) {
  const out = {};
  try {
    const s = await readSmallJson(path.join(path.dirname(file), GROK_SUMMARY), MAX_SUMMARY);
    const title = cleanTitle(typeof s.title === 'string' ? s.title : s.name);
    if (title) out.title = title;
    const folder = folderName(s.cwd ?? s.workspace_root ?? s.workspaceRoot);
    if (folder) out.folder = folder;
    const started = timeOf(s.created_at ?? s.started_at ?? s.createdAt);
    if (started !== undefined) out.started = started;
  } catch {}
  try {
    for (const line of (await readText(file, 0, Math.min(HEAD, size))).split('\n')) {
      if (!line || line[0] !== '{') continue;
      const r = parsed(line), t = r ? timeOf(r.params?._meta?.agentTimestampMs ?? r.timestamp) : undefined;
      if (t !== undefined) { out.started = t; break; }
    }
  } catch {}
  if (!out.folder) { const d = decodeGrokParent(file); if (d) out.folder = folderName(d); }
  return out;
}

function antigravityRowCwd(r) {
  const ws = Array.isArray(r.workspace_paths) ? r.workspace_paths[0] : Array.isArray(r.workspacePaths) ? r.workspacePaths[0] : undefined;
  if (isAbsCwd(r.cwd)) return r.cwd;
  if (isAbsCwd(ws)) return ws;
  if (r.type === 'PLANNER_RESPONSE' && Array.isArray(r.tool_calls)) {
    for (const tc of r.tool_calls) {
      const a = isObject(tc?.args) ? tc.args : null;
      if (!a) continue;
      const c = a.Cwd ?? a.DirectoryPath ?? a.SearchDirectory ?? a.SearchPath;
      if (isAbsCwd(c)) return c;
      const d = parentDirIfLocal(a.Path ?? a.TargetFile ?? a.AbsolutePath);
      if (d) return d;
    }
  }
  return undefined;
}

async function describeAntigravity(file, size) {
  const out = {};
  try {
    for (const line of (await readText(file, 0, Math.min(HEAD, size))).split('\n')) {
      if (!line || line[0] !== '{') continue;
      const r = parsed(line);
      if (!r) continue;
      if (out.started === undefined) { const t = timeOf(r.created_at ?? r.timestamp); if (t !== undefined) out.started = t; }
      if (!out.title && r.type !== 'USER_INPUT') { const t = cleanTitle(r.title); if (t) out.title = t; }
      if (!out.folder) { const n = folderName(antigravityRowCwd(r)); if (n) out.folder = n; }
      if (out.started !== undefined && out.folder && out.title) break;
    }
  } catch {}
  return out;
}

async function readGeminiProjectRoot(projectDir) {
  try {
    const file = path.join(projectDir, '.project_root'), st = await fs.promises.lstat(file);
    if (!st.isFile() || st.size <= 0 || st.size > C.MAX_PATH) return null;
    const text = (await fs.promises.readFile(file, 'utf8')).replace(/\r?\n$/, '');
    return isAbsCwd(text) ? text : null;
  } catch { return null; }
}

async function readGeminiMeta(file) {
  try {
    const text = await readText(file, 0, 16 * 1024), nl = text.indexOf('\n');
    return parsed((nl >= 0 ? text.slice(0, nl) : text).replace(/\r$/, ''));
  } catch { return null; }
}

async function describeGemini(projDir) {
  if (!projDir) return {};
  const name = folderName(await readGeminiProjectRoot(projDir));
  return name ? { folder: name } : {};
}

/* ---------- scanning providers ---------- */

async function scanClaude(dirs, live, found) {
  let looks = 0;
  for (const dir of dirs) {
    if (looks >= MAX_LOOKS) break;
    if (!isLocalDir(dir)) continue;
    const projects = path.join(dir, 'projects'), folders = await readdirTypes(projects);
    if (!folders) continue;
    for (const folder of folders) {
      if (looks >= MAX_LOOKS) break;
      if (!folder.isDirectory()) continue;
      const names = await fs.promises.readdir(path.join(projects, folder.name)).catch(() => null);
      if (!names) continue;
      for (const name of names) {
        if (looks >= MAX_LOOKS) break;
        const m = SESSION_FILE.exec(name);
        if (!m || isLive(live, 'claude', m[1])) continue;
        looks++;
        const file = path.join(projects, folder.name, name), st = await lstatSafe(file);
        if (st?.isFile() && st.size > 0 && await C.within(projects, file)) found.push({ agent: 'claude', session: m[1], file, size: st.size, at: st.mtimeMs });
      }
    }
  }
}

async function scanCodex(homes, live, found) {
  let looks = 0;
  const subDirs = async (dir, re) => ((await readdirTypes(dir)) || []).filter(e => e.isDirectory() && re.test(e.name)).map(e => e.name).sort().reverse();
  for (const home of homes) {
    if (!isLocalDir(home)) continue;
    const sessions = path.join(home, 'sessions');
    for (const y of await subDirs(sessions, YEAR)) {
      if (looks >= MAX_LOOKS) break;
      for (const mo of await subDirs(path.join(sessions, y), TWO_DIGITS)) {
        if (looks >= MAX_LOOKS) break;
        for (const d of await subDirs(path.join(sessions, y, mo), TWO_DIGITS)) {
          if (looks >= MAX_LOOKS) break;
          const dDir = path.join(sessions, y, mo, d);
          for (const e of (await readdirTypes(dDir)) || []) {
            if (looks >= MAX_LOOKS) break;
            const m = e.isFile() && CODEX_ROLLOUT.exec(e.name);
            if (!m || !C.isSessionId(m[1]) || isLive(live, 'codex', m[1])) continue;
            looks++;
            const file = path.join(dDir, e.name), st = await lstatSafe(file);
            if (st?.isFile() && st.size > 0 && await C.within(sessions, file)) {
              found.push({ agent: 'codex', session: m[1], file, size: st.size, at: st.mtimeMs, _home: home });
            }
          }
        }
      }
    }
  }
}

async function scanGrok(homes, live, found) {
  let looks = 0;
  for (const home of homes) {
    if (looks >= MAX_LOOKS) break;
    if (!isLocalDir(home)) continue;
    const sessions = path.join(home, 'sessions');
    for (const parent of (await readdirTypes(sessions)) || []) {
      if (looks >= MAX_LOOKS) break;
      if (!parent.isDirectory()) continue;
      const pDir = path.join(sessions, parent.name);
      for (const child of (await readdirTypes(pDir)) || []) {
        if (looks >= MAX_LOOKS) break;
        if (!child.isDirectory() || !C.isSessionId(child.name) || isLive(live, 'grok', child.name)) continue;
        looks++;
        const file = path.join(pDir, child.name, GROK_RECORD), st = await lstatSafe(file);
        if (st?.isFile() && st.size > 0 && await C.within(sessions, file)) found.push({ agent: 'grok', session: child.name, file, size: st.size, at: st.mtimeMs });
      }
    }
  }
}

function antigravityBrainDirs(base) {
  if (!isLocalDir(base)) return [];
  const candidates = [...ANTIGRAVITY_ROOTS.flatMap(r => [path.join(base, r, 'brain'), path.join(base, '.gemini', r, 'brain')]), path.join(base, 'brain')];
  const seen = new Set();
  return candidates.filter(dir => { const k = process.platform === 'win32' ? dir.toLowerCase() : dir; return !seen.has(k) && seen.add(k); });
}

async function scanAntigravity(homes, live, found) {
  let looks = 0;
  for (const home of homes) {
    if (looks >= MAX_LOOKS) break;
    for (const brain of antigravityBrainDirs(home)) {
      if (looks >= MAX_LOOKS) break;
      for (const e of (await readdirTypes(brain)) || []) {
        if (looks >= MAX_LOOKS) break;
        if (!e.isDirectory() || !C.isSessionId(e.name) || isLive(live, 'antigravity', e.name)) continue;
        looks++;
        const sysDir = path.join(brain, e.name, '.system_generated'), logsDir = path.join(sysDir, 'logs');
        if (!(await lstatSafe(sysDir))?.isDirectory() || !(await lstatSafe(logsDir))?.isDirectory()) continue;
        for (const name of ANTIGRAVITY_FILES) {
          const file = path.join(logsDir, name), st = await lstatSafe(file);
          if (st?.isFile() && st.size > 0 && await C.within(brain, file)) {
            found.push({ agent: 'antigravity', session: e.name, file, size: st.size, at: st.mtimeMs });
            break;
          }
        }
      }
    }
  }
}

async function scanGemini(homes, live, found) {
  let looks = 0;
  for (const home of homes) {
    if (looks >= MAX_LOOKS) break;
    if (!isLocalDir(home)) continue;
    let tmp = path.join(home, 'tmp'), projects = await readdirTypes(tmp);
    if (!projects) { tmp = path.join(home, '.gemini', 'tmp'); projects = await readdirTypes(tmp); }
    if (!projects) continue;
    for (const project of projects) {
      if (looks >= MAX_LOOKS) break;
      if (!project.isDirectory()) continue;
      const projDir = path.join(tmp, project.name), chats = path.join(projDir, 'chats');
      if (!(await lstatSafe(chats))?.isDirectory()) continue;
      for (const e of (await readdirTypes(chats)) || []) {
        if (looks >= MAX_LOOKS) break;
        if (!e.isFile()) continue;
        const m = GEMINI_RECORD.exec(e.name);
        if (!m) continue;
        looks++;
        const file = path.join(chats, e.name), st = await lstatSafe(file);
        if (!st?.isFile() || st.size <= 0 || !(await C.within(tmp, file))) continue;
        const meta = await readGeminiMeta(file);
        const session = typeof meta?.sessionId === 'string' && C.isSessionId(meta.sessionId) && meta.sessionId.startsWith(m[1]) &&
          (meta.kind === undefined || meta.kind === 'main') ? meta.sessionId : null;
        if (!session || isLive(live, 'gemini', session)) continue;
        const started = timeOf(meta.startTime), title = cleanTitle(typeof meta.title === 'string' ? meta.title : meta.summary);
        found.push({ agent: 'gemini', session, file, size: st.size, at: st.mtimeMs, _projDir: projDir, ...(started !== undefined && { started }), ...(title && { title }) });
      }
    }
  }
}

const DESCRIBE_ONE = {
  claude: r => describeClaude(r.file, r.size),
  codex: (r, titles) => describeCodex(r.file, r.size, r.session, titles),
  grok: r => describeGrok(r.file, r.size),
  antigravity: r => describeAntigravity(r.file, r.size),
  gemini: r => describeGemini(r._projDir)
};

async function describeEntries(entries) {
  const codexHomes = [...new Set(entries.filter(r => r.agent === 'codex' && r._home).map(r => r._home))];
  const titles = codexHomes.length ? codexTitles(codexHomes) : null;
  await Promise.all(entries.map(async r => {
    if (DESCRIBE_ONE[r.agent]) Object.assign(r, await DESCRIBE_ONE[r.agent](r, titles));
    delete r._home; delete r._projDir;
  }));
}

/* ---------- Claude Code replay ---------- */

async function discoverClaudeSubagents(parentFile) {
  const dir = path.dirname(parentFile), sessionDir = path.join(dir, path.basename(parentFile, '.jsonl')), subagentsDir = path.join(sessionDir, 'subagents');
  if (!(await lstatSafe(sessionDir))?.isDirectory() || !(await lstatSafe(subagentsDir))?.isDirectory() || !(await C.within(dir, subagentsDir))) return [];
  const folders = [subagentsDir], wfDir = path.join(subagentsDir, 'workflows');
  if ((await lstatSafe(wfDir))?.isDirectory() && await C.within(subagentsDir, wfDir)) {
    for (const e of ((await readdirTypes(wfDir)) || []).filter(x => x.isDirectory() && RUN_NAME.test(x.name)).slice(-MAX_RUNS)) {
      const runDir = path.join(wfDir, e.name);
      if (await C.within(subagentsDir, runDir)) folders.push(runDir);
    }
  }
  const found = [], seen = new Set();
  for (const folder of folders) {
    const names = await fs.promises.readdir(folder).catch(() => []);
    for (const name of names.slice(0, MAX_SUB_NAMES).sort()) {
      const m = SUB_FILE.exec(name);
      if (!m || seen.has(m[1]) || !C.isSessionId(m[1])) continue;
      const record = path.join(folder, name), st = await lstatSafe(record);
      if (!st?.isFile() || st.size <= 0 || !(await C.within(subagentsDir, record))) continue;
      seen.add(m[1]);
      found.push({ id: m[1], file: record, size: st.size, mtimeMs: st.mtimeMs });
      if (found.length >= MAX_SUBS) return found;
    }
  }
  return found;
}

async function readClaude(file, session, st) {
  const drain = (f, opts) => {
    const tail = followFile(f, opts);
    try { return { payloads: [...(tail.poll() || []), ...(tail.flush() || [])], skipped: tail.skipped, jumps: tail.jumps }; } finally { tail.close(); }
  };
  const from = Math.max(0, st.size - RECORD_CAP);
  const parent = drain(file, { session, from, cap: RECORD_CAP, lookback: RECORD_CAP, replay: Number.MAX_SAFE_INTEGER, skipFirst: from > 0 });
  let skipped = parent.skipped, cut = from > 0 || parent.jumps > 0, remaining = Math.max(0, RECORD_CAP - Math.min(st.size, RECORD_CAP));
  let parentCwd;
  const parentCallAt = new Map();
  for (const p of parent.payloads) {
    if (!parentCwd && typeof p.cwd === 'string' && p.cwd) parentCwd = p.cwd;
    if (p.hook_event_name === 'PreToolUse' && p.tool_use_id && Number.isFinite(p._wy?.at)) parentCallAt.set(p.tool_use_id, p._wy.at);
  }
  const merged = [];
  let seq = 0, lastAt = parent.payloads.find(p => Number.isFinite(p?._wy?.at))?._wy?.at ?? st.mtimeMs;
  for (const p of parent.payloads) {
    lastAt = Number.isFinite(p?._wy?.at) ? p._wy.at : lastAt;
    merged.push({ payload: p, at: lastAt, order: p.hook_event_name === 'PreToolUse' ? 0 : 4, seq: seq++ });
  }
  for (const sub of await discoverClaudeSubagents(file)) {
    if (remaining <= 0) { cut = true; break; }
    const subCap = Math.min(sub.size, remaining), subFrom = Math.max(0, sub.size - subCap);
    if (subFrom > 0) cut = true;
    remaining -= subCap;
    const subRun = drain(sub.file, { session, cwd: parentCwd, from: subFrom, cap: subCap, lookback: subCap, replay: Number.MAX_SAFE_INTEGER, skipFirst: subFrom > 0, agent: sub.id });
    if (subRun.jumps > 0) cut = true;
    skipped += subRun.skipped;
    if (!subRun.payloads.length) continue;
    const meta = await readSmallJson(sub.file.replace(/\.jsonl$/, '.meta.json'), MAX_META);
    const type = typeof meta.agentType === 'string' ? meta.agentType : '', parentId = typeof meta.toolUseId === 'string' ? meta.toolUseId : '';
    const subCwd = subRun.payloads.find(p => typeof p.cwd === 'string' && p.cwd)?.cwd || parentCwd;
    let lastSubAt = subRun.payloads.find(p => Number.isFinite(p?._wy?.at))?._wy?.at ?? parentCallAt.get(parentId) ?? sub.mtimeMs;
    const startWy = { src: 'transcript', at: lastSubAt, ...(parentId && { parent: parentId }) };
    merged.push({ payload: { hook_event_name: 'SubagentStart', session_id: session, cwd: subCwd, agent_id: sub.id, _wy: startWy, ...(type && { agent_type: type }) }, at: lastSubAt, order: 1, seq: seq++ });
    for (const p of subRun.payloads) { lastSubAt = Number.isFinite(p?._wy?.at) ? p._wy.at : lastSubAt; merged.push({ payload: p, at: lastSubAt, order: 2, seq: seq++ }); }
    merged.push({ payload: { hook_event_name: 'SubagentStop', session_id: session, cwd: subCwd, agent_id: sub.id, _wy: { src: 'transcript', at: lastSubAt }, ...(type && { agent_type: type }) }, at: lastSubAt, order: 3, seq: seq++ });
  }
  merged.sort((a, b) => (a.at - b.at) || (a.order - b.order) || (a.seq - b.seq));
  return { items: merged.map(m => ({ payload: m.payload, at: m.at })), source: 'transcript', cut, skipped };
}

/* ---------- Codex replay ---------- */

function codexExitCode(output) {
  const obj = typeof output === 'string' ? parsed(output) : isObject(output) ? output : null;
  const code = obj ? (obj.metadata?.exit_code ?? obj.exit_code) : undefined;
  if (Number.isInteger(code)) return code;
  const m = typeof output === 'string' && /(?:Process exited with code|Exit code:)\s*(-?\d+)/i.exec(output);
  return m ? Number(m[1]) : undefined;
}

function codexPatchHeader(changes) {
  if (!isObject(changes)) return '';
  const lines = ['*** Begin Patch'];
  let n = 0;
  for (const [fp, info] of Object.entries(changes)) {
    if (!fp || /[\r\n]/.test(fp)) continue;
    lines.push(`*** ${info?.type === 'add' ? 'Add File' : info?.type === 'delete' ? 'Delete File' : 'Update File'}: ${fp}`);
    if (typeof info?.move_path === 'string' && info.move_path && !/[\r\n]/.test(info.move_path)) lines.push('*** Move to: ' + info.move_path);
    if (++n >= 32) break;
  }
  return lines.length > 1 ? lines.concat('*** End Patch').join('\n') : '';
}

async function readCodex(file, session, st) {
  const { rows, cut, skipped } = await readTailRows(file, st.size, RECORD_CAP);
  let cwd = null, model = 'codex';
  if (cut) {
    for (const line of (await readText(file, 0, Math.min(HEAD, st.size))).split('\n')) {
      const r = parsed(line);
      if (isAbsCwd(r?.payload?.cwd)) { cwd = r.payload.cwd; break; }
    }
  }
  for (const r of rows) {
    if (!cwd) { const c = r.payload?.cwd ?? r.payload?.item?.cwd ?? r.payload?.action?.working_directory; if (isAbsCwd(c)) cwd = c; }
    if (model === 'codex' && r.type === 'turn_context' && typeof r.payload?.model === 'string' && r.payload.model) model = r.payload.model;
    if (cwd && model !== 'codex') break;
  }
  cwd ||= path.parse(file).root;

  const items = [], openCalls = new Map(), seenCalls = new Set(), closedCalls = new Set(), localShellPending = new Map();
  let sessionStarted = false, turnNum = 1, turnId = 'turn-1', seq = 0, lastAt = firstTimestamp(rows, r => r.timestamp, st.mtimeMs);
  const push = (ev, at, extra = {}) => {
    const base = { hook_event_name: ev, session_id: session, transcript_path: null, cwd: extra.cwd || cwd,
      ...(ev === 'SessionEnd' ? { reason: 'other' } : { model, permission_mode: 'default' }),
      ...(ev !== 'SessionStart' && ev !== 'SessionEnd' && { turn_id: turnId }) };
    items.push({ payload: Object.assign(base, extra), at });
  };
  const ensureSession = at => { if (!sessionStarted) { sessionStarted = true; push('SessionStart', at, { source: 'startup' }); } };
  const startCall = (id, tool, input, at, callCwd) => {
    if (!id || seenCalls.has(id)) return;
    ensureSession(at); seenCalls.add(id); openCalls.set(id, { tool, input, cwd: callCwd || cwd });
    push('PreToolUse', at, { tool_name: tool, tool_use_id: id, tool_input: input, cwd: callCwd || cwd });
  };
  const endCall = (id, at, response, fbTool, fbInput, fbCwd) => {
    if (!id || closedCalls.has(id)) return;
    localShellPending.delete(id);
    if (!seenCalls.has(id) && fbTool) startCall(id, fbTool, fbInput || {}, at, fbCwd);
    const open = openCalls.get(id);
    if (!open) return;
    openCalls.delete(id); closedCalls.add(id);
    push('PostToolUse', at, { tool_name: open.tool, tool_use_id: id, tool_input: Object.keys(open.input || {}).length ? open.input : (fbInput || {}), tool_response: response || {}, cwd: open.cwd });
  };
  const flushShells = () => { for (const [id, m] of [...localShellPending]) endCall(id, m.at, {}); };

  for (const row of rows) {
    lastAt = timeOf(row.timestamp) ?? lastAt;
    const p = isObject(row.payload) ? row.payload : null;
    if (!p) continue;
    if (row.type === 'session_meta') { if (isAbsCwd(p.cwd)) cwd = p.cwd; ensureSession(lastAt); continue; }
    if (row.type === 'turn_context') {
      if (isAbsCwd(p.cwd)) cwd = p.cwd;
      if (typeof p.model === 'string' && p.model) model = p.model;
      ensureSession(lastAt);
      const facts = { ...(typeof p.model === 'string' && p.model && { model: p.model }), ...(typeof p.effort === 'string' && p.effort && { effort: p.effort }) };
      if (Object.keys(facts).length) items.push({ facts, at: lastAt });
      continue;
    }
    if (row.type === 'event_msg') {
      if (p.thread_id && p.thread_id !== session) continue;
      if (p.type === 'task_started') { ensureSession(lastAt); turnId = typeof p.turn_id === 'string' && p.turn_id ? p.turn_id : 'turn-' + (++turnNum); push('UserPromptSubmit', lastAt); }
      else if (p.type === 'task_complete' || p.type === 'turn_aborted') { ensureSession(lastAt); flushShells(); push(p.type === 'task_complete' ? 'Stop' : 'Interrupt', lastAt); }
      else if (p.type === 'token_count') {
        const total = p.info?.last_token_usage?.total_tokens, max = p.info?.model_context_window;
        const facts = { ...(posInt(total) && { context: total }), ...(posInt(max) && { contextMax: max }) };
        if (Object.keys(facts).length) items.push({ facts, at: lastAt });
      } else if (p.type === 'item_started' || p.type === 'item_completed') {
        const item = isObject(p.item) ? p.item : null;
        if (!item) continue;
        const id = typeof item.id === 'string' && item.id ? item.id : 'item-' + (++seq), done = p.type === 'item_completed';
        if (item.type === 'CommandExecution') {
          const c = isAbsCwd(item.cwd) ? item.cwd : cwd, inp = { command: item.command };
          const code = Number.isInteger(item.exit_code) ? item.exit_code : item.status === 'failed' ? 1 : undefined;
          if (!done) startCall(id, 'Bash', inp, lastAt, c); else endCall(id, lastAt, code !== undefined ? { exit_code: code } : {}, 'Bash', inp, c);
        } else if (item.type === 'FileChange') {
          const h = codexPatchHeader(item.changes), inp = h ? { command: h } : {};
          if (!done) startCall(id, 'apply_patch', inp, lastAt, cwd); else endCall(id, lastAt, {}, 'apply_patch', inp, cwd);
        } else if (item.type === 'McpToolCall') {
          const name = typeof item.server === 'string' && item.server && typeof item.tool === 'string' && item.tool ? `mcp__${item.server}__${item.tool}` : (typeof item.tool === 'string' && item.tool) || 'mcp';
          const inp = isObject(item.arguments) ? item.arguments : {};
          if (!done) startCall(id, name, inp, lastAt, cwd); else endCall(id, lastAt, item.error || item.status === 'failed' ? { isError: true } : {}, name, inp, cwd);
        } else if (item.type === 'WebSearch' || item.type === 'ImageView' || (item.type === 'Extension' && typeof item.kind === 'string' && /^web\./.test(item.kind))) {
          const name = item.type === 'ImageView' ? 'ImageView' : 'WebSearch';
          if (!done) startCall(id, name, {}, lastAt, cwd); else endCall(id, lastAt, {}, name, {}, cwd);
        }
      }
      continue;
    }
    if (row.type === 'response_item') {
      if (p.type === 'function_call') {
        const id = typeof p.call_id === 'string' && p.call_id ? p.call_id : 'fc-' + (++seq), rawName = typeof p.name === 'string' ? p.name : '';
        if (!rawName || rawName === 'exec') continue;
        const args = typeof p.arguments === 'string' ? parsed(p.arguments) || {} : isObject(p.arguments) ? p.arguments : {};
        if (CODEX_SHELL_TOOLS.has(rawName)) startCall(id, 'Bash', { command: args.cmd ?? args.command }, lastAt, isAbsCwd(args.workdir) ? args.workdir : cwd);
        else startCall(id, rawName, args, lastAt, cwd);
      } else if (p.type === 'custom_tool_call') {
        const id = typeof p.call_id === 'string' && p.call_id ? p.call_id : 'ctc-' + (++seq), rawName = typeof p.name === 'string' && p.name ? p.name : 'custom_tool';
        startCall(id, rawName, rawName === 'apply_patch' ? { command: typeof p.input === 'string' ? p.input : '' } : isObject(p.input) ? p.input : {}, lastAt, cwd);
      } else if (p.type === 'local_shell_call') {
        const id = (typeof p.call_id === 'string' && p.call_id) || (typeof p.id === 'string' && p.id) || 'lsc-' + (++seq);
        startCall(id, 'Bash', { command: p.action?.command }, lastAt, isAbsCwd(p.action?.working_directory) ? p.action.working_directory : cwd);
        if (p.status === 'completed') localShellPending.set(id, { at: lastAt });
      } else if (p.type === 'web_search_call') {
        const id = (typeof p.call_id === 'string' && p.call_id) || (typeof p.id === 'string' && p.id) || 'wsc-' + (++seq);
        startCall(id, 'WebSearch', {}, lastAt, cwd);
        if (p.status === 'completed' || p.status === undefined) endCall(id, lastAt, {}, 'WebSearch', {}, cwd);
      } else if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output' || p.type === 'local_shell_call_output') {
        const id = typeof p.call_id === 'string' ? p.call_id : '', open = openCalls.get(id);
        if (!open) continue;
        const res = {};
        if (open.tool === 'Bash') { const code = codexExitCode(p.output); if (code !== undefined) res.exit_code = code; }
        else if (/^mcp__/.test(open.tool)) { const o = typeof p.output === 'string' ? parsed(p.output) : isObject(p.output) ? p.output : null; if (o && (o.isError === true || o.error)) res.isError = true; }
        endCall(id, lastAt, res);
      }
    }
  }
  flushShells();
  return { items, source: 'hook', cut, skipped };
}

/* ---------- Grok Build replay ---------- */

async function readGrok(file, session, st) {
  const { rows, cut, skipped } = await readTailRows(file, st.size, RECORD_CAP);
  const summary = await readSmallJson(path.join(path.dirname(file), GROK_SUMMARY), MAX_SUMMARY);
  let cwd = [summary.cwd, summary.workspace_root, summary.workspaceRoot, decodeGrokParent(file)].find(isAbsCwd) || null;
  if (!cwd) {
    for (const r of rows) {
      const u = r.params?.update, c = r.params?.cwd ?? r.cwd ?? u?.rawInput?.target_directory;
      cwd = isAbsCwd(c) ? c : parentDirIfLocal(u?.rawInput?.target_file ?? u?.rawInput?.file_path);
      if (cwd) break;
    }
  }
  cwd ||= path.parse(file).root;

  const items = [], calls = new Map();
  let sessionStarted = false, openPromptId = null, lastAt = firstTimestamp(rows, r => r.params?._meta?.agentTimestampMs ?? r.timestamp, st.mtimeMs);
  const push = (ev, at, extra = {}) => {
    /** @type {Record<string, any>} */
    const payload = Object.assign({ hookEventName: ev, sessionId: session, cwd, timestamp: isoOf(at) }, extra);
    if (openPromptId && !payload.promptId) payload.promptId = openPromptId;
    items.push({ payload, at });
  };
  const ensureSession = at => { if (!sessionStarted) { sessionStarted = true; push('SessionStart', at, { source: 'new' }); } };
  const switchPrompt = (nextId, at) => { if (openPromptId) push('Stop', at, { reason: 'end_turn', promptId: openPromptId }); openPromptId = nextId; push('UserPromptSubmit', at, { promptId: openPromptId }); };

  for (const row of rows) {
    if (row.method !== 'session/update' || (row.params?.sessionId && row.params.sessionId !== session)) continue;
    const u = isObject(row.params?.update) ? row.params.update : null;
    if (!u) continue;
    const meta = isObject(row.params?._meta) ? row.params._meta : {};
    lastAt = timeOf(meta.agentTimestampMs ?? row.timestamp) ?? lastAt;
    if (posInt(meta.totalTokens)) items.push({ facts: { context: meta.totalTokens }, at: lastAt });
    const promptId = typeof meta.promptId === 'string' && meta.promptId ? meta.promptId : null;
    if (u.sessionUpdate === 'user_message_chunk') {
      ensureSession(lastAt);
      const nextId = promptId || 'prompt-' + lastAt;
      if (openPromptId !== nextId) switchPrompt(nextId, lastAt);
    } else if (u.sessionUpdate === 'agent_message_chunk') {
      ensureSession(lastAt);
      if (promptId && openPromptId !== promptId) switchPrompt(promptId, lastAt);
    } else if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') {
      const callId = typeof u.toolCallId === 'string' ? u.toolCallId : '';
      if (!callId) continue;
      ensureSession(lastAt);
      if (promptId && !openPromptId) switchPrompt(promptId, lastAt);
      const named = u._meta?.['x.ai/tool']?.name, inner = u.rawInput?.tool_name;
      const resolved = named === 'use_tool' && typeof inner === 'string' ? inner
        : typeof named === 'string' && named ? named : typeof u.toolName === 'string' && u.toolName ? u.toolName
        : u.kind === 'execute' ? 'run_terminal_command' : undefined;
      const rawInput = isObject(u.rawInput) ? u.rawInput : undefined;
      const state = calls.get(callId) || { name: undefined, input: {}, at: lastAt, started: false, ended: false };
      if (resolved && !state.name) state.name = resolved;
      if (rawInput && (!state.started || !Object.keys(state.input).length)) state.input = rawInput;
      calls.set(callId, state);
      if (!state.started && state.name) { state.started = true; state.at = lastAt; push('PreToolUse', lastAt, { toolName: state.name, toolUseId: callId, toolInput: state.input }); }
      const status = typeof u.status === 'string' ? u.status.toLowerCase() : '';
      const terminal = ['completed', 'failed', 'error', 'cancelled', 'canceled', 'denied'].includes(status) ||
        (u.sessionUpdate === 'tool_call_update' && !['pending', 'running', 'in_progress'].includes(status) && u.rawOutput != null);
      if (terminal && !state.ended && state.name) {
        state.ended = true;
        const outObj = isObject(u.rawOutput) ? u.rawOutput : null;
        const failed = ['failed', 'error', 'cancelled', 'canceled'].includes(status) || (Number.isInteger(outObj?.exit_code) && outObj.exit_code !== 0) || Boolean(outObj?.error);
        push(status === 'denied' ? 'PermissionDenied' : failed ? 'PostToolUseFailure' : 'PostToolUse', lastAt, {
          toolName: state.name, toolUseId: callId,
          ...(lastAt >= state.at && { durationMs: Math.round(lastAt - state.at) }),
          ...(outObj && Object.hasOwn(outObj, 'FileNotFound') && { toolResult: { FileNotFound: true } })
        });
      }
    }
  }
  if (openPromptId) push('Stop', lastAt, { reason: 'end_turn', promptId: openPromptId });
  return { items, source: 'hook', cut, skipped };
}

/* ---------- Antigravity replay ---------- */

async function readAntigravity(file, session, st) {
  const { rows, cut, skipped } = await readTailRows(file, st.size, RECORD_CAP);
  let cwd = null, initialModel;
  for (const r of rows) {
    if (!initialModel && r.type === 'PLANNER_RESPONSE' && typeof r.model === 'string' && r.model) initialModel = r.model;
    cwd ||= antigravityRowCwd(r) || null;
    if (cwd && initialModel) break;
  }
  const workspacePaths = cwd ? [cwd] : [], items = [], openCalls = new Map();
  let sessionStarted = false, turnOpen = false, execNum = 0, stepCounter = 0;
  let lastAt = firstTimestamp(rows, r => r.created_at ?? r.timestamp, st.mtimeMs);
  const push = (ev, at, extra = {}) => items.push({ payload: Object.assign({ hookEventName: ev, conversationId: session, workspacePaths, ...(cwd && { cwd }) }, extra), at });
  const ensureSession = (at, m) => { if (!sessionStarted) { sessionStarted = true; const name = m || initialModel; push('SessionStart', at, name ? { modelName: name } : {}); } };
  const openTurn = (at, idx) => { if (!turnOpen) { turnOpen = true; push('PreInvocation', at, { invocationNum: 0, initialNumSteps: Number.isSafeInteger(idx) && idx >= 0 ? idx : ++stepCounter }); } };
  const closeTurn = at => { if (turnOpen) { turnOpen = false; push('Stop', at, { executionNum: execNum++, fullyIdle: true, terminationReason: 'completed' }); } };

  for (const row of rows) {
    lastAt = timeOf(row.created_at ?? row.timestamp) ?? lastAt;
    if (row.type === 'USER_INPUT') { ensureSession(lastAt); closeTurn(lastAt); openTurn(lastAt, row.step_index); continue; }
    if (row.type === 'PLANNER_RESPONSE') {
      const m = typeof row.model === 'string' && row.model ? row.model : undefined;
      ensureSession(lastAt, m);
      /** @type {Record<string, any>} */
      const facts = { ...(m && { model: m }) };
      if (Number.isSafeInteger(row.input_tokens)) {
        const total = row.input_tokens + (Number.isSafeInteger(row.cache_read_tokens) && row.cache_read_tokens > 0 ? row.cache_read_tokens : 0) +
          (Number.isSafeInteger(row.output_tokens) && row.output_tokens > 0 ? row.output_tokens : 0);
        if (posInt(total)) facts.context = total;
      }
      if (Object.keys(facts).length) items.push({ facts, at: lastAt });
      openTurn(lastAt, row.step_index);
      if (Array.isArray(row.tool_calls)) {
        row.tool_calls.forEach((tc, i) => {
          if (!isObject(tc) || typeof tc.name !== 'string' || !tc.name) return;
          const stepIdx = Number.isSafeInteger(row.step_index) && row.step_index >= 0 ? row.step_index + 1 + i : ++stepCounter;
          const args = isObject(tc.args) ? tc.args : {};
          openCalls.set(stepIdx, { name: tc.name, args });
          push('PreToolUse', lastAt, { stepIdx, toolCall: { name: tc.name, args } });
        });
      }
      continue;
    }
    if (Number.isSafeInteger(row.step_index) && openCalls.has(row.step_index)) {
      const open = openCalls.get(row.step_index);
      openCalls.delete(row.step_index);
      const failed = Boolean(row.error) || row.status === 'ERROR' || row.status === 'FAILED';
      push('PostToolUse', lastAt, { stepIdx: row.step_index, toolCall: open, ...(failed && { error: 'failed' }) });
    }
  }
  closeTurn(lastAt);
  return { items, source: 'hook', cut, skipped };
}

/* ---------- Gemini CLI replay ---------- */

async function readGemini(file, session, st) {
  const { rows, cut, skipped } = await readTailRows(file, st.size, RECORD_CAP);
  let cwd = await readGeminiProjectRoot(path.dirname(path.dirname(file)));
  if (!cwd) {
    outer: for (const row of rows) {
      for (const m of Array.isArray(row.$set?.messages) ? row.$set.messages : [row]) {
        for (const tc of m?.type === 'gemini' && Array.isArray(m.toolCalls) ? m.toolCalls : []) {
          const a = isObject(tc?.args) ? tc.args : null;
          if (!a) continue;
          cwd = isAbsCwd(a.dir_path) ? a.dir_path : parentDirIfLocal(a.file_path);
          if (cwd) break outer;
        }
      }
    }
  }
  cwd ||= path.parse(file).root;

  const items = [], seenUsers = new Set(), toolStates = new Map();
  let sessionStarted = false, turnOpen = false, msgIndex = 0;
  let lastAt = firstTimestamp(rows, r => r.startTime ?? r.timestamp, st.mtimeMs);
  const push = (ev, at, extra = {}) => items.push({ payload: Object.assign({ hook_event_name: ev, session_id: session, cwd, timestamp: isoOf(at) }, extra), at });
  const ensureSession = at => { if (!sessionStarted) { sessionStarted = true; push('SessionStart', at, { source: 'startup' }); } };
  const mcpOf = tc => {
    const srv = (typeof tc.serverName === 'string' && tc.serverName) || (typeof tc.mcpServer === 'string' && tc.mcpServer) || '';
    if (srv) return { server_name: srv, tool_name: (typeof tc.toolName === 'string' && tc.toolName) || tc.name };
    const m = typeof tc.name === 'string' && /^mcp__(.+?)__(.+)$/.exec(tc.name);
    return m ? { server_name: m[1], tool_name: m[2] } : undefined;
  };

  for (const row of rows) {
    if (typeof row.sessionId === 'string' && !row.type && !row.$set) { lastAt = timeOf(row.startTime) ?? lastAt; ensureSession(lastAt); continue; }
    for (const m of Array.isArray(row.$set?.messages) ? row.$set.messages : [row]) {
      if (!isObject(m) || (m.type !== 'user' && m.type !== 'gemini')) continue;
      const at = timeOf(m.timestamp) ?? lastAt;
      lastAt = at;
      ensureSession(at);
      if (m.type === 'user') {
        const key = typeof m.id === 'string' && m.id ? m.id : 'u:' + at;
        if (!seenUsers.has(key)) { seenUsers.add(key); if (turnOpen) push('AfterAgent', at); push('BeforeAgent', at); turnOpen = true; }
        continue;
      }
      const thisMsg = msgIndex++;
      /** @type {Record<string, any>} */
      const facts = { ...(typeof m.model === 'string' && m.model && { model: m.model }) };
      if (isObject(m.tokens)) {
        const t = m.tokens;
        const total = posInt(t.total) ? t.total : posInt(t.totalTokens) ? t.totalTokens
          : ['input', 'output', 'cached', 'thoughts', 'tool'].reduce((s, k) => s + (Number.isSafeInteger(t[k]) ? t[k] : 0), 0);
        if (posInt(total)) facts.context = total;
      }
      if (Object.keys(facts).length) items.push({ facts, at });
      (Array.isArray(m.toolCalls) ? m.toolCalls : []).forEach((tc, idx) => {
        if (!isObject(tc) || typeof tc.name !== 'string' || !tc.name) return;
        const tcId = (typeof tc.id === 'string' && tc.id) || `${(typeof m.id === 'string' && m.id) || 'm-' + thisMsg}:${idx}`;
        const state = toolStates.get(tcId) || { started: false, finished: false }, tcAt = timeOf(tc.timestamp) ?? at;
        lastAt = Math.max(lastAt, tcAt);
        const input = isObject(tc.args) ? tc.args : {}, mcp = mcpOf(tc), extra = { tool_name: tc.name, tool_input: input, ...(mcp && { mcp_context: mcp }) };
        if (!state.started) { state.started = true; toolStates.set(tcId, state); push('BeforeTool', tcAt, extra); }
        const status = typeof tc.status === 'string' ? tc.status.toLowerCase() : '';
        if (['success', 'error', 'cancelled', 'canceled'].includes(status) && !state.finished) {
          state.finished = true; toolStates.set(tcId, state);
          push('AfterTool', tcAt, { ...extra, tool_response: status !== 'success' ? { error: 'tool_error' } : {} });
        }
      });
    }
  }
  if (turnOpen) push('AfterAgent', lastAt);
  return { items, source: 'hook', cut, skipped };
}

const PROVIDERS = Object.freeze({
  claude: Object.freeze({ scan: scanClaude, read: readClaude }),
  codex: Object.freeze({ scan: scanCodex, read: readCodex }),
  grok: Object.freeze({ scan: scanGrok, read: readGrok }),
  antigravity: Object.freeze({ scan: scanAntigravity, read: readAntigravity }),
  gemini: Object.freeze({ scan: scanGemini, read: readGemini })
});

module.exports = {
  PROVIDERS, describeEntries, antigravityRowCwd,
  scanClaude, scanCodex, scanGrok, scanAntigravity, scanGemini,
  describeClaude, describeCodex, describeGrok, describeAntigravity, describeGemini,
  readClaude, readCodex, readGrok, readAntigravity, readGemini,
  RECORD_CAP, MAX_SUBS, isObject, isLocalDir
};
