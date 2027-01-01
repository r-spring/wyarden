// Timestamps: how a time is written (media/nav.js when) and, in a headless browser, the gear in the
// top right corner, its settings panel and the times on the inspector. Every id and text is invented.
'use strict';
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const N = require('../media/nav.js');
const { findBrowser, Harness, sleep } = require('./page-harness.js');
const S = require('./fixtures/stream/streams.js');

const AT = Date.UTC(2026, 11, 4, 14, 3, 22);          // Friday 4 December 2026, 14:03:22 UTC
const utc = extra => N.timeSettings(Object.assign({ timeZone: 'utc' }, extra));

describe('how a time is written', () => {
  it('the clock time and how long ago, by default; each setting changes its part', () => {
    assert.deepEqual(N.timeSettings(null), { style: 'time-and-age', clock: '24-hour', seconds: true, timeZone: 'local' });
    assert.equal(N.when(AT, utc(), AT + 125000), '14:03:22 UTC · 2 min ago');
    assert.equal(N.when(AT, utc(), AT + 125000, { ms: 3200 }), '14:03:22 UTC · 2 min ago · took 3.2 s');
    assert.equal(N.when(AT, utc(), AT + 125000, { end: AT + 90000 }), '14:03:22 UTC · 2 min ago · took 1 min 30 s');
    assert.equal(N.when(AT, utc({ style: 'time', clock: '12-hour', seconds: false }), AT + 5000), '2:03 PM UTC');
    assert.equal(N.when(AT, utc({ style: 'age' }), AT + 3 * 3600000), '3 h ago');
    assert.equal(N.when(AT, utc({ style: 'off' }), AT + 1000), '');
    assert.equal(N.when(AT, utc(), AT + 86400000), 'Dec 4, 14:03:22 UTC · 1 d ago', 'another day: its date');
    assert.equal(N.when(AT, utc({ style: 'time' }), AT + 40 * 86400000), 'Dec 4, 2026, 14:03:22 UTC', 'another year: its year');
    assert.equal(N.when(AT, utc(), AT + 2000, { prefix: 'Idle' }), 'Idle · 14:03:22 UTC · just now');
    assert.equal(N.when('soon', utc(), AT), '', 'no time, nothing written');
  });

  it('what is happening now says so, and for how long, whatever the style', () => {
    assert.equal(N.when(AT, utc(), AT + 12000, { live: 'Running now' }), 'Running now · since 14:03:22 UTC (12 s)');
    assert.equal(N.when(AT, utc({ style: 'age' }), AT + 12000, { live: 'Running now' }), 'Running now · for 12 s');
    assert.equal(N.when(AT, utc({ style: 'off' }), AT + 12000, { live: 'Running now' }), 'Running now');
    assert.equal(N.when(undefined, utc(), AT, { live: 'Working now' }), 'Working now', 'with no start, still said');
  });

  it('a setting that is not one of its choices keeps its default', () => {
    const bad = JSON.parse('{"style": "bold", "clock": 12, "seconds": "yes", "timeZone": "Mars", "__proto__": {"style": "off"}}');
    assert.deepEqual(N.timeSettings(bad), N.TIME_DEFAULTS);
    assert.equal(N.span(340), '340 ms');
    assert.equal(N.span(2 * 3600000 + 10 * 60000), '2 h 10 min');
    assert.equal(N.ago(70 * 86400000), '2 mo ago');
  });
});

const browser = findBrowser();
const skip = browser.path ? false : 'NO BROWSER: ' + browser.why + '; the timestamp page test did not run';
if (skip) console.log(skip);

describe('the gear and the inspector\'s times in a headless browser', () => {
  let h;
  before(async () => { if (!skip) h = await Harness.start(browser.path); });
  after(async () => { if (h) await h.close(); });
  const stamps = selector => h.eval(`[...document.querySelectorAll(${JSON.stringify(selector)})].map(t => t.hidden ? null : t.textContent)`);

  it('messages and commands carry their times; a running command says so; the gear in the top right corner changes how they are written, and has a picker for each colour of the theme', { timeout: 90000, skip }, async () => {
    await h.open({ width: 1280, height: 720 });
    await h.deliver(S.scene({ agents: 4 }).message);
    await sleep(500);
    // An agent with a call open: its newest command is that call, still running.
    const pick = await h.eval(`(() => { for (const s of Monitor3D.model.sessions.values()) { const call = [...s.calls.keys()][0]; if (call && Monitor3D.model.nodes.has(s.agentId)) return { id: s.agentId, call }; } return null; })()`);
    assert.ok(pick, 'an agent with an open call');
    await h.eval(`Monitor3D.select(${JSON.stringify(pick.id)}, 'scene')`);
    const now = await h.eval('Date.now()');
    await h.deliver({ v: 1, type: 'session-content', id: pick.id, tools: [],
      messages: [{ role: 'assistant', text: 'Found the invented report.', at: now - 60000 }, { role: 'user', text: 'Find the invented report.', at: now - 120000 }],
      commands: [{ command: 'sleep 30', at: now - 12000, call: pick.call }, { command: 'ls', output: 'report.txt', at: now - 90000, end: now - 89000 }] });

    const said = await stamps('#inspector .activity-card time.stamp');
    assert.equal(said.length, 2, 'a time on each message');
    assert.match(said[0], /^\d{2}:\d{2}:\d{2} · 1 min ago$/);
    assert.match(said[1], /^\d{2}:\d{2}:\d{2} · 2 min ago$/);
    assert.equal((await stamps('#inspector .insp-when time.stamp')).length, 1, 'the agent says what it is doing and since when');

    await h.eval('document.querySelector("[data-inspector-control=terminal]").click()');
    let commands = await stamps('#inspector .activity-card time.stamp');
    assert.match(commands[0], /^Running now · since \d{2}:\d{2}:\d{2} \(1\d s\)$/);
    assert.match(commands[1], /^\d{2}:\d{2}:\d{2} · 1 min ago · took 1\.0 s$/);
    assert.equal(await h.eval("document.querySelector('#inspector .activity-card .activity-field:last-child .empty').textContent"), 'No output yet.');

    // The gear: in the top right corner, after Motion; it opens the settings, and a choice is shown at once and sent to the host to keep.
    const gear = await h.eval("(() => { const r = document.getElementById('settings').getBoundingClientRect(), m = document.getElementById('motion').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, fromRight: innerWidth - r.right, top: r.top, afterMotion: r.left - m.right }; })()");
    assert.ok(gear.fromRight >= 0 && gear.fromRight < 40 && gear.top < 40, 'the gear is in the top right corner');
    assert.ok(gear.afterMotion >= 0 && gear.afterMotion < 12, 'and next to Motion');
    await h.clearPosted();
    await h.click(gear.x, gear.y);
    assert.equal(await h.eval("document.getElementById('settings-panel').hidden"), false, 'a click opens the settings');
    assert.equal(await h.eval("document.getElementById('settings').getAttribute('aria-expanded')"), 'true');
    if (process.env.WYARDEN_PAGE_SHOTS) await h.screenshot(path.join(process.env.WYARDEN_PAGE_SHOTS, 'timestamps-settings.png'));
    await h.eval("document.querySelector('[data-setting=style][data-value=age]').click()");
    assert.deepEqual(await h.posted(), [{ v: 1, type: 'setting', key: 'style', value: 'age' }]);
    commands = await stamps('#inspector .activity-card time.stamp');
    assert.match(commands[0], /^Running now · for 1\d s$/);
    assert.equal(commands[1], '1 min ago · took 1.0 s');

    // The host's settings win, and Off hides every time but what is happening now.
    await h.deliver({ v: 1, type: 'settings', timestamps: { style: 'off' } });
    commands = await stamps('#inspector .activity-card time.stamp');
    assert.deepEqual(commands, ['Running now', null]);
    assert.equal(await h.eval("document.querySelector('[data-setting=style][data-value=off]').getAttribute('aria-pressed')"), 'true');
    await h.key('Escape', 'Escape', 27);
    assert.equal(await h.eval("document.getElementById('settings-panel').hidden"), true, 'Escape closes the settings');

    // The same panel edits the theme shown: "Edit colours" opens a picker for each of its colours.
    await h.click(gear.x, gear.y);
    const theme = await h.eval("document.documentElement.dataset.theme");
    const COLOURS = `(() => { const box = document.getElementById('theme-colours'), bg = box.querySelector('input[data-colour=bg]'); return {
      open: !box.hidden, button: document.getElementById('settings-theme-edit').textContent, expanded: document.getElementById('settings-theme-edit').getAttribute('aria-expanded'),
      name: document.getElementById('setting-theme').textContent, reset: !document.getElementById('theme-reset').hidden,
      groups: [...box.querySelectorAll('.colour-group')].filter(g => !g.hidden).map(g => g.getAttribute('aria-label') + ' ' + g.querySelectorAll('.colour:not([hidden])').length),
      bg: bg.value, drawn: Monitor3D.view.look.palette.bg, page: getComputedStyle(document.body).backgroundColor }; })()`;
    let c = await h.eval(COLOURS);
    assert.deepEqual([c.open, c.button, c.expanded, c.reset], [false, 'Edit colours', 'false', false]);
    assert.match(c.name, /^Theme: \S/, 'the panel names the theme shown');
    await h.eval("document.getElementById('settings-theme-edit').click()");
    c = await h.eval(COLOURS);
    assert.deepEqual([c.open, c.button, c.expanded], [true, 'Hide colours', 'true']);
    assert.deepEqual(c.groups, ['Page 7', 'Classes 5', 'Providers 5', 'States 6'], 'a picker for each colour of the theme');
    assert.equal(c.bg, c.drawn, 'each at the theme\'s colour');
    if (process.env.WYARDEN_PAGE_SHOTS) await h.screenshot(path.join(process.env.WYARDEN_PAGE_SHOTS, 'timestamps-colours.png'));
    // A colour shows while it is being chosen, on the page only; once chosen, the host is asked to keep it.
    const shipped = c.bg;
    const move = (selector, colour, event) => h.eval(`(() => { const i = document.querySelector(${JSON.stringify('#theme-colours ' + selector)}); i.value = ${JSON.stringify(colour)}; i.dispatchEvent(new Event(${JSON.stringify(event)}, { bubbles: true })); })()`);
    await h.clearPosted();
    await move('input[data-colour=bg]', '#123456', 'input');
    c = await h.eval(COLOURS);
    assert.deepEqual([c.drawn, c.page, c.name.endsWith(', edited'), c.reset], ['#123456', 'rgb(18, 52, 86)', true, true], 'the scene and the page round it are in the colour at once');
    assert.deepEqual(await h.posted(), [], 'and nothing is kept while it is being chosen');
    await move('input[data-colour=bg]', '#123456', 'change');
    await move('input[data-colour=cls][data-sub=tool]', '#654321', 'change');
    assert.deepEqual(await h.posted(), [{ v: 1, type: 'theme-colours', theme, colours: { bg: '#123456' } }, { v: 1, type: 'theme-colours', theme, colours: { cls: { tool: '#654321' } } }]);
    assert.equal(await h.eval('Monitor3D.view.look.palette.cls.tool'), '#654321');
    // The host sends the setting back as it keeps it. "Reset colours…" only asks the host, which asks the owner.
    await h.deliver({ v: 1, type: 'themes', themes: { [theme]: { bg: '#123456', cls: { tool: '#654321' } } } });
    assert.equal((await h.eval(COLOURS)).bg, '#123456');
    await h.clearPosted();
    await h.eval("document.getElementById('theme-reset').click()");
    assert.deepEqual(await h.posted(), [{ v: 1, type: 'theme-reset', theme }]);
    await h.deliver({ v: 1, type: 'themes', themes: null });
    c = await h.eval(COLOURS);
    assert.deepEqual([c.bg, c.drawn, c.reset, c.open], [shipped, shipped, false, true], 'the colours the theme came with, in the pickers too');
    // "Open settings file…" and "All settings…": each asks the host and closes the panel.
    await h.clearPosted();
    await h.eval("document.getElementById('theme-file').click()");
    let asked = await h.posted();
    assert.deepEqual(asked.map(m => [m.type, m.theme, m.colours.bg]), [['theme-edit', theme, shipped]], '"Open settings file…" asks the host to open that theme\'s colours');
    assert.equal(await h.eval("document.getElementById('settings-panel').hidden"), true);
    await h.click(gear.x, gear.y);
    await h.clearPosted();
    await h.eval("document.getElementById('settings-all').click()");
    asked = await h.posted();
    assert.deepEqual(asked, [{ v: 1, type: 'settings-open' }], '"All settings…" asks the host to open the settings');
    assert.equal(await h.eval("document.getElementById('settings-panel').hidden"), true);
    assert.deepEqual(h.errors, []);
  });
});
