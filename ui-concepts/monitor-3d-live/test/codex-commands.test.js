'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { MonitorView } = require('../lib/view.js');
const M = require('../media/model.js');
const { findBrowser, Harness } = require('./page-harness.js');

const browser = findBrowser();

test('Codex Bash shows the matching command below each observed call', { timeout: 30000, skip: !browser.path && browser.why }, async t => {
  const session = 'example-codex-session';
  const select = 't:codex:' + session + ':Bash';
  const shell = String.raw`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`;
  const command = 'git status --short\nrg -n "<a>" src';
  const prefix = 'exec-00000000-0000-4000-8000-00000000000';
  const [complete, running, missing] = ['1', '2', '3'].map(suffix => prefix + suffix);
  const record = (id, command, type, thread_id = session) => ({ type: 'event_msg', payload: {
    thread_id, type, item: { type: 'CommandExecution', id, command, aggregated_output: 'FIXTURE-OUTPUT-ONLY' }
  } });
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wyarden-bash-'));
  const file = path.join(dir, 'fixture.jsonl');
  t.after(async () => { await fs.unlink(file); await fs.rmdir(dir); });
  await fs.writeFile(file, [
    record(complete, [shell, '-Command', command], 'item_completed'),
    record(running, ['/bin/bash', '-lc', 'git diff --stat'], 'item_started'),
    record(complete, ['other session'], 'item_completed', 'different-session'),
    record(missing, ['curl', '--token', 'FIXTURE-SECRET'], 'item_completed')
  ].map(row => JSON.stringify(row)).join('\n'));

  const model = M.create();
  const event = (ev, offset, more) => model.apply({ v: 1, agent: 'codex', session, t: 1000 + offset, ev, ws: 'example',
    grade: 'derived', src: 'hook:Example', ...more });
  event('session.start', 0, { root: { name: 'example' } });
  event('tool.end', 1000, { tool: 'Bash', class: 'execute', call: complete, ok: true, ms: 2790 });
  event('tool.end', 2000, { tool: 'Bash', class: 'execute', call: missing, ok: false, error: 'tool_error' });
  event('tool.start', 3000, { tool: 'Bash', class: 'execute', call: running });

  const h = await Harness.start(browser.path);
  t.after(() => h.close());
  await h.open({ state: { v: 1, selected: select } });
  await h.deliver({ v: 1, type: 'records', scope: 'all', records: [{ ctl: 'snapshot', state: model.serialize() }] });
  const request = (await h.posted()).find(message => message.type === 'commands');
  assert.deepEqual(request.calls, [running, missing, complete]);

  const view = new MonitorView({}, {}, {
    client: { resolve: async () => ({ kind: 'session', agent: 'codex', session }) },
    record: async () => ({ file })
  });
  let reply;
  view.ready = true;
  view.panel = { webview: { postMessage: message => { reply = message; } } };
  await view.fromPage(request);
  await h.deliver(reply);
  assert.deepEqual(await h.eval("[...document.querySelectorAll('#inspector .call-row')].map(li => [...li.childNodes].map(n => n.textContent))"), [
    ['00:00:04 UTC  ·  Bash exec  ·  open', 'git diff --stat'],
    ['00:00:03 UTC  ·  Bash exec  ·  failed', 'Command unavailable'],
    ['00:00:02 UTC  ·  Bash exec  ·  ok  ·  2790 ms', command]
  ]);
  assert.equal(await h.eval("document.querySelectorAll('#inspector .call-command a').length"), 0);
  assert.doesNotMatch(JSON.stringify(reply), /FIXTURE-OUTPUT-ONLY|FIXTURE-SECRET/);
  assert.doesNotMatch(JSON.stringify(await h.eval('window.__states')), /git status|git diff/);
  await h.eval("Monitor3D.select('', 'model')");
  await h.deliver(reply);
  assert.equal(await h.eval("document.querySelectorAll('#inspector .call-command').length"), 0);
});
