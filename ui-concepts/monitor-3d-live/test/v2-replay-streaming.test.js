// @ts-check
'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const replay = require('../lib/replay.js');
const { MonitorView } = require('../lib/view.js');

const ROOT = path.resolve(__dirname, '..');

describe('v2 streaming replay, size warning, and live tail join', () => {
  it('exposes LARGE_FILE_BYTES and new streaming helpers while keeping EVENTS_MAX intact', () => {
    assert.equal(replay.EVENTS_MAX, 20000);
    assert.equal(replay.LARGE_FILE_BYTES, 50 * 1024 * 1024);
    for (const fn of ['listRecent', 'readReplay', 'streamReplay', 'checkReplaySize', 'joinLiveTail', 'liveSessionKeys']) {
      assert.equal(typeof replay[fn], 'function', fn);
    }
  });

  it('checkReplaySize distinguishes below/above threshold and rejects directories and symlinks', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wyr-size-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'sample.jsonl');
    fs.writeFileSync(file, 'x'.repeat(2048));

    const below = await replay.checkReplaySize(file, 4096);
    assert.equal(below.sizeBytes, 2048);
    assert.equal(below.exceedsThreshold, false);
    assert.ok(below.estimatedLoadMs >= 1);
    assert.deepEqual(below.choices, ['all', 'last-hour', 'cancel']);

    const above = await replay.checkReplaySize(file, 1024);
    assert.equal(above.sizeBytes, 2048);
    assert.equal(above.exceedsThreshold, true);
    assert.deepEqual(above.choices, ['all', 'last-hour', 'cancel']);

    await assert.rejects(replay.checkReplaySize(dir, 1024));
    const link = path.join(dir, 'link.jsonl');
    let linked = false;
    try { fs.symlinkSync(file, link); linked = true; } catch { /* symlinks restricted on this Windows account */ }
    if (linked) await assert.rejects(replay.checkReplaySize(link, 1024));
  });

  it('streamReplay lifts the 20,000-event cap and streams 20,500 lines', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wyr-stream-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'many.jsonl');
    const total = 20500;
    const base = 1700000000000;
    const lines = new Array(total);
    for (let i = 0; i < total; i++) {
      lines[i] = `{"ev":"tool.start","agent":"claude","session":"sess-many","call":"c-${i}","t":${base + i}}`;
    }
    fs.writeFileSync(file, lines.join('\n') + '\n');

    let cbCount = 0;
    const res = await replay.streamReplay(file, 'sess-many', { onEvent: () => { cbCount++; } });
    assert.equal(res.mode, 'all');
    assert.equal(res.skipped, 0);
    assert.equal(res.totalCount, total);
    assert.equal(res.events.length, total);
    assert.equal(cbCount, total);
    assert.equal(res.lastAt, base + total - 1);

    const capped = await replay.streamReplay(file, 'sess-many', { maxEvents: 100 });
    assert.equal(capped.totalCount, total);
    assert.equal(capped.events.length, 100);
    assert.equal(capped.events[0].call, `c-${total - 100}`);
  });

  it('streamReplay mode last-hour skips records older than mtimeMs - 3600000 and malformed lines', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wyr-hour-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'window.jsonl');
    const mtime = Date.parse('2026-10-01T12:00:00.000Z');
    const rows = [
      JSON.stringify({ ev: 'tool.start', call: 'old-1', t: mtime - 4000_000 }),
      '{not-json',
      JSON.stringify({ ev: 'tool.start', call: 'edge-old', t: mtime - 3600_001 }),
      JSON.stringify({ ev: 'tool.start', call: 'edge-in', t: mtime - 3600_000 }),
      JSON.stringify({ ev: 'tool.end', call: 'recent-1', t: mtime - 1000 })
    ];
    fs.writeFileSync(file, rows.join('\n') + '\n');
    fs.utimesSync(file, new Date(mtime), new Date(mtime));

    const res = await replay.streamReplay(file, 'sess-hour', { mode: 'last-hour' });
    assert.equal(res.mode, 'last-hour');
    assert.equal(res.skipped, 3);
    assert.equal(res.totalCount, 2);
    assert.deepEqual(res.events.map(e => e.call), ['edge-in', 'recent-1']);
    assert.equal(res.lastAt, mtime - 1000);
  });

  it('joinLiveTail deduplicates overlapping call/process/id/ev@t events and sorts chronologically', () => {
    const history = [
      { agent: 'claude', session: 's1', ev: 'tool.start', call: 'c1', t: 200, src: 'history' },
      { agent: 'claude', session: 's1', ev: 'process.start', processId: 'p1', t: 100, src: 'history' },
      { agent: 'claude', session: 's1', ev: 'note', id: 'evt-9', t: 150, src: 'history' },
      { agent: 'claude', session: 's1', ev: 'turn.start', t: 50, src: 'history' }
    ];
    const live = [
      { agent: 'claude', session: 's1', ev: 'tool.start', call: 'c1', t: 205, src: 'live' },
      { agent: 'claude', session: 's1', ev: 'tool.end', call: 'c1', t: 300, src: 'live' },
      { agent: 'claude', session: 's1', ev: 'process.start', processId: 'p1', t: 100, src: 'live' },
      { agent: 'claude', session: 's1', ev: 'process.end', processId: 'p1', t: 350, src: 'live' },
      { agent: 'claude', session: 's1', ev: 'note', id: 'evt-9', t: 150, src: 'live' },
      { agent: 'claude', session: 's1', ev: 'turn.start', t: 50, src: 'live' }
    ];
    const merged = replay.joinLiveTail(history, live);
    assert.equal(merged.length, 6);
    assert.deepEqual(
      merged.map(e => `${e.ev}:${e.call || e.processId || e.id || ''}:${e.src}`),
      [
        'turn.start::live',
        'process.start:p1:live',
        'note:evt-9:live',
        'tool.start:c1:live',
        'tool.end:c1:live',
        'process.end:p1:live'
      ]
    );
  });

  it('MonitorView wires optional Entomatica hooks and package.json keeps collectors opt-in OFF', async () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const props = pkg.contributes.configuration.properties;
    assert.equal(props['wyardenMonitor.collectors.autoUpdate'].default, false);
    assert.equal(props['wyardenMonitor.entomatica.enabled'].default, true);
    assert.equal(props['wyardenMonitor.entomatica.enabled'].scope, 'application');
    assert.equal(props['wyardenMonitor.replay.largeFileMB'].default, 50);
    assert.equal(props['wyardenMonitor.replay.largeFileMB'].minimum, 1);
    assert.equal(props['wyardenMonitor.replay.largeFileMB'].maximum, 1000);
    assert.equal(props['wyardenMonitor.replay.largeFileMB'].scope, 'application');

    const calls = [];
    const adapter = {
      focusSession: async (...a) => { calls.push(['focusSession', ...a]); return { ok: true }; },
      focusFile: async (...a) => { calls.push(['focusFile', ...a]); return { ok: true }; },
      inspectConversation: async (...a) => { calls.push(['conversation', ...a]); return { items: [] }; },
      inspectTerminal: async (...a) => { calls.push(['terminal', ...a]); return { lines: [] }; },
      inspectTool: async (...a) => { calls.push(['tool', ...a]); return { ok: true }; },
      inspectFileDiff: async (...a) => { calls.push(['file-diff', ...a]); return { diff: '' }; },
      updateSlot: async (...a) => { calls.push(['slot', ...a]); }
    };
    const view = new MonitorView(
      { workspace: {}, ViewColumn: { One: 1 } },
      { extensionUri: {}, workspaceState: { get: () => undefined, update: async () => {} } },
      { client: { role: 'client', update() {}, resolve: async () => null }, folders: () => [], collectors: () => ({}), log: () => {}, entomatica: adapter }
    );
    await view.focusEntomaticaSession('b1', 't1', 'ag1');
    await view.focusEntomaticaFile('b1', 't1', 'src/a.js', 'diff');
    await view.inspectEntomatica('conversation', { boardId: 'b1', taskId: 't1', agentId: 'ag1', cursor: '0', limit: 20 });
    await view.inspectEntomatica('terminal', { boardId: 'b1', taskId: 't1', lines: 50 });
    await view.inspectEntomatica('tool', { boardId: 'b1', taskId: 't1', callId: 'c1' });
    await view.inspectEntomatica('file-diff', { boardId: 'b1', taskId: 't1', path: 'src/a.js' });
    assert.equal(view.publishEntomaticaSlots({ idle: 2, wait: 1, clash: 1, cardBadges: [{ taskId: 't1', label: '<b>clash</b>', kind: 'clash' }] }), true);

    assert.deepEqual(calls[0], ['focusSession', 'b1', 't1', 'ag1']);
    assert.deepEqual(calls[1], ['focusFile', 'b1', 't1', 'src/a.js', 'diff']);
    assert.deepEqual(calls[2], ['conversation', 'b1', 't1', 'ag1', '0', 20]);
    assert.deepEqual(calls[3], ['terminal', 'b1', 't1', 50]);
    assert.deepEqual(calls[4], ['tool', 'b1', 't1', 'c1']);
    assert.deepEqual(calls[5], ['file-diff', 'b1', 't1', 'src/a.js']);
    assert.equal(calls[6][1], 'status-pill');
    assert.equal(calls[6][2].mount, 'bar.pill');
    assert.equal(calls[6][2].text, '3D · 2 idle · 1 wait · 1 clash');
    assert.equal(calls[7][1], 'clash-badge');
    assert.equal(calls[7][2].mount, 'card.badge');
    assert.equal(calls[7][2].badges[0].label, 'bclash/b');
  });
});
