// Asset, icon, manifest, CSP, and @ts-check coverage invariants for Wyarden 3D Monitor.
'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const REPO = path.resolve(ROOT, '..', '..');

describe('extension icons, manifest and static invariants', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

  it('ships a valid 256x256 RGBA PNG Marketplace icon within size budget', () => {
    assert.ok(typeof pkg.icon === 'string' && pkg.icon.startsWith('media/') && pkg.icon.endsWith('.png'));
    const buf = fs.readFileSync(path.join(ROOT, pkg.icon));
    assert.ok(buf.length >= 1024 && buf.length <= 150 * 1024, `icon size ${buf.length} bytes should be within 1 KB..150 KB`);
    // PNG magic header + IHDR chunk
    assert.deepEqual(buf.subarray(0, 8), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    assert.equal(buf.subarray(12, 16).toString('ascii'), 'IHDR');
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    const bitDepth = buf[24];
    const colorType = buf[25];
    assert.equal(width, 256, 'Marketplace icon width must be 256px');
    assert.equal(height, 256, 'Marketplace icon height must be 256px');
    assert.equal(bitDepth, 8, 'PNG bit depth must be 8');
    assert.equal(colorType, 6, 'PNG color type must be 6 (RGBA with alpha channel)');
  });

  it('ships a clean, safe monochrome 24x24 Activity Bar SVG', () => {
    const [container] = pkg.contributes.viewsContainers.activitybar;
    assert.ok(container && typeof container.icon === 'string' && container.icon.endsWith('.svg'));
    const svg = fs.readFileSync(path.join(ROOT, container.icon), 'utf8');
    assert.ok(svg.length > 50 && svg.length <= 4096, `activity SVG should be compact (got ${svg.length} bytes)`);
    assert.match(svg, /^<svg\b[^>]*viewBox="0 0 24 24"/, 'activity SVG must declare viewBox="0 0 24 24"');
    assert.doesNotMatch(svg, /<script\b|<image\b|<foreignObject\b|javascript:|data:/i, 'activity SVG must contain pure vector paths only');
    const strippedNs = svg.replace(/xmlns="http:\/\/www\.w3\.org\/2000\/svg"/g, '');
    assert.doesNotMatch(strippedNs, /https?:\/\//i, 'activity SVG must not reference external URLs');
  });

  it('keeps package.json manifest, changelog version, galleryBanner and commands consistent', () => {
    assert.match(pkg.version, /^\d+\.\d+\.\d+$/, 'package.json version must be semver');
    const changelog = fs.readFileSync(path.join(REPO, 'CHANGELOG.md'), 'utf8');
    assert.ok(changelog.includes(`## ${pkg.version}`), `CHANGELOG.md must contain a ## ${pkg.version} section`);
    assert.match(pkg.galleryBanner?.color || '', /^#[0-9a-f]{6}$/i, 'galleryBanner.color must be a 6-digit hex color');
    assert.ok(['dark', 'light'].includes(pkg.galleryBanner?.theme), 'galleryBanner.theme must be dark or light');
    for (const cmd of pkg.contributes.commands) {
      assert.ok(cmd.command && cmd.title && cmd.icon, `command ${cmd.command} must have title and icon`);
    }
  });

  it('keeps strict Content-Security-Policy placeholder in media/page.html', () => {
    const html = fs.readFileSync(path.join(ROOT, 'media', 'page.html'), 'utf8');
    assert.ok(html.includes('<meta http-equiv="Content-Security-Policy" content="{{csp}}">'), 'page.html must enforce CSP');
    const scripts = [...html.matchAll(/<script\b([^>]*)>/gi)];
    assert.ok(scripts.length > 0, 'page.html loads scripts');
    for (const [, attrs] of scripts) {
      assert.ok(attrs.includes('nonce="{{nonce}}"'), `every script tag in page.html must carry nonce="{{nonce}}": <script ${attrs}>`);
    }
  });

  it('covers 100% of lib/ and lib/providers/ modules in jsconfig.json with // @ts-check', () => {
    const raw = fs.readFileSync(path.join(ROOT, 'jsconfig.json'), 'utf8');
    const cfg = JSON.parse(raw.replace(/^\s*\/\/.*$/gm, ''));
    const listed = new Set(cfg.files);
    for (const rel of listed) {
      const full = path.join(ROOT, rel);
      assert.ok(fs.existsSync(full), `jsconfig.json entry must exist: ${rel}`);
      const head = fs.readFileSync(full, 'utf8').split(/\r?\n/).slice(0, 2).join('\n');
      assert.match(head, /(^|\n)\/\/ @ts-check\b/, `${rel} must start with // @ts-check`);
    }
    for (const dir of ['lib', 'lib/providers']) {
      for (const file of fs.readdirSync(path.join(ROOT, dir)).filter(f => f.endsWith('.js'))) {
        const rel = `${dir}/${file}`;
        assert.ok(listed.has(rel), `${rel} must be listed in jsconfig.json`);
      }
    }
  });

  it('preserves the frozen count of 20 shipped looks', () => {
    const looks = fs.readdirSync(path.join(ROOT, 'media')).filter(f => /^look-.*\.js$/.test(f));
    assert.equal(looks.length, 20, '20 looks are frozen per CONTRIBUTING.md');
  });
});
