// lib/replay.js: the ended sessions on disk, named by their records' titles; and one, replayed as the hub's events.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { listRecent, readReplay } = require('../lib/replay.js');
const fx = require('./fixtures/replay-record.js');

test('the recent list: newest first, named by the record\'s title or else its folder, never its prompt; a live session is left out', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wyr-'));
  try {
    const a = fx.write(dir);
    const other = '11111111-2222-4333-8444-555555555555';
    const b = fx.write(dir, other, 'second');
    fs.writeFileSync(b.file, fs.readFileSync(b.file, 'utf8').replace(/\{"type":"ai-title".*\n$/, '') + JSON.stringify({ type: 'custom-title', customTitle: 'Renamed by its owner', sessionId: other }) + '\n');
    fs.utimesSync(a.file, new Date(a.t1 + 60000), new Date(a.t1 + 60000));
    fs.utimesSync(b.file, new Date(a.t1 + 120000), new Date(a.t1 + 120000));
    fs.writeFileSync(path.join(path.dirname(a.file), 'not-a-session.jsonl'), '{}\n');
    const list = await listRecent({ dirs: [a.config], live: new Set() });
    assert.deepEqual(list.map(r => [r.session, r.title, r.folder, r.started]), [[other, 'Renamed by its owner', 'second', a.t1], [a.session, 'Fix the invented bug', 'proj', a.t1]]);
    assert.ok(!JSON.stringify(list).includes('invented prompt'));
    assert.deepEqual((await listRecent({ dirs: [a.config], live: new Set([other]) })).map(r => r.session), [a.session], 'a live session is not offered');
    assert.deepEqual(await listRecent({ dirs: [path.join(dir, 'missing')], live: new Set() }), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a replay: the hub\'s own events with the record\'s times, the model it names, a failed call, and no result text', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wyr-'));
  try {
    const { file, session, t1 } = fx.write(dir);
    const { events, cut } = await readReplay(file, session);
    assert.equal(cut, false);
    const starts = events.filter(e => e.ev === 'tool.start'), ends = events.filter(e => e.ev === 'tool.end');
    assert.deepEqual(starts.map(e => [e.tool, e.t]), [['Read', t1 + 1000], ['Bash', t1 + 4000]]);
    assert.deepEqual(ends.map(e => [e.tool, e.ok, e.t]), [['Read', true, t1 + 2000], ['Bash', false, t1 + 9000]]);
    assert.ok(events.some(e => e.ev === 'session.info' && e.model === 'claude-opus-5-5'), 'the model the record names');
    assert.ok(events.every(e => e.agent === 'claude' && e.session === session && e.grade === 'derived'));
    assert.ok(!JSON.stringify(events).includes('SECRET'), 'no result text');
    await assert.rejects(readReplay('relative.jsonl', session));
    await assert.rejects(readReplay(file, 'not a session id'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
