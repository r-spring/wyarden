// Run with WYARDEN_BROWSER set to Chrome. Optionally pass the media directory
// of a trusted earlier release. Only invented events enter the page.
// This measures renderer task time and sampled JS allocations during live
// updates. Browser RSS, retained memory, GPU and extension host are excluded.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Harness, MEDIA } = require('../test/page-harness.js');

// Executed in the webview. Use each release's own snapshot format.
async function prepare() {
  const { feed, view, select } = Monitor3D;
  const model = MonitorModel.create(), id = 'a:claude:session-0';
  let t = 1000;
  const event = (i, ev, fields) => ({ v: 1, t: ++t, ev, agent: 'claude', session: 'session-' + i,
    ws: 'demo', grade: 'exact', src: 'hook:PreToolUse', ...fields });
  const file = i => ({ kind: 'file', op: 'read', path: 'src/module-' + i + '.js' });
  for (let i = 0; i < 8; i++) {
    model.apply(event(i, 'session.start'));
    for (let j = 0; j < 24; j++) model.apply(event(i, 'resource.touch', file(j)));
  }
  const send = record => feed.handle({ v: 1, type: 'records', scope: 'all', records: [record] });
  const settle = async () => {
    do { await new Promise(resolve => requestAnimationFrame(resolve)); } while (view.redraw.reasons.size);
  };
  send({ ctl: 'snapshot', scope: 'all', state: model.serialize() });
  select(id, 'scene');
  const messages = Array.from({ length: 30 }, (_, i) => ({ role: 'assistant', text: 'Message ' + i, at: t - i }));
  const update = () => feed.handle({ v: 1, type: 'session-content', id, whole: true,
    messages: structuredClone(messages), commands: [], tools: [] });
  update();
  await settle();
  window.runBurst = async () => {
    const start = Monitor3D.rawModel.counts.events;
    for (let turn = 0; turn < 10; turn++) {
      for (let i = 1; i < 8; i++) {
        const call = 'read-' + turn + '-' + i;
        send(event(i, 'tool.start', { call, tool: 'Read', class: 'read' }));
        send(event(i, 'resource.touch', { call, ...file(turn) }));
        send(event(i, 'tool.end', { call, tool: 'Read', ok: true, ms: 2 }));
      }
      messages.unshift({ role: 'assistant', text: 'Update ' + turn, at: ++t });
      update();
      await settle();
    }
    return { events: Monitor3D.rawModel.counts.events - start, errors: feed.errors, grouped: Monitor3D.model !== Monitor3D.rawModel,
      latest: document.getElementById('inspector').textContent.includes('Update 9'), cards: document.querySelectorAll('#inspector article').length };
  };
}

async function measure(browser, media) {
  assert.ok(fs.existsSync(path.join(media, 'page.html')), 'Missing webview template');
  const h = await Harness.start(browser, media);
  try {
    await h.open({ width: 1280, height: 800 });
    await h.eval('(' + prepare.toString() + ')()');
    const send = (name, params) => h.cdp.send(name, params);
    await send('Performance.enable');
    const taskTime = async () => (await send('Performance.getMetrics')).metrics.find(m => m.name === 'TaskDuration').value;
    await send('HeapProfiler.collectGarbage');
    await send('HeapProfiler.startSampling', { samplingInterval: 8192, includeObjectsCollectedByMinorGC: true, includeObjectsCollectedByMajorGC: true });
    const start = await taskTime();
    const result = await h.eval('window.runBurst()');
    const taskMs = (await taskTime() - start) * 1000;
    const { profile } = await send('HeapProfiler.stopSampling');
    const bytes = node => node.selfSize + node.children.reduce((n, child) => n + bytes(child), 0);
    const allocatedMiB = bytes(profile.head) / 1048576;
    assert.deepEqual(result, { events: 210, errors: 0, grouped: true, latest: true, cards: 30 });
    assert.deepEqual(h.errors, []);
    assert.deepEqual(await h.eval('[...__m.errors, ...__m.csp]'), []);
    assert.ok(taskMs > 0 && allocatedMiB > 0, 'Missing browser metrics');
    return { ...result, taskMs, sampledJsAllocatedMiB: allocatedMiB };
  } finally { await h.close(); }
}

async function main() {
  const browser = process.env.WYARDEN_BROWSER;
  assert.ok(browser && fs.existsSync(browser) && !/^msedge(\.exe)?$/i.test(path.basename(browser)), 'Set WYARDEN_BROWSER to Chrome');
  const result = {};
  if (process.argv[2]) result.baseline = await measure(browser, path.resolve(process.argv[2]));
  result.current = await measure(browser, MEDIA);
  console.log(JSON.stringify(result, null, 2));
}
main().catch(error => { console.error(error); process.exitCode = 1; });
