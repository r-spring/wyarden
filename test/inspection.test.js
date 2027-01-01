// Tests for lib/inspection.js (presentation + credential scrubbing) and lib/prefs.js (atomic preference store).
'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const inspection = require('../lib/inspection.js');
const { createPrefsStore } = require('../lib/prefs.js');

describe('lib/inspection.js', () => {
  it('formats terminal, search, question, file diff, and generic tools while scrubbing credentials', () => {
    const term = inspection.presentation({ tool: 'Bash', input: { command: 'cargo test' }, output: 'test result: ok' });
    assert.equal(term.type, 'terminal');
    assert.equal(term.sections.find(s => s.label === 'Command').text, 'cargo test');

    const secretTerm = inspection.presentation({ tool: 'Bash', input: { command: 'curl -H "Authorization: Bearer s3cr3t" https://x' }, output: 'ok' });
    assert.equal(secretTerm.sections.find(s => s.label === 'Command').text, null, 'bearer token suppressed');

    const pem = inspection.displayText('-----BEGIN RSA PRIVATE KEY-----\nMIIE...');
    assert.equal(pem, null, 'private key suppressed');

    const search = inspection.presentation({
      tool: 'WebSearch',
      input: { query: 'entomatica addons' },
      output: 'See https://entomati.ca/docs and https://user:pw@secret.invalid/x'
    });
    assert.equal(search.type, 'search');
    assert.deepEqual(search.links.map(l => l.url), ['https://entomati.ca/docs']);

    const diff = inspection.presentation({
      tool: 'Edit',
      input: { file_path: 'src/a.rs', old_string: 'old', new_string: 'new' },
      output: 'ok'
    });
    assert.equal(diff.type, 'file');
    assert.equal(diff.sections.find(s => s.label === 'Before').text, 'old');
    assert.equal(diff.sections.find(s => s.label === 'After').text, 'new');

    const strDiff = inspection.presentation({
      tool: 'Edit',
      input: { file_path: 'src/b.rs' },
      output: 'ok',
      native: { structuredPatch: '@@ -1 +1 @@\n-old\n+new' }
    });
    assert.equal(strDiff.type, 'file');
    assert.equal(strDiff.sections.find(s => s.kind === 'diff').text, '@@ -1 +1 @@\n-old\n+new');
  });
});

describe('lib/prefs.js', () => {
  it('persists validated settings and custom themes atomically, migrates lcars->elbows, and rejects pollution', t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wy-prefs-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

    const store = createPrefsStore({ dataDir: dir });
    assert.equal(store.setSetting('look', 'lcars'), true);
    assert.equal(store.get().look, 'elbows', 'migrates lcars to elbows');
    assert.equal(store.setSetting('style', 'time'), true);
    assert.equal(store.setSetting('clock', '12-hour'), true);
    assert.equal(store.setSetting('seconds', true), true);
    assert.equal(store.setSetting('timeZone', 'utc'), true);
    assert.equal(store.setSetting('style', 'bogus'), false);
    assert.equal(store.setSetting('alerts.context', true), true);
    assert.equal(store.setSetting('remote.showHostSummary', false), true);
    assert.equal(store.setThemeColours('nexus', { bg: '#010203', cls: { agent: '#abcdef' }, bad: 'not-a-hex' }), true);

    // Reload from disk
    const reloaded = createPrefsStore({ dataDir: dir });
    assert.equal(reloaded.get().look, 'elbows');
    assert.deepEqual(reloaded.get().timestamps, { style: 'time', clock: '12-hour', seconds: true, timeZone: 'utc' });
    assert.equal(reloaded.get().alerts.context, true);
    assert.equal(reloaded.get().remote.showHostSummary, false);
    assert.deepEqual(reloaded.get().customThemes.nexus, { bg: '#010203', cls: { agent: '#abcdef' } });

    // Corrupted / prototype-polluted file falls back safely to defaults
    fs.writeFileSync(path.join(dir, 'prefs.json'), '{"__proto__":{"polluted":true}}');
    const safe = createPrefsStore({ dataDir: dir });
    assert.equal(safe.get().look, 'nexus');
  });
});
