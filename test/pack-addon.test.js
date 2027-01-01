// Tests for tools/pack-addon.js: Entomatica Add-on v2 manifest validator and deterministic archive builder.
'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const pack = require('../tools/pack-addon.js');

const ROOT = path.resolve(__dirname, '..');

describe('tools/pack-addon.js (Entomatica Add-on v2 packer)', () => {
  it('validates repo manifest.json with zero errors and rejects invalid manifests', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
    assert.deepEqual(pack.validateManifest(manifest, ROOT), []);

    const badSchema = { ...manifest, schema: 1 };
    assert.ok(pack.validateManifest(badSchema, ROOT).some(e => e.includes('schema')));

    const badId = { ...manifest, id: 'Invalid_ID' };
    assert.ok(pack.validateManifest(badId, ROOT).some(e => e.includes('manifest.id')));

    const dupCap = { ...manifest, optional: ['board.tasks'] };
    assert.ok(pack.validateManifest(dupCap, ROOT).some(e => e.includes('duplicate capability')));

    const badPanel = { ...manifest, ui: { ...manifest.ui, panels: [{ id: 'monitor', title: 'X', entry: 'media/page.html', placement: 'floating' }] } };
    assert.ok(pack.validateManifest(badPanel, ROOT).some(e => e.includes('under ui/')));
  });

  it('produces byte-identical deterministic archives across repeated builds', t => {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wy-pack-'));
    t.after(() => fs.rmSync(outDir, { recursive: true, force: true }));

    const r1 = pack.build({ outDir, writeDir: true, allowUntracked: true });
    const r2 = pack.build({ outDir, allowUntracked: true });

    assert.equal(r1.sha256, r2.sha256, 'deterministic archive SHA-256');
    assert.equal(r1.bytes, r2.bytes);
    assert.ok(fs.existsSync(r1.out));
    assert.ok(fs.existsSync(path.join(r1.bundleDir, 'manifest.json')));
    assert.ok(fs.existsSync(path.join(r1.bundleDir, 'addon.js')));
    assert.ok(fs.existsSync(path.join(r1.bundleDir, 'ui', 'page.html')));
    assert.ok(r1.entries.some(e => e.name === 'lib/bus-client.js'));
    assert.ok(r1.entries.some(e => e.name === 'lib/ento-adapter.js'));
    assert.ok(!r1.entries.some(e => e.name.startsWith('test/')), 'tests are excluded from bundle');
  });
});
