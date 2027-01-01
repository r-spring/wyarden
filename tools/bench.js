#!/usr/bin/env node
// @ts-check
/* Wyarden 3D monitor: synthetic performance benchmarks (hub ingest, replay parse, 500-node draw). */
'use strict';
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const C = require('../lib/contract.js'), { createHubCore } = require('../lib/hub-core.js'), { createEntoAdapter } = require('../lib/ento-adapter.js');
const { createPrefsStore } = require('../lib/prefs.js'), replayExport = require('../lib/replay-export.js');
const M = require('../media/model.js'), E = require('../media/engine.js'), NEXUS = require('../media/look-nexus.js'), SKYLINE = require('../media/look-skyline.js');

const ROOT = path.resolve(__dirname, '..'), FRAME_BUDGET_MS = 1000 / 60;
const TOOL_NAMES = ['Read', 'Write', 'Edit', 'MultiEdit', 'Grep', 'Glob', 'Bash', 'WebFetch', 'WebSearch', 'TodoWrite'];
const MCP_SERVERS = ['github', 'docs', 'browser', 'notes'];
const round = (v, p = 2) => Math.round(v * 10 ** p) / 10 ** p;
const median = vals => { const s = vals.slice().sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };

/**
 * Build synthetic Entomatica board.tasks + board.activity payloads across `sessions` concurrent tasks.
 * @param {string[]} boardIds
 * @param {{ sessions?: number, callsPerSession?: number, uniqueFilesPerSession?: number }} [options]
 * @returns {Array<{ kind: 'task' | 'activity', boardId: string, record: Record<string, any>, t: number }>}
 */
function buildHubPayloads(boardIds, options = {}) {
  const sessions = options.sessions ?? 12;
  const callsPerSession = options.callsPerSession ?? 120;
  const uniqueFiles = options.uniqueFilesPerSession ?? 36;
  /** @type {Array<{ kind: 'task' | 'activity', boardId: string, record: Record<string, any>, t: number }>} */
  const out = [];
  const fileCursor = new Array(sessions).fill(0);
  let t = 1800000000000;

  for (let s = 0; s < sessions; s++) {
    const boardId = boardIds[s % boardIds.length];
    const taskId = s + 1;
    out.push({
      kind: 'task',
      boardId,
      t: (t += 10),
      record: {
        id: taskId,
        board_id: boardId,
        title: 'Bench Task #' + taskId,
        state: 'running',
        provider: 'claude',
        model: 'claude-opus-5-5',
        cwd_label: boardId,
        updated: t
      }
    });
    for (let sub = 0; sub < 2; sub++) {
      out.push({
        kind: 'activity',
        boardId,
        t: (t += 5),
        record: {
          type: 'agent',
          board_id: boardId,
          task_id: taskId,
          id: 'sub-' + s + '-' + sub,
          parent: 'main-' + s,
          role: sub === 0 ? 'Explore' : 'Plan',
          state: 'running',
          depth: 1,
          started: t
        }
      });
    }
  }

  for (let i = 0; i < callsPerSession; i++) {
    for (let s = 0; s < sessions; s++) {
      const boardId = boardIds[s % boardIds.length];
      const taskId = s + 1;
      const callId = 'call-' + s + '-' + i;
      const toolIdx = i % (TOOL_NAMES.length + 2);
      const fileIdx = fileCursor[s] % uniqueFiles;
      const relPath = 'src/mod-' + String(fileIdx).padStart(2, '0') + '.js';

      if (toolIdx < TOOL_NAMES.length) {
        const toolName = TOOL_NAMES[toolIdx];
        out.push({
          kind: 'activity', boardId, t: (t += 5),
          record: { type: 'call', board_id: boardId, task_id: taskId, call_id: callId, tool: toolName, state: 'start', at: t }
        });
        if (toolName === 'Read' || toolName === 'Write' || toolName === 'Edit' || toolName === 'MultiEdit') {
          fileCursor[s]++;
          out.push({
            kind: 'activity', boardId, t: (t += 1),
            record: { type: 'resource', board_id: boardId, task_id: taskId, call_id: callId, kind: 'file', op: toolName === 'Read' ? 'read' : 'write', path: relPath, outside: false, at: t }
          });
        } else if (toolName === 'Grep') {
          fileCursor[s]++;
          out.push({
            kind: 'activity', boardId, t: (t += 1),
            record: { type: 'resource', board_id: boardId, task_id: taskId, call_id: callId, kind: 'dir', op: 'search', path: 'src/dir-' + (fileIdx % 6), outside: false, at: t }
          });
        } else if (toolName === 'WebFetch') {
          out.push({
            kind: 'activity', boardId, t: (t += 1),
            record: { type: 'resource', board_id: boardId, task_id: taskId, call_id: callId, kind: 'url', op: 'read', url: 'https://docs.example.com/page/' + (fileIdx % 6), outside: false, at: t }
          });
        }
        out.push({
          kind: 'activity', boardId, t: (t += 4),
          record: { type: 'call', board_id: boardId, task_id: taskId, call_id: callId, tool: toolName, state: 'end', ok: true, duration_ms: 42, at: t }
        });
      } else {
        fileCursor[s]++;
        const srv = MCP_SERVERS[(s + toolIdx) % MCP_SERVERS.length];
        out.push({
          kind: 'activity', boardId, t: (t += 5),
          record: { type: 'call', board_id: boardId, task_id: taskId, call_id: callId, mcp_server: srv, mcp_tool: 'lookup', tool: 'lookup', state: 'start', at: t }
        });
        out.push({
          kind: 'activity', boardId, t: (t += 1),
          record: { type: 'resource', board_id: boardId, task_id: taskId, call_id: callId, kind: 'file', op: 'read', path: relPath, outside: false, at: t }
        });
        out.push({
          kind: 'activity', boardId, t: (t += 4),
          record: { type: 'call', board_id: boardId, task_id: taskId, call_id: callId, mcp_server: srv, mcp_tool: 'lookup', tool: 'lookup', state: 'end', ok: true, duration_ms: 42, at: t }
        });
      }
    }
  }
  return out;
}

/**
 * Benchmark 1: ingest realistic Entomatica stream events across 12 concurrent tasks / 500+ nodes.
 * @param {{ sessions?: number, callsPerSession?: number, uniqueFilesPerSession?: number }} [options]
 */
function benchHub(options = {}) {
  const boardIds = ['board-0', 'board-1', 'board-2', 'board-3'];
  const items = buildHubPayloads(boardIds, options);
  let nowMs = 1800000000000;
  const core = createHubCore({
    now: () => nowMs,
    schedule: () => () => {},
    log: () => {},
    epoch: 'bench000'
  });
  core.setBoards(boardIds.map(id => ({ board_id: id, name: id, active: true, trusted: true })));
  const fakeBus = { isConnected: () => false, hasGrant: () => false, hostVersion: () => '2.0.0', on: () => {} };
  const adapter = createEntoAdapter({ bus: fakeBus, core, prefs: createPrefsStore(), now: () => nowMs });
  core.onSend = () => {};
  core.attachViewer('bench-v1', C.ALL);

  const t0 = performance.now();
  for (const item of items) {
    nowMs = item.t;
    if (item.kind === 'task') adapter.applyTaskRecord(item.boardId, item.record, 'upsert');
    else adapter.applyActivityRecord(item.boardId, item.record);
  }
  core.flushWorkspaces();
  const totalMs = performance.now() - t0;

  const status = core.status();
  const allModel = core.models.get(C.ALL);
  const nodes = allModel ? allModel.nodes.size : 0;
  const events = status.events.applied;
  const mem = process.memoryUsage();
  const eventsPerSec = totalMs > 0 ? (events / totalMs) * 1000 : 0;

  return {
    sessions: status.sessions.known,
    nodes,
    payloads: items.length,
    events,
    rejected: status.events.rejected,
    totalMs: round(totalMs, 2),
    eventsPerSec: Math.round(eventsPerSec),
    heapUsedMB: round(mem.heapUsed / (1024 * 1024), 2),
    rssMB: round(mem.rss / (1024 * 1024), 2)
  };
}

/**
 * Benchmark 2: multi-MiB redacted replay bundle validation (`parseReplayBundle` + `extractMarkers`).
 * @param {{ targetBytes?: number }} [options]
 */
async function benchReplay(options = {}) {
  const targetBytes = options.targetBytes ?? 3 * 1024 * 1024;
  const session = 'bench_t1';
  const t0Epoch = Date.UTC(2026, 10, 1, 12, 0, 0);
  /** @type {Record<string, any>[]} */
  const events = [{
    v: 1, t: t0Epoch, agent: 'claude', session, ws: 'board-0',
    ev: 'session.start', grade: 'exact', src: 'entomatica:replay', root: { name: 'project' }
  }];
  let approxBytes = 200;
  let i = 0;
  while (approxBytes < targetBytes && events.length < 18000) {
    const call = 'call_' + String(i).padStart(5, '0');
    const rel = 'src/module-' + String(i % 80).padStart(2, '0') + '/implementation-detail-file-' + (i % 20) + '.js';
    const e1 = { v: 1, t: t0Epoch + i * 1000, agent: 'claude', session, ws: 'board-0', ev: 'tool.start', grade: 'exact', src: 'entomatica:replay', call, tool: 'Edit', class: 'edit' };
    const e2 = { v: 1, t: t0Epoch + i * 1000 + 50, agent: 'claude', session, ws: 'board-0', ev: 'resource.touch', grade: 'exact', src: 'entomatica:replay', call, kind: 'file', op: 'write', path: rel };
    const e3 = { v: 1, t: t0Epoch + i * 1000 + 400, agent: 'claude', session, ws: 'board-0', ev: 'tool.end', grade: 'exact', src: 'entomatica:replay', call, tool: 'Edit', ok: (i % 19) !== 0, ms: 350 };
    events.push(e1, e2, e3);
    approxBytes += JSON.stringify(e1).length + JSON.stringify(e2).length + JSON.stringify(e3).length + 6;
    i++;
  }
  const bundle = replayExport.buildBundle(events, { agent: 'claude', title: 'Bench Replay' });
  const raw = JSON.stringify(bundle);
  const bytes = Buffer.byteLength(raw, 'utf8');
  const t0 = performance.now();
  const parsed = replayExport.parseReplayBundle(raw);
  replayExport.extractMarkers(parsed.events);
  const ms = performance.now() - t0;
  const sizeMB = bytes / (1024 * 1024);
  const mbPerSec = ms > 0 ? sizeMB / (ms / 1000) : 0;
  return {
    bytes,
    sizeMB: round(sizeMB, 2),
    lines: parsed.events.length,
    events: parsed.events.length,
    cut: Boolean(parsed.cut),
    skipped: 0,
    ms: round(ms, 2),
    mbPerSec: round(mbPerSec, 2)
  };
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
module.exports = { benchHub, benchReplay, benchScene, runBenchmarks, formatMarkdown, parseArgs, buildHubPayloads, buildSceneModel, createMockCanvas, benchmarkLook, FRAME_BUDGET_MS, ROOT };
