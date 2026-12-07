// lib/session-facts.js: a session's model, effort and context size from each tool's own record, and nothing else from it.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readFacts, readInstructions, contextWindowFor, WINDOW } = require('../lib/session-facts.js');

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

test('how full each tool\'s context is: the newest record that says it; a reply with no tokens and a strange count are passed over; known models supply contextMax when the record does not', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wyf-'));
  try {
    const put = (name, text) => { const f = path.join(dir, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
    const claude = put('c.jsonl', lines([
      { type: 'assistant', effort: 'xhigh', message: { model: 'claude-opus-5-5', usage: { input_tokens: 10, cache_creation_input_tokens: 2000, cache_read_input_tokens: 40000, output_tokens: 500 } } },
      { type: 'assistant', message: { model: '<synthetic>', usage: { input_tokens: 0, output_tokens: 0 } } }]));
    assert.deepEqual(await readFacts(claude, 'claude'), { model: 'claude-opus-5-5', effort: 'xhigh', context: 42510, contextMax: 200000 });
    const codex = put('x.jsonl', lines([
      { type: 'turn_context', payload: { model: 'gpt-6.2-astra', effort: 'max' } },
      { type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { total_tokens: 64000 }, model_context_window: 256000 } } },
      { type: 'event_msg', payload: { type: 'token_count', info: null } }]));
    assert.deepEqual(await readFacts(codex, 'codex'), { model: 'gpt-6.2-astra', effort: 'max', context: 64000, contextMax: 256000 });
    const grok = put('g/updates.jsonl', lines([{ params: { _meta: { totalTokens: 9000 } } }, { params: { _meta: { totalTokens: -4 } } }]));
    put('g/summary.json', JSON.stringify({ current_model_id: 'grok-4.7-build-fast' }));
    assert.deepEqual(await readFacts(grok, 'grok'), { model: 'grok-4.7-build-fast', context: 9000, contextMax: 256000 });
    const anti = put('a.jsonl', lines([{ model: 'gemini-4-carbon-high', input_tokens: 1200, cache_read_tokens: 300, output_tokens: 50 }]));
    assert.deepEqual(await readFacts(anti, 'antigravity'), { model: 'gemini-4-carbon-high', context: 1550, contextMax: 1000000 });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Gemini CLI tokens: total when positive safe integer, sum of parts otherwise, $set.messages, and invalid records passed over', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wyf-'));
  try {
    const put = (name, text) => { const f = path.join(dir, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
    const total = put('g-total.jsonl', lines([
      { type: 'user', content: 'SECRET PROMPT', tokens: { total: 99999 } },
      { type: 'gemini', model: 'gemini-2.5-pro', content: 'SECRET REPLY', tokens: { input: 8000, output: 1200, cached: 500, thoughts: 250, tool: 50, total: 10000 } },
      { type: 'gemini', model: 'gemini-2.5-pro', tokens: { total: 0 } },
      { type: 'gemini', model: 'gemini-2.5-pro', tokens: null },
      { type: 'user', tokens: { total: 88888 } }]));
    const totalFacts = await readFacts(total, 'gemini');
    assert.deepEqual(totalFacts, { model: 'gemini-2.5-pro', context: 10000, contextMax: 1000000 });
    assert.ok(!JSON.stringify(totalFacts).includes('SECRET'));

    const summed = put('g-sum.jsonl', lines([
      { type: 'gemini', model: 'gemini-2.5-flash', tokens: { input: 3000, output: 400, cached: 200, thoughts: 100, tool: 50 } },
      { type: 'gemini', model: 'gemini-2.5-flash', tokens: { total: 2e9, input: 100 } },
      { type: 'gemini', model: 'gemini-2.5-flash', tokens: [1, 2, 3] }]));
    assert.deepEqual(await readFacts(summed, 'gemini'), { model: 'gemini-2.5-flash', context: 3750, contextMax: 1000000 });

    const zeroTotalFallback = put('g-zero-total.jsonl', lines([
      { type: 'gemini', model: 'gemini-3.1-pro-preview', tokens: { total: 0, input: 1000, output: 250, cached: -5, thoughts: 'bad', tool: 50 } }]));
    assert.deepEqual(await readFacts(zeroTotalFallback, 'gemini'), { model: 'gemini-3.1-pro-preview', context: 1300, contextMax: 1000000 });

    const viaSet = put('g-set.jsonl', lines([
      { type: 'gemini', model: 'gemini-2.5-pro', tokens: { total: 1200 } },
      { $set: { messages: [
        { type: 'user', content: 'SECRET', tokens: { total: 77777 } },
        { type: 'gemini', model: 'gemini-3-flash', tokens: { input: 2000, output: 300, cached: 100, thoughts: 50, tool: 25, total: 2475 } },
        { type: 'gemini', model: 'gemini-3-flash', tokens: { total: 0 } }
      ] } },
      { $set: { tokens: { total: 55555 } } }]));
    assert.deepEqual(await readFacts(viaSet, 'gemini'), { model: 'gemini-3-flash', context: 2475, contextMax: 1000000 });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('contextWindowFor maps documented model families and returns undefined for unknown models', () => {
  const cases = [
    ['claude-opus-4-6[1m]', 1000000],
    ['claude-sonnet-4-5-1m', 1000000],
    ['CLAUDE-OPUS-4-7[1M]', 1000000],
    ['claude-opus-5-5', 200000],
    ['claude-sonnet-4-5-20250929', 200000],
    ['claude-haiku-4-5', 200000],
    ['claude-3-5-sonnet-20241022', 200000],
    ['claude-4-sonnet', 200000],
    ['claude-5-opus', 200000],
    ['gemini-2.5-pro', 1000000],
    ['gemini-2.0-flash', 1000000],
    ['gemini-3.1-pro-high', 1000000],
    ['gemini-4-carbon-high', 1000000],
    ['gemini-pro', 1000000],
    ['gemini-flash-lite', 1000000],
    ['grok-4-fast', 2000000],
    ['grok-4-fast-reasoning', 2000000],
    ['grok-4.1-fast', 2000000],
    ['grok-code-fast-1', 256000],
    ['grok-4', 256000],
    ['grok-4.7-build-fast', 256000],
    ['grok-3', 131072],
    ['grok-3-mini', 131072],
    ['gpt-5', 400000],
    ['gpt-5.2-codex', 400000],
    ['gpt-4.1', 1047576],
    ['gpt-4.1-mini', 1047576],
    ['o3', 200000],
    ['o3-mini', 200000],
    ['o4-mini', 200000],
    ['gpt-6.2-astra', undefined],
    ['example-model', undefined],
    ['claude-2.1', undefined],
    ['gemini-1.0-pro', undefined],
    ['model-1mb', undefined],
    ['<synthetic>', undefined],
    ['', undefined],
    [null, undefined],
    [undefined, undefined],
    [42, undefined]
  ];
  for (const [model, expected] of cases) assert.equal(contextWindowFor(model), expected, String(model));
});

test('contextMax precedence and guardrails: explicit Codex window always wins, context > known window is never shown, and unknown models omit contextMax', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wyf-'));
  try {
    const put = (name, text) => { const f = path.join(dir, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
    const codexExplicit = put('cx-explicit.jsonl', lines([
      { type: 'turn_context', payload: { model: 'gpt-5', effort: 'high' } },
      { type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { total_tokens: 50000 }, model_context_window: 272000 } } }]));
    assert.deepEqual(await readFacts(codexExplicit, 'codex'), { model: 'gpt-5', effort: 'high', context: 50000, contextMax: 272000 });

    const codexFallback = put('cx-fallback.jsonl', lines([
      { type: 'turn_context', payload: { model: 'gpt-5-codex', effort: 'medium' } },
      { type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { total_tokens: 50000 } } } }]));
    assert.deepEqual(await readFacts(codexFallback, 'codex'), { model: 'gpt-5-codex', effort: 'medium', context: 50000, contextMax: 400000 });

    const overflow = put('c-overflow.jsonl', lines([
      { type: 'assistant', message: { model: 'claude-opus-5-5', usage: { input_tokens: 250000, output_tokens: 1000 } } }]));
    assert.deepEqual(await readFacts(overflow, 'claude'), { model: 'claude-opus-5-5', context: 251000 });

    const exact = put('c-exact.jsonl', lines([
      { type: 'assistant', message: { model: 'claude-opus-5-5', usage: { input_tokens: 199000, output_tokens: 1000 } } }]));
    assert.deepEqual(await readFacts(exact, 'claude'), { model: 'claude-opus-5-5', context: 200000, contextMax: 200000 });

    const claude1m = put('c-1m.jsonl', lines([
      { type: 'assistant', message: { model: 'claude-opus-4-6[1m]', usage: { input_tokens: 250000, output_tokens: 1000 } } }]));
    assert.deepEqual(await readFacts(claude1m, 'claude'), { model: 'claude-opus-4-6[1m]', context: 251000, contextMax: 1000000 });

    const unknown = put('g-unknown.jsonl', lines([
      { type: 'gemini', model: 'example-model', tokens: { total: 4000 } }]));
    assert.deepEqual(await readFacts(unknown, 'gemini'), { model: 'example-model', context: 4000 });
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