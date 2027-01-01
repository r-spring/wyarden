// Asset, icon, Add-on v2 manifest, CSP, and @ts-check coverage invariants for Wyarden 3D Monitor.
'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { validateManifest } = require('../tools/pack-addon.js');

const ROOT = path.resolve(__dirname, '..');

describe('add-on icons, manifest v2 and static invariants', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));

  it('ships a valid 256x256 RGBA PNG icon within size budget', () => {
    assert.ok(typeof pkg.icon === 'string' && pkg.icon.startsWith('media/') && pkg.icon.endsWith('.png'));
    const buf = fs.readFileSync(path.join(ROOT, pkg.icon));
    assert.ok(buf.length >= 1024 && buf.length <= 150 * 1024, `icon size ${buf.length} bytes should be within 1 KB..150 KB`);
    assert.deepEqual(buf.subarray(0, 8), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    assert.equal(buf.subarray(12, 16).toString('ascii'), 'IHDR');
    assert.equal(buf.readUInt32BE(16), 256, 'icon width must be 256px');
    assert.equal(buf.readUInt32BE(20), 256, 'icon height must be 256px');
    assert.equal(buf[24], 8, 'PNG bit depth must be 8');
    assert.equal(buf[25], 6, 'PNG color type must be 6 (RGBA)');
  });

  it('ships a clean monochrome 24x24 activity SVG icon', () => {
    const svg = fs.readFileSync(path.join(ROOT, 'media', 'wyarden-activity.svg'), 'utf8');
    assert.ok(svg.length > 50 && svg.length <= 4096);
    assert.match(svg, /^<svg\b[^>]*viewBox="0 0 24 24"/);
    assert.doesNotMatch(svg, /<script\b|<image\b|<foreignObject\b|javascript:|data:/i);
  });

  it('keeps manifest.json (schema v2), package.json, and CHANGELOG.md consistent', () => {
    const errors = validateManifest(manifest, ROOT);
    assert.deepEqual(errors, [], 'manifest.json must pass Entomatica Add-on v2 validation');
    assert.equal(manifest.schema, 2);
    assert.equal(manifest.id, 'entomatica.wyarden');
    assert.equal(manifest.mode, 'hybrid');
    assert.equal(manifest.entry.node, 'addon.js');
    assert.equal(pkg.version, manifest.version, 'package.json version must match manifest.json');
    const changelog = fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8');
    assert.ok(changelog.includes(`## ${manifest.version}`), `CHANGELOG.md must contain ## ${manifest.version}`);
  });

  it('keeps strict Content-Security-Policy and zero inline scripts/handlers in ui/page.html', () => {
    const html = fs.readFileSync(path.join(ROOT, 'ui', 'page.html'), 'utf8');
    assert.match(html, /<meta\s+http-equiv="Content-Security-Policy"\s+content="[^"]*default-src 'none'[^"]*">/i, 'ui/page.html must declare strict CSP');
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    assert.ok(scripts.length > 0, 'ui/page.html loads scripts');
    for (const [, attrs, body] of scripts) {
      assert.match(attrs, /\bsrc="\.\.\/media\/[A-Za-z0-9._-]+\.js"/, `every script tag in ui/page.html must load a relative ../media/*.js file: <script ${attrs}>`);
      assert.equal(body.trim(), '', 'ui/page.html must contain zero inline script bodies');
    }
    assert.doesNotMatch(html, /\son[a-z]+\s*=/i, 'ui/page.html must contain zero inline event handlers');
  });

  it('covers 100% of addon.js and lib/ modules in jsconfig.json with // @ts-check', () => {
    const raw = fs.readFileSync(path.join(ROOT, 'jsconfig.json'), 'utf8');
    const cfg = JSON.parse(raw.replace(/^\s*\/\/.*$/gm, ''));
    const listed = new Set(cfg.files);
    for (const rel of listed) {
      const full = path.join(ROOT, rel);
      assert.ok(fs.existsSync(full), `jsconfig.json entry must exist: ${rel}`);
      const head = fs.readFileSync(full, 'utf8').split(/\r?\n/).slice(0, 2).join('\n');
      assert.match(head, /(^|\n)\/\/ @ts-check\b/, `${rel} must start with // @ts-check`);
    }
    assert.ok(listed.has('addon.js'), 'addon.js must be listed in jsconfig.json');
    for (const file of fs.readdirSync(path.join(ROOT, 'lib')).filter(f => f.endsWith('.js'))) {
      const rel = `lib/${file}`;
      assert.ok(listed.has(rel), `${rel} must be listed in jsconfig.json`);
    }
  });

  it('preserves the curated count of 17 shipped looks', () => {
    const looks = fs.readdirSync(path.join(ROOT, 'media')).filter(f => /^look-.*\.js$/.test(f));
    assert.equal(looks.length, 17, '17 looks are curated');
  });
});
