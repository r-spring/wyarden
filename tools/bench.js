#!/usr/bin/env node
// @ts-check
/* Wyarden 3D monitor: synthetic performance benchmarks.
 *
 *   node tools/bench.js           prints a Markdown benchmark report
 *   node tools/bench.js --json    prints machine-readable JSON
 *
 * Zero npm dependencies (Node built-ins only). Measures:
 *   1. Hub ingest throughput (12 concurrent sessions, 500+ nodes into createHubCore)
 *   2. Claude Code transcript parse + readReplay duration (multi-MiB synthetic JSONL)
 *   3. 500-node scene frame draw cost in NEXUS (floors) and Skyline (custom space)
 */
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');

const C = require('../lib/contract.js');
const collectors = require('../lib/collectors.js');
const { createNormaliser } = require('../lib/normalise.js');
const { createHubCore } = require('../lib/hub-core.js');
const { readReplay } = require('../lib/replay.js');
const M = require('../media/model.js');
const E = require('../media/engine.js');
const NEXUS = require('../media/look-nexus.js');
const SKYLINE = require('../media/look-skyline.js');

const ROOT = path.resolve(__dirname, '..');
const FRAME_BUDGET_MS = 1000 / 60;
const TOOL_NAMES = ['Read', 'Write', 'Edit', 'MultiEdit', 'Grep', 'Glob', 'Bash', 'WebFetch', 'WebSearch', 'TodoWrite'];
const MCP_SERVERS = ['github', 'docs', 'browser', 'notes'];

/** Round a finite number to `places` decimal places. */
function round(value, places = 2) {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

/** Median of a non-empty numeric array. */
function median(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/** Create a real-path temporary directory that works reliably with contract path checks. */
function makeTempDir(prefix) {
  return fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

/**
 * Build synthetic Claude hook payloads across `sessions` concurrent sessions generating 500+ nodes.
 * @param {string[]} workspaces
 * @param {{ sessions?: number, callsPerSession?: number, uniqueFilesPerSession?: number }} [options]
 * @returns {Array<{ payload: Record<string, any>, t: number }>}
 */
function buildHubPayloads(workspaces, options = {}) {
  const sessions = options.sessions ?? 12;
  const callsPerSession = options.callsPerSession ?? 120;
  const uniqueFiles = options.uniqueFilesPerSession ?? 36;
  const out = [];
  const fileCursor = new Array(sessions).fill(0);
  let t = 1800000000000;

  for (let s = 0; s < sessions; s++) {
    const sid = 'bench-sess-' + String(s).padStart(2, '0');
    const cwd = workspaces[s % workspaces.length];
    out.push({
      t: (t += 10),
      payload: {
        hook_event_name: 'SessionStart',
        session_id: sid,
        cwd,
        source: 'startup',
        model: 'claude-opus-5-5'
      }
    });
    out.push({
      t: (t += 10),
      payload: {
        hook_event_name: 'UserPromptSubmit',
        session_id: sid,
        cwd,
        prompt_id: 'turn-' + s + '-0',
        prompt: 'Synthetic benchmark prompt'
      }
    });
    for (let sub = 0; sub < 2; sub++) {
      out.push({
        t: (t += 5),
        payload: {
          hook_event_name: 'SubagentStart',
          session_id: sid,
          cwd,
          agent_id: 'sub-' + s + '-' + sub,
          agent_type: sub === 0 ? 'Explore' : 'Plan'
        }
      });
    }
  }

  for (let i = 0; i < callsPerSession; i++) {
    for (let s = 0; s < sessions; s++) {
      const sid = 'bench-sess-' + String(s).padStart(2, '0');
      const cwd = workspaces[s % workspaces.length];
      const callId = 'call-' + s + '-' + i;
      const toolIdx = i % (TOOL_NAMES.length + 2);
      const fileIdx = fileCursor[s] % uniqueFiles;
      const filePath = path.join(cwd, 'src', 'mod-' + String(fileIdx).padStart(2, '0') + '.js');
      let toolName;
      /** @type {Record<string, any>} */
      let toolInput;

      if (toolIdx < TOOL_NAMES.length) {
        toolName = TOOL_NAMES[toolIdx];
        if (toolName === 'Read' || toolName === 'Write' || toolName === 'Edit' || toolName === 'MultiEdit') {
          fileCursor[s]++;
          toolInput = { file_path: filePath };
        } else if (toolName === 'Grep') {
          fileCursor[s]++;
          toolInput = { path: path.join(cwd, 'src', 'dir-' + (fileIdx % 6)), pattern: 'bench' };
        } else if (toolName === 'Glob') {
          toolInput = { path: path.join(cwd, 'src'), pattern: '*.js' };
        } else if (toolName === 'WebFetch') {
          toolInput = { url: 'https://docs.example.com/page/' + (fileIdx % 6) };
        } else if (toolName === 'Bash') {
          toolInput = { command: 'echo ok' };
        } else {
          toolInput = { step: i };
        }
      } else {
        fileCursor[s]++;
        const srv = MCP_SERVERS[(s + toolIdx) % MCP_SERVERS.length];
        toolName = 'mcp__' + srv + '__lookup';
        toolInput = { path: filePath, query: 'item-' + fileIdx };
      }

      out.push({
        t: (t += 5),
        payload: {
          hook_event_name: 'PreToolUse',
          session_id: sid,
          cwd,
          tool_name: toolName,
          tool_use_id: callId,
          tool_input: toolInput
        }
      });
      out.push({
        t: (t += 5),
        payload: {
          hook_event_name: 'PostToolUse',
          session_id: sid,
          cwd,
          tool_name: toolName,
          tool_use_id: callId,
          tool_input: toolInput,
          duration_ms: 42
        }
      });
    }
  }
  return out;
}

/**
 * Benchmark 1: ingest realistic events across 12 concurrent sessions / 500+ nodes into `createHubCore`.
 * @param {{ sessions?: number, callsPerSession?: number, uniqueFilesPerSession?: number }} [options]
 */
function benchHub(options = {}) {
  const tmpDir = makeTempDir('wyarden-bench-hub-');
  try {
    const workspaces = [0, 1, 2, 3].map(i => {
      const dir = path.join(tmpDir, 'ws-' + i);
      fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
      return dir;
    });
    const items = buildHubPayloads(workspaces, options);
    let nowMs = 1800000000000;
    const normaliser = createNormaliser({ rootInfo: C.rootInfo, adapters: collectors.adapters() });
    const core = createHubCore({
      normaliser,
      now: () => nowMs,
      schedule: () => () => {},
      log: () => {},
      epoch: 'bench000',
      rootInfo: C.rootInfo
    });
    core.onSend = () => {};
    core.attach({
      id: 'bench-win-1',
      app: 'Code',
      name: 'Bench Window 1',
      pid: 1001,
      folders: workspaces.slice(0, 2).map(p => ({ path: p, name: path.basename(p) })),
      scope: C.ALL
    });
    core.attach({
      id: 'bench-win-2',
      app: 'Code',
      name: 'Bench Window 2',
      pid: 1002,
      folders: workspaces.slice(2).map(p => ({ path: p, name: path.basename(p) })),
      scope: C.ALL
    });

    const t0 = performance.now();
    for (const item of items) {
      nowMs = item.t;
      core.ingest(item.payload, { source: 'hook', route: 'claude', t: item.t });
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
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

/**
 * Write a multi-MiB synthetic Claude Code transcript JSONL file and return its metadata.
 * @param {string} dir
 * @param {{ targetBytes?: number }} [options]
 */
function writeSyntheticTranscript(dir, options = {}) {
  const targetBytes = options.targetBytes ?? 3 * 1024 * 1024;
  const session = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
  const cwd = path.join(dir, 'project');
  fs.mkdirSync(path.join(cwd, 'src'), { recursive: true });
  const file = path.join(dir, session + '.jsonl');
  const padding = 'x'.repeat(1100);
  const tools = ['Read', 'Edit', 'Write', 'Grep', 'mcp__docs__search'];
  const chunks = [];
  let bytes = 0;
  let i = 0;
  const t0 = Date.UTC(2026, 10, 1, 12, 0, 0);

  while (bytes < targetBytes) {
    const callId = 'toolu_' + String(i).padStart(5, '0');
    const tool = tools[i % tools.length];
    const relFile = path.join(cwd, 'src', 'file-' + (i % 40) + '.js');
    const input = tool === 'Grep'
      ? { path: relFile, pattern: 'token_' + (i % 10) }
      : tool === 'mcp__docs__search'
        ? { path: relFile, query: 'spec' }
        : { file_path: relFile };
    const useLine = JSON.stringify({
      type: 'assistant',
      sessionId: session,
      cwd,
      effort: 'high',
      timestamp: new Date(t0 + i * 1000).toISOString(),
      message: {
        model: 'claude-opus-5-5',
        usage: { input_tokens: 1200 + (i % 500), cache_read_input_tokens: 4000, output_tokens: 180 },
        content: [{ type: 'tool_use', id: callId, name: tool, input }]
      }
    }) + '\n';
    const resultLine = JSON.stringify({
      type: 'user',
      sessionId: session,
      cwd,
      timestamp: new Date(t0 + i * 1000 + 400).toISOString(),
      message: {
        content: [{ type: 'tool_result', tool_use_id: callId, content: 'output-' + i + '-' + padding }]
      }
    }) + '\n';
    chunks.push(useLine, resultLine);
    bytes += Buffer.byteLength(useLine, 'utf8') + Buffer.byteLength(resultLine, 'utf8');
    i++;
  }

  fs.writeFileSync(file, chunks.join(''), 'utf8');
  const stat = fs.statSync(file);
  return { file, session, bytes: stat.size, lines: chunks.length };
}

/**
 * Benchmark 2: multi-MiB synthetic Claude Code transcript parse + `readReplay` duration.
 * @param {{ targetBytes?: number }} [options]
 */
async function benchReplay(options = {}) {
  const tmpDir = makeTempDir('wyarden-bench-replay-');
  try {
    const { file, session, bytes, lines } = writeSyntheticTranscript(tmpDir, options);
    const t0 = performance.now();
    const res = await readReplay(file, session, { agent: 'claude' });
    const ms = performance.now() - t0;
    const sizeMB = bytes / (1024 * 1024);
    const mbPerSec = ms > 0 ? sizeMB / (ms / 1000) : 0;
    return {
      bytes,
      sizeMB: round(sizeMB, 2),
      lines,
      events: res.events.length,
      cut: res.cut,
      skipped: res.skipped,
      ms: round(ms, 2),
      mbPerSec: round(mbPerSec, 2)
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

/**
 * Build a deterministic 500-standing-node Model across 12 concurrent sessions.
 * Breakdown: 12 agents + 24 subagents + 120 tools + 340 resources + 4 MCP servers = 500 nodes.
 * @param {number} [targetNodes]
 */
function buildSceneModel(targetNodes = 500) {
  const model = M.create();
  const sessions = 12;
  const kinds = ['claude', 'codex', 'grok', 'antigravity'];
  let t = 1795689600000;
  let seq = 0;

  const push = (agent, session, ev, extra) => {
    model.apply(Object.assign({
      v: 1, t: (t += 10), seq: ++seq, agent, session, ws: 'w1', grade: 'exact', src: 'hook:PreToolUse'
    }, ev, extra));
  };

  for (let s = 0; s < sessions; s++) {
    const agent = kinds[s % kinds.length];
    const sid = 'scene-s-' + String(s).padStart(2, '0');
    push(agent, sid, { ev: 'session.start' }, {
      grade: 'derived', src: 'sessions-file', root: { name: 'ws-' + s }, space: 'Workspace ' + s,
      title: 'Session ' + s, model: agent === 'claude' ? 'claude-opus-5-5' : 'gpt-6.2-astra', effort: 'high'
    });
    push(agent, sid, { ev: 'turn.start' }, { turn: 'turn-1' });
    for (let sub = 0; sub < 2; sub++) {
      push(agent, sid, { ev: 'subagent.start' }, { sub: 'sub-' + s + '-' + sub, type: sub ? 'Plan' : 'Explore' });
    }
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

  let resIdx = 0;
  while (model.nodes.size < targetNodes) {
    const s = resIdx % sessions;
    const agent = kinds[s % kinds.length];
    const sid = 'scene-s-' + String(s).padStart(2, '0');
    const call = 'c-res-' + resIdx;
    const open = resIdx < 12;
    const write = resIdx % 5 === 0;
    const filePath = resIdx === 0 || resIdx === 12
      ? 'src/shared-clash.js'
      : 'src/dir-' + (resIdx % 8) + '/file-' + resIdx + '.js';
    push(agent, sid, { ev: 'tool.start' }, { call, tool: write ? 'Edit' : 'Read' });
    push(agent, sid, { ev: 'resource.touch' }, { call, kind: 'file', op: write ? 'write' : 'read', path: filePath });
    if (!open) push(agent, sid, { ev: 'tool.end' }, { call, tool: write ? 'Edit' : 'Read', ok: true, ms: 20 });
    resIdx++;
  }
  model.takeClosed();
  return model;
}

/** Lightweight no-op Canvas 2D stand-in for Node frame benchmarking (plain object avoids Proxy trap overhead). */
function createMockCanvas() {
  const dash = [];
  const grad = { addColorStop() {} };
  const noop = () => {};
  const ctx = {
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    font: '',
    lineWidth: 1,
    lineCap: 'round',
    lineJoin: 'round',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    setTransform: noop,
    setLineDash: noop,
    getLineDash: () => dash,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    arc: noop,
    ellipse: noop,
    stroke: noop,
    fill: noop,
    fillRect: noop,
    clearRect: noop,
    fillText: noop,
    strokeText: noop,
    save: noop,
    restore: noop,
    translate: noop,
    scale: noop,
    drawImage: noop,
    measureText: text => ({ width: String(text).length * 6 }),
    createRadialGradient: () => grad,
    createLinearGradient: () => grad
  };
  return { getContext: () => ctx, width: 0, height: 0 };
}

/**
 * Draw warmup + measured frames for one look and report per-frame cost and 60 fps budget headroom.
 * @param {any} look
 * @param {any} model
 * @param {number} frames
 */
function benchmarkLook(look, model, frames) {
  const canvas = createMockCanvas();
  const view = new E.View(canvas, {
    model,
    look,
    env: {
      raf: () => {},
      setTimeout: () => 1,
      now: () => performance.now()
    }
  });
  view.setSize(1280, 720, 1);
  view.resetCamera(model.columnsInUse());
  const input = new Set(['input']);
  const baseYaw = view.camera.yaw;

  for (let i = 0; i < 5; i++) {
    view.camera.yaw = baseYaw + (i % 2 === 0 ? 0.01 : -0.01);
    view.draw(input);
  }

  const turningSamples = [];
  const tTurn0 = performance.now();
  for (let i = 0; i < frames; i++) {
    view.camera.yaw = baseYaw + (i % 2 === 0 ? 0.01 : -0.01);
    const f0 = performance.now();
    view.draw(input);
    turningSamples.push(performance.now() - f0);
  }
  const turningTotalMs = performance.now() - tTurn0;

  view.camera.yaw = baseYaw;
  view.draw(input);
  const tStill0 = performance.now();
  for (let i = 0; i < frames; i++) {
    view.draw(input);
  }
  const stillTotalMs = performance.now() - tStill0;

  const msPerFrame = turningTotalMs / frames;
  const stillMsPerFrame = stillTotalMs / frames;
  const medianMsPerFrame = median(turningSamples);
  const fps = msPerFrame > 0 ? 1000 / msPerFrame : 0;
  const headroomMs = FRAME_BUDGET_MS - msPerFrame;
  const headroomPct = (headroomMs / FRAME_BUDGET_MS) * 100;

  return {
    id: look.id,
    space: E.spaceId(look),
    nodes: view.stats.nodes,
    frames,
    msPerFrame: round(msPerFrame, 3),
    medianMsPerFrame: round(medianMsPerFrame, 3),
    stillMsPerFrame: round(stillMsPerFrame, 3),
    fps: round(fps, 1),
    budgetMs: round(FRAME_BUDGET_MS, 2),
    headroomMs: round(headroomMs, 3),
    headroomPct: round(headroomPct, 1)
  };
}

/**
 * Benchmark 3: 500-node scene frame draw cost in NEXUS and Skyline.
 * @param {{ nodes?: number, frames?: number }} [options]
 */
function benchScene(options = {}) {
  const targetNodes = options.nodes ?? 500;
  const frames = options.frames ?? 60;
  const model = buildSceneModel(targetNodes);
  return {
    targetNodes,
    actualNodes: model.nodes.size,
    budgetMs: round(FRAME_BUDGET_MS, 2),
    targetFps: 60,
    looks: {
      nexus: benchmarkLook(NEXUS, model, frames),
      skyline: benchmarkLook(SKYLINE, model, frames)
    }
  };
}

/** Run all three synthetic benchmarks and return structured metrics. */
async function runBenchmarks(options = {}) {
  const hub = benchHub(options.hub);
  const replay = await benchReplay(options.replay);
  const scene = benchScene(options.scene);
  return {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    timestamp: new Date().toISOString(),
    hub,
    replay,
    scene
  };
}

/** Format benchmark results as a Markdown report with summary tables. */
function formatMarkdown(report) {
  const h = report.hub;
  const r = report.replay;
  const looks = Object.values(report.scene.looks);
  const lines = [
    '# Wyarden 3D Monitor — Synthetic Benchmarks',
    '',
    'Runtime: Node `' + report.node + '` (`' + report.platform + '/' + report.arch + '`)',
    '',
    '## 1. Hub Ingest (12 concurrent sessions / 500+ nodes)',
    '',
    '| Sessions | Nodes | Payloads | Applied Events | Total (ms) | Throughput (events/sec) | Heap Used (MB) | RSS (MB) |',
    '| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    '| ' + h.sessions + ' | ' + h.nodes + ' | ' + h.payloads + ' | ' + h.events + ' | ' + h.totalMs.toFixed(2) + ' | ' + h.eventsPerSec + ' | ' + h.heapUsedMB.toFixed(2) + ' | ' + h.rssMB.toFixed(2) + ' |',
    '',
    '## 2. Transcript Replay (`readReplay`)',
    '',
    '| Size (MB) | Lines | Events | Duration (ms) | Throughput (MB/s) | Cut |',
    '| ---: | ---: | ---: | ---: | ---: | :---: |',
    '| ' + r.sizeMB.toFixed(2) + ' | ' + r.lines + ' | ' + r.events + ' | ' + r.ms.toFixed(2) + ' | ' + r.mbPerSec.toFixed(2) + ' | ' + (r.cut ? 'yes' : 'no') + ' |',
    '',
    '## 3. Scene Frame Draw (500 nodes vs 16.67 ms 60 fps budget)',
    '',
    '| Look | Space | Nodes | Frames | Draw (ms/frame) | Median (ms) | Still (ms) | FPS | Headroom vs 16.67 ms |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |'
  ];

  for (const s of looks) {
    const sign = s.headroomMs >= 0 ? '+' : '';
    lines.push(
      '| `' + s.id + '` | `' + s.space + '` | ' + s.nodes + ' | ' + s.frames + ' | ' +
      s.msPerFrame.toFixed(3) + ' | ' + s.medianMsPerFrame.toFixed(3) + ' | ' + s.stillMsPerFrame.toFixed(3) + ' | ' +
      s.fps.toFixed(1) + ' | ' + sign + s.headroomMs.toFixed(3) + ' ms (' + sign + s.headroomPct.toFixed(1) + '%) |'
    );
  }
  lines.push('');
  return lines.join('\n');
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

function usage() {
  return [
    'Usage: node tools/bench.js [--json]',
    '',
    '  --json  Emit machine-readable JSON instead of Markdown tables'
  ].join('\n');
}

if (require.main === module) {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error('bench: ' + (error instanceof Error ? error.message : String(error)));
    console.error(usage());
    process.exit(1);
  }
  if (opts.help) {
    console.log(usage());
    process.exit(0);
  }
  runBenchmarks().then(report => {
    if (opts.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      process.stdout.write(formatMarkdown(report));
    }
  }, error => {
    console.error('bench:', error);
    process.exitCode = 1;
  });
}

module.exports = {
  benchHub,
  benchReplay,
  benchScene,
  runBenchmarks,
  formatMarkdown,
  parseArgs,
  buildHubPayloads,
  writeSyntheticTranscript,
  buildSceneModel,
  createMockCanvas,
  benchmarkLook,
  FRAME_BUDGET_MS,
  ROOT
};
