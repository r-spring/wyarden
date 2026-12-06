// An invented Claude Code session record for the replay tests: a config folder with one transcript in it,
// as the CLI lays them out (<config>/projects/<folder>/<session>.jsonl). Two calls, one failed; a title; a secret result.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const SESSION = '0f1e2d3c-4b5a-4968-8776-655443322110';
const T1 = '2026-01-02T03:04:05.000Z';

function lines(cwd, session) {
  const at = s => new Date(Date.parse(T1) + s * 1000).toISOString();
  const base = (s, extra) => Object.assign({ sessionId: session, cwd, timestamp: at(s) }, extra);
  return [
    base(0, { type: 'user', message: { content: 'an invented prompt that must not name the entry' } }),
    base(1, { type: 'assistant', message: { model: 'claude-opus-5-5', usage: { input_tokens: 100, output_tokens: 20 },
      content: [{ type: 'tool_use', id: 'toolu_01', name: 'Read', input: { file_path: path.join(cwd, 'notes.txt') } }] } }),
    base(2, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_01', content: 'SECRET FILE TEXT' }] } }),
    base(4, { type: 'assistant', message: { model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: 'toolu_02', name: 'Bash', input: { command: 'make check' } }] } }),
    base(9, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_02', content: 'failed', is_error: true }] } }),
    { type: 'ai-title', aiTitle: 'Fix the invented bug', sessionId: session }
  ].map(r => JSON.stringify(r)).join('\n') + '\n';
}

/** Writes the record under `dir`: { config, file, session, cwd, t1 }. `dir` is the session's folder too. */
function write(dir, session = SESSION, folder = 'proj') {
  const cwd = path.join(dir, folder);
  fs.mkdirSync(cwd, { recursive: true });
  fs.writeFileSync(path.join(cwd, 'notes.txt'), 'notes');
  const config = path.join(dir, 'config'), projects = path.join(config, 'projects', 'invented-' + folder);
  fs.mkdirSync(projects, { recursive: true });
  const file = path.join(projects, session + '.jsonl');
  fs.writeFileSync(file, lines(cwd, session));
  return { config, file, session, cwd, t1: Date.parse(T1) };
}

module.exports = { write, SESSION };
