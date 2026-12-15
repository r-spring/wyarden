#!/usr/bin/env node
// @ts-check
/* Wyarden 3D monitor: synthetic performance benchmarks (hub ingest, replay parse, 500-node draw). */
'use strict';
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { performance } = require('node:perf_hooks');
const C = require('../lib/contract.js'), collectors = require('../lib/collectors.js');
const { createNormaliser } = require('../lib/normalise.js'), { createHubCore } = require('../lib/hub-core.js'), { readReplay } = require('../lib/replay.js');
const M = require('../media/model.js'), E = require('../media/engine.js'), NEXUS = require('../media/look-nexus.js'), SKYLINE = require('../media/look-skyline.js');

const ROOT = path.resolve(__dirname, '..'), FRAME_BUDGET_MS = 1000 / 60;
const TOOL_NAMES = ['Read', 'Write', 'Edit', 'MultiEdit', 'Grep', 'Glob', 'Bash', 'WebFetch', 'WebSearch', 'TodoWrite'];
const MCP_SERVERS = ['github', 'docs', 'browser', 'notes'];
const round = (v, p = 2) => Math.round(v * 10 ** p) / 10 ** p;
const median = vals => { const s = vals.slice().sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
const makeTempDir = prefix => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));

/** @param {string[]} workspaces @param {{ sessions?: number, callsPerSession?: number, uniqueFilesPerSession?: number }} [options] @returns {Array<{ payload: Record<string, any>, t: number }>} */
function buildHubPayloads(workspaces, options = {}) {
  const sessions = options.sessions ?? 12, callsPerSession = options.callsPerSession ?? 120, uniqueFiles = options.uniqueFilesPerSession ?? 36;
  const out = [], fileCursor = new Array(sessions).fill(0);
  let t = 1800000000000;
  for (let s = 0; s < sessions; s++) {
    const sid = 'bench-sess-' + String(s).padStart(2, '0'), cwd = workspaces[s % workspaces.length];
    out.push(
      { t: (t += 10), payload: { hook_event_name: 'SessionStart', session_id: sid, cwd, source: 'startup', model: 'claude-opus-5-5' } },
      { t: (t += 10), payload: { hook_event_name: 'UserPromptSubmit', session_id: sid, cwd, prompt_id: 'turn-' + s + '-0', prompt: 'Synthetic benchmark prompt' } }
    );
    for (let sub = 0; sub < 2; sub++) out.push({ t: (t += 5), payload: { hook_event_name: 'SubagentStart', session_id: sid, cwd, agent_id: 'sub-' + s + '-' + sub, agent_type: sub ? 'Plan' : 'Explore' } });
  }
  for (let i = 0; i < callsPerSession; i++) for (let s = 0; s < sessions; s++) {
    const sid = 'bench-sess-' + String(s).padStart(2, '0'), cwd = workspaces[s % workspaces.length], callId = 'call-' + s + '-' + i;
    const toolIdx = i % (TOOL_NAMES.length + 2), fileIdx = fileCursor[s] % uniqueFiles;
    const filePath = path.join(cwd, 'src', 'mod-' + String(fileIdx).padStart(2, '0') + '.js');
    let toolName;
    /** @type {Record<string, any>} */ let toolInput;
    if (toolIdx < TOOL_NAMES.length) {
      toolName = TOOL_NAMES[toolIdx];
      if (['Read', 'Write', 'Edit', 'MultiEdit'].includes(toolName)) { fileCursor[s]++; toolInput = { file_path: filePath }; }
      else if (toolName === 'Grep') { fileCursor[s]++; toolInput = { path: path.join(cwd, 'src', 'dir-' + (fileIdx % 6)), pattern: 'bench' }; }
      else if (toolName === 'Glob') toolInput = { path: path.join(cwd, 'src'), pattern: '*.js' };
      else if (toolName === 'WebFetch') toolInput = { url: 'https://docs.example.com/page/' + (fileIdx % 6) };
      else if (toolName === 'Bash') toolInput = { command: 'echo ok' };
      else toolInput = { step: i };
    } else {
      fileCursor[s]++;
      toolName = 'mcp__' + MCP_SERVERS[(s + toolIdx) % MCP_SERVERS.length] + '__lookup';
      toolInput = { path: filePath, query: 'item-' + fileIdx };
    }
    out.push(
      { t: (t += 5), payload: { hook_event_name: 'PreToolUse', session_id: sid, cwd, tool_name: toolName, tool_use_id: callId, tool_input: toolInput } },
      { t: (t += 5), payload: { hook_event_name: 'PostToolUse', session_id: sid, cwd, tool_name: toolName, tool_use_id: callId, tool_input: toolInput, duration_ms: 42 } }
    );
  }
  return out;
}

/** @param {{ sessions?: number, callsPerSession?: number, uniqueFilesPerSession?: number }} [options] */
function benchHub(options = {}) {
  const tmpDir = makeTempDir('wyarden-bench-hub-');
  try {
    const workspaces = [0, 1, 2, 3].map(i => { const d = path.join(tmpDir, 'ws-' + i); fs.mkdirSync(path.join(d, 'src'), { recursive: true }); return d; });
    const items = buildHubPayloads(workspaces, options);
    let nowMs = 1800000000000;
    const core = createHubCore({ normaliser: createNormaliser({ rootInfo: C.rootInfo, adapters: collectors.adapters() }), now: () => nowMs, schedule: () => () => {}, log: () => {}, epoch: 'bench000', rootInfo: C.rootInfo });
    core.onSend = () => {};
    for (let w = 0; w < 2; w++) core.attach({ id: 'bench-win-' + (w + 1), app: 'Code', name: 'Bench Window ' + (w + 1), pid: 1001 + w, folders: workspaces.slice(w * 2, w * 2 + 2).map(p => ({ path: p, name: path.basename(p) })), scope: C.ALL });
    const t0 = performance.now();
    for (const item of items) { nowMs = item.t; core.ingest(item.payload, { source: 'hook', route: 'claude', t: item.t }); }
    core.flushWorkspaces();
    const totalMs = performance.now() - t0, status = core.status(), mem = process.memoryUsage();
    return {
      sessions: status.sessions.known, nodes: core.models.get(C.ALL)?.nodes.size || 0, payloads: items.length,
      events: status.events.applied, rejected: status.events.rejected, totalMs: round(totalMs),
      eventsPerSec: Math.round(totalMs > 0 ? status.events.applied / totalMs * 1000 : 0),
      heapUsedMB: round(mem.heapUsed / 1048576), rssMB: round(mem.rss / 1048576)
    };
  } finally { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
}

/** @param {string} dir @param {{ targetBytes?: number }} [options] */
function writeSyntheticTranscript(dir, options = {}) {
  const targetBytes = options.targetBytes ?? 3 * 1048576, session = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
  const cwd = path.join(dir, 'project'), file = path.join(dir, session + '.jsonl'), padding = 'x'.repeat(1100);
  fs.mkdirSync(path.join(cwd, 'src'), { recursive: true });
  const tools = ['Read', 'Edit', 'Write', 'Grep', 'mcp__docs__search'], chunks = [], t0 = Date.UTC(2026, 10, 1, 12);
  let bytes = 0, i = 0;
  while (bytes < targetBytes) {
    const callId = 'toolu_' + String(i).padStart(5, '0'), tool = tools[i % tools.length], rel = path.join(cwd, 'src', 'file-' + (i % 40) + '.js');
    const input = tool === 'Grep' ? { path: rel, pattern: 'token_' + (i % 10) } : tool === 'mcp__docs__search' ? { path: rel, query: 'spec' } : { file_path: rel };
    const u = JSON.stringify({ type: 'assistant', sessionId: session, cwd, effort: 'high', timestamp: new Date(t0 + i * 1000).toISOString(),
      message: { model: 'claude-opus-5-5', usage: { input_tokens: 1200 + (i % 500), cache_read_input_tokens: 4000, output_tokens: 180 }, content: [{ type: 'tool_use', id: callId, name: tool, input }] } }) + '\n';
    const r = JSON.stringify({ type: 'user', sessionId: session, cwd, timestamp: new Date(t0 + i * 1000 + 400).toISOString(),
      message: { content: [{ type: 'tool_result', tool_use_id: callId, content: 'output-' + i + '-' + padding }] } }) + '\n';
    chunks.push(u, r); bytes += Buffer.byteLength(u) + Buffer.byteLength(r); i++;
  }
  fs.writeFileSync(file, chunks.join(''), 'utf8');
  return { file, session, bytes: fs.statSync(file).size, lines: chunks.length };
}

/** @param {{ targetBytes?: number }} [options] */
async function benchReplay(options = {}) {
  const tmpDir = makeTempDir('wyarden-bench-replay-');
  try {
    const { file, session, bytes, lines } = writeSyntheticTranscript(tmpDir, options), t0 = performance.now();
    const res = await readReplay(file, session, { agent: 'claude' }), ms = performance.now() - t0, sizeMB = bytes / 1048576;
    return { bytes, sizeMB: round(sizeMB), lines, events: res.events.length, cut: res.cut, skipped: res.skipped, ms: round(ms), mbPerSec: round(ms > 0 ? sizeMB / (ms / 1000) : 0) };
  } finally { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
}

/** @param {number} [targetNodes] */
function buildSceneModel(targetNodes = 500) {
  const model = M.create(), sessions = 12, kinds = ['claude', 'codex', 'grok', 'antigravity'];
  let t = 1795689600000, seq = 0;
  const push = (agent, session, ev, extra) => model.apply({ v: 1, t: (t += 10), seq: ++seq, agent, session, ws: 'w1', grade: 'exact', src: 'hook:PreToolUse', ...ev, ...extra });
  for (let s = 0; s < sessions; s++) {
    const agent = kinds[s % kinds.length], sid = 'scene-s-' + String(s).padStart(2, '0');
    push(agent, sid, { ev: 'session.start' }, { grade: 'derived', src: 'sessions-file', root: { name: 'ws-' + s }, space: 'Workspace ' + s, title: 'Session ' + s, model: agent === 'claude' ? 'claude-opus-5-5' : 'gpt-6.2-astra', effort: 'high' });
    push(agent, sid, { ev: 'turn.start' }, { turn: 'turn-1' });
    for (let sub = 0; sub < 2; sub++) push(agent, sid, { ev: 'subagent.start' }, { sub: 'sub-' + s + '-' + sub, type: sub ? 'Plan' : 'Explore' });
    for (let k = 0; k < TOOL_NAMES.length; k++) {
      const call = 'c-tool-' + s + '-' + k;
      push(agent, sid, { ev: 'tool.start' }, { call, tool: TOOL_NAMES[k] });
      push(agent, sid, { ev: 'tool.end' }, { call, tool: TOOL_NAMES[k], ok: k !== 9, ms: 50 });
    }
  }
  for (let m = 0; m < MCP_SERVERS.length; m++) {
    const call = 'c-mcp-' + m;
    push('claude', 'scene-s-00', { ev: 'mcp.start' }, { call, server: MCP_SERVERS[m], tool: 'lookup' });
    if (m > 0) push('claude', 'scene-s-00', { ev: 'mcp.end' }, { call, server: MCP_SERVERS[m], tool: 'lookup', ok: true, ms: 35 });
  }
  for (let resIdx = 0; model.nodes.size < targetNodes; resIdx++) {
    const s = resIdx % sessions, agent = kinds[s % kinds.length], sid = 'scene-s-' + String(s).padStart(2, '0'), call = 'c-res-' + resIdx, write = resIdx % 5 === 0;
    const filePath = resIdx === 0 || resIdx === 5 ? 'src/shared-clash.js' : 'src/dir-' + (resIdx % 8) + '/file-' + resIdx + '.js';
    push(agent, sid, { ev: 'tool.start' }, { call, tool: write ? 'Edit' : 'Read' });
    push(agent, sid, { ev: 'resource.touch' }, { call, kind: 'file', op: write ? 'write' : 'read', path: filePath });
    if (resIdx >= 12) push(agent, sid, { ev: 'tool.end' }, { call, tool: write ? 'Edit' : 'Read', ok: true, ms: 20 });
  }
  model.takeClosed(); return model;
}

function createMockCanvas() {
  const dash = [], grad = { addColorStop() {} }, noop = () => {};
  const ctx = {
    globalAlpha: 1, fillStyle: '', strokeStyle: '', font: '', lineWidth: 1, lineCap: 'round', lineJoin: 'round', textAlign: 'left', textBaseline: 'alphabetic',
    setTransform: noop, setLineDash: noop, getLineDash: () => dash, beginPath: noop, closePath: noop, moveTo: noop, lineTo: noop, arc: noop, ellipse: noop,
    stroke: noop, fill: noop, fillRect: noop, clearRect: noop, fillText: noop, strokeText: noop, save: noop, restore: noop, translate: noop, scale: noop, drawImage: noop,
    measureText: text => ({ width: String(text).length * 6 }), createRadialGradient: () => grad, createLinearGradient: () => grad
  };
  return { getContext: () => ctx, width: 0, height: 0 };
}

/** @param {any} look @param {any} model @param {number} frames */
function benchmarkLook(look, model, frames) {
  const view = new E.View(createMockCanvas(), { model, look, env: { raf: () => {}, setTimeout: () => 1, now: () => performance.now() } });
  view.setSize(1280, 720, 1); view.resetCamera(model.columnsInUse());
  const input = new Set(['input']), baseYaw = view.camera.yaw;
  for (let i = 0; i < 5; i++) { view.camera.yaw = baseYaw + (i % 2 === 0 ? 0.01 : -0.01); view.draw(input); }
  const samples = [], tTurn0 = performance.now();
  for (let i = 0; i < frames; i++) { view.camera.yaw = baseYaw + (i % 2 === 0 ? 0.01 : -0.01); const f0 = performance.now(); view.draw(input); samples.push(performance.now() - f0); }
  const turnMs = performance.now() - tTurn0;
  view.camera.yaw = baseYaw; view.draw(input);
  const tStill0 = performance.now();
  for (let i = 0; i < frames; i++) view.draw(input);
  const msPerFrame = turnMs / frames, stillMs = (performance.now() - tStill0) / frames, headroomMs = FRAME_BUDGET_MS - msPerFrame;
  return {
    id: look.id, space: E.spaceId(look), nodes: view.stats.nodes, frames, msPerFrame: round(msPerFrame, 3),
    medianMsPerFrame: round(median(samples), 3), stillMsPerFrame: round(stillMs, 3), fps: round(msPerFrame > 0 ? 1000 / msPerFrame : 0, 1),
    budgetMs: round(FRAME_BUDGET_MS, 2), headroomMs: round(headroomMs, 3), headroomPct: round(headroomMs / FRAME_BUDGET_MS * 100, 1)
  };
}

/** @param {{ nodes?: number, frames?: number }} [options] */
function benchScene(options = {}) {
  const targetNodes = options.nodes ?? 500, frames = options.frames ?? 60, model = buildSceneModel(targetNodes);
  return { targetNodes, actualNodes: model.nodes.size, budgetMs: round(FRAME_BUDGET_MS), targetFps: 60,
    looks: { nexus: benchmarkLook(NEXUS, model, frames), skyline: benchmarkLook(SKYLINE, model, frames) } };
}
async function runBenchmarks(options = {}) {
  return { node: process.version, platform: process.platform, arch: process.arch, timestamp: new Date().toISOString(),
    hub: benchHub(options.hub), replay: await benchReplay(options.replay), scene: benchScene(options.scene) };
}
function formatMarkdown(report) {
  const h = report.hub, r = report.replay;
  return [
    '# Wyarden 3D Monitor — Synthetic Benchmarks', '', 'Runtime: Node `' + report.node + '` (`' + report.platform + '/' + report.arch + '`)', '',
    '## 1. Hub Ingest (12 concurrent sessions / 500+ nodes)', '',
    '| Sessions | Nodes | Payloads | Applied Events | Total (ms) | Throughput (events/sec) | Heap Used (MB) | RSS (MB) |',
    '| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    `| ${h.sessions} | ${h.nodes} | ${h.payloads} | ${h.events} | ${h.totalMs.toFixed(2)} | ${h.eventsPerSec} | ${h.heapUsedMB.toFixed(2)} | ${h.rssMB.toFixed(2)} |`, '',
    '## 2. Transcript Replay (`readReplay`)', '',
    '| Size (MB) | Lines | Events | Duration (ms) | Throughput (MB/s) | Cut |', '| ---: | ---: | ---: | ---: | ---: | :---: |',
    `| ${r.sizeMB.toFixed(2)} | ${r.lines} | ${r.events} | ${r.ms.toFixed(2)} | ${r.mbPerSec.toFixed(2)} | ${r.cut ? 'yes' : 'no'} |`, '',
    '## 3. Scene Frame Draw (500 nodes vs 16.67 ms 60 fps budget)', '',
    '| Look | Space | Nodes | Frames | Draw (ms/frame) | Median (ms) | Still (ms) | FPS | Headroom vs 16.67 ms |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...Object.values(report.scene.looks).map(s => {
      const sign = s.headroomMs >= 0 ? '+' : '';
      return `| \`${s.id}\` | \`${s.space}\` | ${s.nodes} | ${s.frames} | ${s.msPerFrame.toFixed(3)} | ${s.medianMsPerFrame.toFixed(3)} | ${s.stillMsPerFrame.toFixed(3)} | ${s.fps.toFixed(1)} | ${sign}${s.headroomMs.toFixed(3)} ms (${sign}${s.headroomPct.toFixed(1)}%) |`;
    }), ''
  ].join('\n');
}
/** @param {string[]} argv */
function parseArgs(argv) {
  const opts = { json: false, help: false };
  for (const arg of argv) {
    if (arg === '--json') opts.json = true;
    else if (arg === '-h' || arg === '--help') opts.help = true;
    else throw new Error('Unknown argument: ' + arg);
  }
  return opts;
}
const usage = () => 'Usage: node tools/bench.js [--json]\n\n  --json  Emit machine-readable JSON instead of Markdown tables';

if (require.main === module) {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); }
  catch (e) { console.error('bench: ' + (e instanceof Error ? e.message : String(e))); console.error(usage()); process.exit(1); }
  if (opts.help) { console.log(usage()); process.exit(0); }
  runBenchmarks().then(r => (opts.json ? console.log(JSON.stringify(r, null, 2)) : process.stdout.write(formatMarkdown(r))), e => { console.error('bench:', e); process.exitCode = 1; });
}
module.exports = { benchHub, benchReplay, benchScene, runBenchmarks, formatMarkdown, parseArgs, buildHubPayloads, writeSyntheticTranscript, buildSceneModel, createMockCanvas, benchmarkLook, FRAME_BUDGET_MS, ROOT };
