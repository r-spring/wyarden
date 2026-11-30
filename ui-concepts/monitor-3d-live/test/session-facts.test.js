// lib/session-facts.js: a session's model and effort from each tool's own record, and nothing else from it.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readFacts, WINDOW } = require('../lib/session-facts.js');

const lines = records => records.map(r => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n') + '\n';

test('each tool\'s newest model and effort; a cut line, a made-up model and a strange effort are passed over; a long last turn is read from the start', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wyf-'));
  try {
    const put = (name, text) => { const f = path.join(dir, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
    const claude = put('c.jsonl', lines([
      { type: 'assistant', effort: 'high', message: { model: 'claude-sonnet-5-5', content: 'secret words' } },
      { type: 'assistant', effort: 'xhigh', message: { model: 'claude-opus-5-5' } },
      { type: 'assistant', effort: 'Ultra Max!', message: { model: '<synthetic>' } },
      { type: 'user', message: { content: '{"model":"fake"}' } }, '{"type":"assist']));
    assert.deepEqual(await readFacts(claude, 'claude'), { model: 'claude-opus-5-5', effort: 'xhigh' });
    const codex = put('x.jsonl', lines([{ type: 'turn_context', payload: { model: 'gpt-6.2-astra', effort: 'max' } }, { type: 'response_item', payload: { model: 'nope' } }]));
    assert.deepEqual(await readFacts(codex, 'codex'), { model: 'gpt-6.2-astra', effort: 'max' });
    const grok = put('g/updates.jsonl', '{}\n');
    put('g/summary.json', JSON.stringify({ current_model_id: 'grok-4.7-build-fast', reasoning_effort: 'xhigh', title: 'kept here' }));
    assert.deepEqual(await readFacts(grok, 'grok'), { model: 'grok-4.7-build-fast', effort: 'xhigh' });
    const anti = put('a.jsonl', lines([{ step_index: 1, model: 'gemini-4-carbon-high', content: 'words' }]));
    assert.deepEqual(await readFacts(anti, 'antigravity'), { model: 'gemini-4-carbon-high' });
    // One long turn: the tail holds no turn_context, so the start is read.
    const long = put('long.jsonl', lines([{ type: 'turn_context', payload: { model: 'gpt-6.2-astra', effort: 'low' } }, { type: 'x', pad: 'y'.repeat(WINDOW + 10) }]));
    assert.deepEqual(await readFacts(long, 'codex'), { model: 'gpt-6.2-astra', effort: 'low' });
    for (const [file, agent] of [[path.join(dir, 'missing.jsonl'), 'claude'], [claude, 'other'], ['relative.jsonl', 'claude'], [dir, 'codex'], [7, 'claude']]) {
      assert.deepEqual(await readFacts(file, agent), {}, String(file) + ' ' + agent);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
