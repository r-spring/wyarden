// Tests for lib/replay-export.js: timeline markers and redacted `.wyarden-replay.json` export/import.
'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const replayExport = require('../lib/replay-export.js');

function baseEvent(over = {}) {
  return {
    v: 1,
    t: 1700000000000,
    agent: 'claude',
    session: 'b1_t1',
    ws: 'b1',
    ev: 'session.start',
    grade: 'derived',
    src: 'entomatica:replay',
    ...over
  };
}

function makeRichReplayEvents() {
  const s1 = 'b1_t1';
  const s2 = 'b1_t2';
  const t0 = 1700000000000;
  return [
    baseEvent({ t: t0, session: s1, ev: 'session.start', root: { name: 'proj' }, title: 'Investigate build' }),
    baseEvent({ t: t0 + 100, session: s1, ev: 'turn.start', turn: 'turn-1', chars: 42 }),
    baseEvent({ t: t0 + 200, session: s1, ev: 'tool.start', call: 'c-edit-1', tool: 'Edit', class: 'edit' }),
    baseEvent({ t: t0 + 250, session: s1, ev: 'resource.touch', call: 'c-edit-1', kind: 'file', op: 'write', path: 'src/app.js' }),
    baseEvent({ t: t0 + 300, session: s1, ev: 'tool.end', call: 'c-edit-1', tool: 'Edit', ok: true, ms: 100, msGrade: 'exact' }),
    baseEvent({ t: t0 + 400, session: s1, ev: 'tool.start', call: 'c-bash-1', tool: 'Bash', class: 'execute' }),
    baseEvent({ t: t0 + 500, session: s1, ev: 'wait.start', why: 'permission', tool: 'Bash' }),
    baseEvent({ t: t0 + 600, session: s1, ev: 'wait.end', why: 'permission', answer: 'allowed' }),
    baseEvent({ t: t0 + 700, session: s1, ev: 'tool.end', call: 'c-bash-1', ok: false, error: 'tool_error', ms: 300, msGrade: 'exact' }),
    baseEvent({ t: t0 + 800, session: s1, ev: 'subagent.start', sub: 'sub-1', type: 'Explore', parentCall: 'c-agent-1' }),
    baseEvent({ t: t0 + 900, session: s1, ev: 'mcp.start', call: 'c-mcp-1', server: 'docs', tool: 'search' }),
    baseEvent({ t: t0 + 1000, session: s1, ev: 'mcp.end', call: 'c-mcp-1', server: 'docs', tool: 'search', ok: false, error: 'tool_error' }),
    baseEvent({ t: t0 + 1100, session: s2, agent: 'codex', ev: 'session.start', root: { name: 'proj' } }),
    baseEvent({ t: t0 + 1200, session: s2, agent: 'codex', ev: 'tool.start', call: 'c-edit-2', tool: 'apply_patch', class: 'edit' }),
    baseEvent({ t: t0 + 1250, session: s1, ev: 'resource.touch', call: 'c-edit-1b', kind: 'file', op: 'write', path: 'src/app.js' }),
    baseEvent({ t: t0 + 1300, session: s2, agent: 'codex', ev: 'resource.touch', call: 'c-edit-2', kind: 'file', op: 'write', path: 'src/app.js' }),
    baseEvent({ t: t0 + 1400, session: s1, ev: 'subagent.stop', sub: 'sub-1', type: 'Explore' }),
    baseEvent({ t: t0 + 1500, session: s1, ev: 'turn.end', outcome: 'done', asks: false })
  ];
}

describe('lib/replay-export.js', () => {
  it('extracts failed, wait, subagent, and multi-session file clash markers with priority downsampling', () => {
    const events = makeRichReplayEvents();
    const markers = replayExport.extractMarkers(events);
    assert.deepEqual(markers.map(m => m.kind), ['wait', 'failed', 'subagent', 'failed', 'clash']);
    assert.equal(markers[0].label, 'Waiting for permission: Bash');
    assert.equal(markers[1].label, 'Failed: Bash');
    assert.equal(markers[2].label, 'Subagent: Explore');
    assert.equal(markers[3].label, 'Failed: docs / search');
    assert.match(markers[4].label, /File clash: src\/app\.js/);

    // Priority downsampling preserves clashes & failures over lower-priority waits/subagents
    const many = [
      ...Array.from({ length: 10 }, (_, i) => baseEvent({ t: i + 1, ev: 'subagent.start', sub: 'sub-' + i, type: 'Explore' })),
      baseEvent({ t: 50, ev: 'tool.end', call: 'c-err', tool: 'Bash', ok: false, error: 'tool_error' }),
      baseEvent({ t: 60, session: 'b1_t1', ev: 'resource.touch', kind: 'file', op: 'write', path: 'a.js' }),
      baseEvent({ t: 70, session: 'b1_t2', ev: 'resource.touch', kind: 'file', op: 'write', path: 'a.js' })
    ];
    const bounded = replayExport.extractMarkers(many, { maxMarkers: 2 });
    assert.equal(bounded.length, 2);
    assert.deepEqual(bounded.map(m => m.kind), ['failed', 'clash']);
  });

  it('redacts raw prompts/secrets/paths on buildBundle and strips tampered fields on parseReplayBundle', () => {
    const dirtyEvents = [
      {
        ...baseEvent({ ev: 'session.start', title: 'A'.repeat(120) }),
        prompt: 'RAW_PROMPT_SECRET',
        thinking: 'RAW_THINKING_SECRET'
      },
      {
        ...baseEvent({ ev: 'tool.start', call: '/secret/call/SECRET_CALL', tool: 'curl -H "Authorization: Bearer SECRET_BEARER"', class: 'execute' }),
        command: 'RAW_CMD_SECRET',
        output: 'RAW_OUTPUT_SECRET'
      },
      {
        ...baseEvent({ ev: 'resource.touch', kind: 'url', op: 'read', url: 'https://user:SECRET_PASS@docs.example.com/path/page?token=SECRET_QUERY#SECRET_FRAG' }),
        html: 'HTML_SECRET'
      },
      {
        ...baseEvent({ ev: 'tool.end', call: 'c-fail', tool: 'Bash', ok: false, error: 'RAW_STDERR_SECRET_TOKEN' }),
        tool_response: { stderr: 'SECRET_STDERR' }
      },
      { v: 1, ev: 'not.a.real.event', t: 10, agent: 'claude', session: 's1', grade: 'exact' }
    ];

    const bundle = replayExport.buildBundle(dirtyEvents, { title: 'T'.repeat(100), secretField: 'TOP_SECRET' });
    assert.equal(bundle.events.length, 4);
    assert.equal(bundle.title.length, 80);
    const serialized = JSON.stringify(bundle);
    for (const secret of ['RAW_PROMPT_SECRET', 'RAW_THINKING_SECRET', 'RAW_CMD_SECRET', 'RAW_OUTPUT_SECRET',
      'SECRET_CALL', 'SECRET_BEARER', 'SECRET_PASS', 'SECRET_QUERY', 'SECRET_FRAG', 'HTML_SECRET',
      'RAW_STDERR_SECRET_TOKEN', 'SECRET_STDERR', 'TOP_SECRET']) {
      assert.ok(!serialized.includes(secret), 'secret leaked: ' + secret);
    }
    assert.equal(bundle.events[2].url, 'https://docs.example.com/path/page');
    assert.equal(bundle.events[3].error, 'tool_error');

    const tamperedJson = JSON.stringify({
      v: 1, kind: 'wyarden-replay', exportedAt: '2026-12-07T19:00:00.000Z', title: 'Clean',
      extraMetaSecret: 'META_SECRET',
      events: [{ ...bundle.events[0], prompt: 'IMPORTED_SECRET' }]
    });
    const parsed = replayExport.parseReplayBundle(tamperedJson);
    assert.ok(!JSON.stringify(parsed).includes('META_SECRET'));
    assert.ok(!JSON.stringify(parsed).includes('IMPORTED_SECRET'));
  });

  it('rejects prototype pollution, oversized payloads, invalid headers, and unsafe paths on import', () => {
    assert.throws(() => replayExport.parseReplayBundle(''));
    assert.throws(() => replayExport.parseReplayBundle('{"v":1,"kind":"wyarden-replay","exportedAt":"2026-12-07T00:00:00Z","__proto__":{"x":1},"events":[]}'));
    assert.throws(() => replayExport.parseReplayBundle(JSON.stringify(replayExport.buildBundle([baseEvent()])), { maxBytes: 10 }), /exceeds/);
    const badPath = JSON.stringify({
      v: 1, kind: 'wyarden-replay', exportedAt: '2026-12-07T00:00:00Z',
      events: [baseEvent({ ev: 'resource.touch', kind: 'file', op: 'read', path: '/etc/passwd' })]
    });
    assert.throws(() => replayExport.parseReplayBundle(badPath), /invalid event/);
    assert.equal(replayExport.defaultFilename({ title: 'My Session #1!' }), 'my-session-1.wyarden-replay.json');
  });
});
