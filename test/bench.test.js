// Tests for tools/bench.js: exports, CLI --json and Markdown output, finite metrics, and 500-node targets.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const path = require('node:path');

const bench = require('../tools/bench.js');

const execFileAsync = promisify(execFile);
const BENCH_PATH = path.join(__dirname, '..', 'tools', 'bench.js');
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

function assertFinitePositive(value, name) {
  assert.equal(typeof value, 'number', name + ' must be a number');
  assert.ok(Number.isFinite(value) && value > 0, name + ' must be finite and > 0, got ' + value);
}

function assertReportShape(report) {
  assert.equal(typeof report.node, 'string');
  assert.equal(typeof report.platform, 'string');
  assert.equal(typeof report.timestamp, 'string');

  // 1. Hub benchmark
  assert.equal(report.hub.sessions, 12);
  assert.ok(report.hub.nodes >= 500, 'hub benchmark should produce 500+ nodes, got ' + report.hub.nodes);
  assert.equal(report.hub.rejected, 0, 'hub benchmark should produce zero rejected events');
  assertFinitePositive(report.hub.events, 'hub.events');
  assertFinitePositive(report.hub.totalMs, 'hub.totalMs');
  assertFinitePositive(report.hub.eventsPerSec, 'hub.eventsPerSec');
  assertFinitePositive(report.hub.heapUsedMB, 'hub.heapUsedMB');
  assertFinitePositive(report.hub.rssMB, 'hub.rssMB');

  // 2. Replay benchmark
  assert.ok(report.replay.bytes >= 2 * 1024 * 1024, 'replay transcript should be multi-MiB, got ' + report.replay.bytes);
  assert.equal(report.replay.cut, false, 'replay should not hit cut limit');
  assertFinitePositive(report.replay.sizeMB, 'replay.sizeMB');
  assertFinitePositive(report.replay.events, 'replay.events');
  assertFinitePositive(report.replay.ms, 'replay.ms');
  assertFinitePositive(report.replay.mbPerSec, 'replay.mbPerSec');

  // 3. Scene benchmark
  assert.equal(report.scene.targetNodes, 500);
  assert.ok(report.scene.actualNodes >= 500);
  assert.equal(report.scene.budgetMs, 16.67);
  for (const id of ['nexus', 'skyline']) {
    const entry = report.scene.looks[id];
    assert.ok(entry, 'missing scene look ' + id);
    assert.equal(entry.id, id);
    assert.ok(entry.nodes >= 500, id + ' should draw 500 nodes, got ' + entry.nodes);
    assertFinitePositive(entry.msPerFrame, id + '.msPerFrame');
    assertFinitePositive(entry.medianMsPerFrame, id + '.medianMsPerFrame');
    assertFinitePositive(entry.stillMsPerFrame, id + '.stillMsPerFrame');
    assertFinitePositive(entry.fps, id + '.fps');
    assert.equal(typeof entry.headroomMs, 'number');
    assert.ok(Number.isFinite(entry.headroomMs), id + '.headroomMs must be finite');
    assert.equal(typeof entry.headroomPct, 'number');
    assert.ok(Number.isFinite(entry.headroomPct), id + '.headroomPct must be finite');
  }
}

test('tools/bench.js exported runBenchmarks and formatMarkdown produce valid metrics', async () => {
  const report = await bench.runBenchmarks({
    hub: { callsPerSession: 60, uniqueFilesPerSession: 36 },
    replay: { targetBytes: 2.2 * 1024 * 1024 },
    scene: { frames: 20 }
  });
  assertReportShape(report);
  const md = bench.formatMarkdown(report);
  assert.match(md, /## 1\. Hub Ingest/);
  assert.match(md, /## 2\. Transcript Replay/);
  assert.match(md, /## 3\. Scene Frame Draw/);
  assert.match(md, /`nexus`/);
  assert.match(md, /`skyline`/);
});

test('tools/bench.js CLI supports --json and Markdown output', async () => {
  const jsonRun = await execFileAsync(process.execPath, [BENCH_PATH, '--json'], { cwd: REPO_ROOT, maxBuffer: 1024 * 1024 });
  const parsed = JSON.parse(jsonRun.stdout);
  assertReportShape(parsed);

  const mdRun = await execFileAsync(process.execPath, [BENCH_PATH], { cwd: REPO_ROOT, maxBuffer: 1024 * 1024 });
  assert.match(mdRun.stdout, /^# Wyarden 3D Monitor — Synthetic Benchmarks/);
  assert.match(mdRun.stdout, /16\.67 ms/);
});
