// lib/session-facts.js: a session's model, effort and context size from each tool's own record, and nothing else from it.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readFacts, readInstructions, WINDOW } = require('../lib/session-facts.js');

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

test('how full each tool\'s context is: the newest record that says it; a reply with no tokens and a strange count are passed over; only Codex says the size', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wyf-'));
  try {
    const put = (name, text) => { const f = path.join(dir, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
    const claude = put('c.jsonl', lines([
      { type: 'assistant', effort: 'xhigh', message: { model: 'claude-opus-5-5', usage: { input_tokens: 10, cache_creation_input_tokens: 2000, cache_read_input_tokens: 40000, output_tokens: 500 } } },
      { type: 'assistant', message: { model: '<synthetic>', usage: { input_tokens: 0, output_tokens: 0 } } }]));
    assert.deepEqual(await readFacts(claude, 'claude'), { model: 'claude-opus-5-5', effort: 'xhigh', context: 42510 });
    const codex = put('x.jsonl', lines([
      { type: 'turn_context', payload: { model: 'gpt-6.2-astra', effort: 'max' } },
      { type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { total_tokens: 64000 }, model_context_window: 256000 } } },
      { type: 'event_msg', payload: { type: 'token_count', info: null } }]));
    assert.deepEqual(await readFacts(codex, 'codex'), { model: 'gpt-6.2-astra', effort: 'max', context: 64000, contextMax: 256000 });
    const grok = put('g/updates.jsonl', lines([{ params: { _meta: { totalTokens: 9000 } } }, { params: { _meta: { totalTokens: -4 } } }]));
    put('g/summary.json', JSON.stringify({ current_model_id: 'grok-4.7-build-fast' }));
    assert.deepEqual(await readFacts(grok, 'grok'), { model: 'grok-4.7-build-fast', context: 9000 });
    const anti = put('a.jsonl', lines([{ model: 'gemini-4-carbon-high', input_tokens: 1200, cache_read_tokens: 300, output_tokens: 50 }]));
    assert.deepEqual(await readFacts(anti, 'antigravity'), { model: 'gemini-4-carbon-high', context: 1550 });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the instruction files a record names: their paths and nothing else, the start once and then only what is new; Grok\'s list beside its record', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wyf-'));
  try {
    const put = (name, text) => { const f = path.join(dir, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
    const A = path.join(dir, 'proj', 'CLAUDE.md'), B = path.join(dir, 'home', 'CLAUDE.md'), D = path.join(dir, 'proj', 'sub', 'CLAUDE.md'), E = path.join(dir, 'proj', 'late', 'AGENTS.md');
    const at = Date.parse('2026-01-02T03:04:05.000Z');
    const row = (files, extra) => Object.assign({ type: 'attachment', sessionId: 's', timestamp: '2026-01-02T03:04:05.000Z',
      attachment: { type: 'instructions', reason: 'session_start', files: files.map(p => ({ path: p, type: 'Project', content: 'SECRET RULES' })) } }, extra);
    const file = put('c.jsonl', lines([
      row([A, B]),
      { type: 'user', message: { content: 'a mention is not a list: {"type":"instructions","files":[{"path":"' + D.replace(/\\/g, '/') + '"}]}' } },
      row([D], { isSidechain: true }),
      { type: 'attachment', attachment: { type: 'instructions', files: [{ path: 'relative/CLAUDE.md' }, { path: 7 }, null] } }
    ]));
    const state = {};
    const first = await readInstructions(file, 'claude', state);
    assert.deepEqual(first, [{ path: A, at }, { path: B, at }], 'a subagent\'s row, a mention in a text, and a path that is not absolute give none');
    assert.ok(!JSON.stringify(first).includes('SECRET'), 'no content');
    assert.deepEqual(await readInstructions(file, 'claude', state), [], 'nothing new');
    const next = JSON.stringify(row([D]));
    fs.appendFileSync(file, next.slice(0, 40));
    assert.deepEqual(await readInstructions(file, 'claude', state), [], 'a line still being written waits for its end');
    fs.appendFileSync(file, next.slice(40) + '\n');
    assert.deepEqual(await readInstructions(file, 'claude', state), [{ path: D, at }]);
    // More than one look's worth was added: the part jumped over is not read, the newest part is.
    fs.appendFileSync(file, lines([{ type: 'x', pad: 'y'.repeat(4 * 1024 * 1024 + 10) }, row([E])]));
    assert.deepEqual(await readInstructions(file, 'claude', state), [{ path: E, at }]);
    // A long record seen for the first time: its start (the first three are there), then its end.
    assert.deepEqual((await readInstructions(file, 'claude', {})).map(x => x.path), [A, B, D, E]);

    const grok = put('g/updates.jsonl', '{}\n');
    put('g/prompt_context.json', JSON.stringify({ agents_md_files: [{ file_path: A, file_name: 'CLAUDE.md', content: 'SECRET RULES', source: 'project' }, { file_path: 'AGENTS.md' }] }));
    const seen = {};
    assert.deepEqual(await readInstructions(grok, 'grok', seen), [{ path: A }]);
    assert.deepEqual(await readInstructions(grok, 'grok', seen), [], 'an unchanged list is not read again');
    for (const [f, agent, st] of [[file, 'codex', {}], [file, 'antigravity', {}], [path.join(dir, 'missing.jsonl'), 'claude', {}], [file, 'claude', null], ['relative.jsonl', 'claude', {}]]) {
      assert.deepEqual(await readInstructions(f, agent, st), [], String(f) + ' ' + agent);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});