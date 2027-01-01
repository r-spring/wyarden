// Tests for tools/export-demo.js (static website demo exporter) and tools/audit-looks.js (look curation audit).
'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const MEDIA = path.join(ROOT, 'media');
const EXPORT_TOOL = path.join(ROOT, 'tools', 'export-demo.js');
const AUDIT_TOOL = path.join(ROOT, 'tools', 'audit-looks.js');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

const exporter = require('../tools/export-demo.js');
const auditor = require('../tools/audit-looks.js');
const looksRegistry = require('../media/looks.js');

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function makeTempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

describe('tools/export-demo.js', () => {
  it('--check passes on current media/ without writing files', () => {
    const res = exporter.checkDemo();
    assert.equal(res.ok, true, 'checkDemo errors: ' + res.errors.join('; '));
    assert.deepEqual(res.errors, []);
    assert.equal(res.looks.length, 17);
    assert.ok(res.scripts.includes('inspection.browser.js'));
    assert.ok(res.scripts.includes('demo-scenario.js'));
    assert.ok(res.scripts.includes('demo-host.js'));
    assert.ok(res.scripts.includes('page.js'));
    assert.ok(res.links.includes('style.css'));
    assert.ok(res.links.includes('chrome-elbows.css'));

    const cli = spawnSync(process.execPath, [EXPORT_TOOL, '--check'], { encoding: 'utf8', windowsHide: true });
    assert.equal(cli.status, 0, cli.stderr || cli.stdout);
    assert.match(cli.stdout, /Demo check OK/);
    assert.match(cli.stdout, /0 inline scripts/);
  });

  it('checkDemo fails with clear diagnostics when a look file or referenced script is missing', t => {
    const tmpRoot = makeTempDir(t, 'wyarden-demo-broken-');
    const tmpMedia = path.join(tmpRoot, 'media');
    const tmpLib = path.join(tmpRoot, 'lib');
    fs.mkdirSync(tmpMedia, { recursive: true });
    fs.mkdirSync(tmpLib, { recursive: true });
    for (const file of fs.readdirSync(MEDIA)) {
      if (file === 'look-nexus.js') continue; // intentionally omit one look file
      fs.copyFileSync(path.join(MEDIA, file), path.join(tmpMedia, file));
    }
    fs.copyFileSync(path.join(ROOT, 'lib', 'inspection.js'), path.join(tmpLib, 'inspection.js'));

    const res = exporter.checkDemo({ root: tmpRoot, mediaDir: tmpMedia });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some(e => e.includes('look-nexus.js')), 'expected missing look-nexus.js diagnostic: ' + res.errors.join('; '));
  });

  it('exports a complete standalone demo bundle to a temp directory with valid CSP, assets, and manifest', t => {
    const outDir = makeTempDir(t, 'wyarden-demo-out-');
    const result = exporter.exportDemo({ outDir });

    assert.equal(result.version, PKG.version);
    assert.ok(fs.existsSync(path.join(outDir, 'index.html')));
    assert.ok(fs.existsSync(path.join(outDir, 'demo-manifest.json')));

    const html = fs.readFileSync(path.join(outDir, 'index.html'), 'utf8');
    // Zero unresolved {{...}} placeholders
    assert.equal(html.includes('{{'), false, 'index.html must contain no unresolved {{...}} placeholders');
    assert.equal(html.includes('\r\n'), false, 'index.html must use LF line endings');

    // Clean static CSP without unsafe-inline / unsafe-eval / nonce / inline hashes, matching wyarden.com _headers
    const cspMatch = /<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i.exec(html);
    assert.ok(cspMatch, 'index.html must include Content-Security-Policy');
    assert.equal(/'unsafe-inline'|'unsafe-eval'|nonce-|'sha256-/i.test(cspMatch[1]), false, 'CSP must not use unsafe-inline, unsafe-eval, nonces, or inline hashes');
    assert.match(cspMatch[1], /\bscript-src\s+'self'(?:;|$)/);

    const { scripts, links, inlineScripts } = exporter.extractReferences(html);
    assert.equal(inlineScripts.length, 0, 'expected zero inline scripts so wyarden.com _headers script-src self allows all scripts');
    assert.ok(fs.existsSync(path.join(outDir, 'inspection.browser.js')), 'inspection.browser.js exported');
    const inspectionSrc = fs.readFileSync(path.join(outDir, 'inspection.browser.js'), 'utf8');
    assert.ok(inspectionSrc.includes('window.WyInspection'), 'inspection.browser.js must define window.WyInspection');
    assert.equal(inspectionSrc.includes('\r\n'), false, 'inspection.browser.js must use LF line endings');

    // Exact demo script load order matching public/monitor/stage.html and lib/view.js showDemo()
    const inspectionIdx = scripts.indexOf('inspection.browser.js');
    const scenarioIdx = scripts.indexOf('demo-scenario.js');
    const hostIdx = scripts.indexOf('demo-host.js');
    const pageIdx = scripts.indexOf('page.js');
    assert.ok(inspectionIdx >= 0 && scenarioIdx === inspectionIdx + 1 && hostIdx === scenarioIdx + 1 && pageIdx === hostIdx + 1,
      'expected inspection.browser.js -> demo-scenario.js -> demo-host.js -> page.js load order');

    // Every referenced <script src> and <link href> exists in the output directory
    for (const ref of [...links, ...scripts]) {
      const target = path.join(outDir, ref);
      assert.ok(fs.existsSync(target), 'referenced file missing from export: ' + ref);
    }

    // All 17 looks + chrome-elbows.css + static SVG/PNG assets are exported
    for (const id of looksRegistry.ids()) {
      assert.ok(scripts.includes('look-' + id + '.js'), 'index.html loads look-' + id + '.js');
      assert.ok(fs.existsSync(path.join(outDir, 'look-' + id + '.js')), 'look-' + id + '.js exported');
    }
    assert.ok(fs.existsSync(path.join(outDir, 'chrome-elbows.css')));
    assert.ok(fs.existsSync(path.join(outDir, 'wyarden-activity.svg')));
    assert.ok(fs.existsSync(path.join(outDir, 'wyarden-icon.png')));
    // Binary PNG preserved byte-for-byte
    assert.deepEqual(
      fs.readFileSync(path.join(outDir, 'wyarden-icon.png')),
      fs.readFileSync(path.join(MEDIA, 'wyarden-icon.png'))
    );

    // demo-manifest.json matches package version and exact byte sizes + SHA-256 hashes of every exported file
    const manifest = JSON.parse(fs.readFileSync(path.join(outDir, 'demo-manifest.json'), 'utf8'));
    assert.equal(manifest.version, PKG.version);
    const onDisk = fs.readdirSync(outDir).filter(f => f !== 'demo-manifest.json').sort();
    assert.deepEqual(Object.keys(manifest.files), onDisk, 'manifest lists every exported file in sorted order');

    for (const [rel, meta] of Object.entries(manifest.files)) {
      const full = path.join(outDir, rel);
      const stat = fs.statSync(full);
      assert.equal(meta.bytes, stat.size, rel + ': bytes mismatch');
      assert.equal(meta.sha256, sha256File(full), rel + ': sha256 mismatch');
      if (exporter.TEXT_EXTENSIONS.has(path.extname(rel).toLowerCase())) {
        assert.equal(fs.readFileSync(full, 'utf8').includes('\r\n'), false, rel + ': expected LF line endings');
      }
    }
  });

  it('produces deterministic byte-for-byte output across repeat runs and via CLI --out', t => {
    const outA = makeTempDir(t, 'wyarden-demo-det-a-');
    const outB = makeTempDir(t, 'wyarden-demo-det-b-');

    exporter.exportDemo({ outDir: outA });
    const stdout = execFileSync(process.execPath, [EXPORT_TOOL, '--out', outB], { encoding: 'utf8', windowsHide: true });
    assert.match(stdout, /Exported Wyarden 3D Monitor demo/);

    const filesA = fs.readdirSync(outA).sort();
    const filesB = fs.readdirSync(outB).sort();
    assert.deepEqual(filesA, filesB);
    for (const name of filesA) {
      assert.deepEqual(
        fs.readFileSync(path.join(outA, name)),
        fs.readFileSync(path.join(outB, name)),
        name + ' differed between repeat runs'
      );
    }
  });

  it('supports --layout rt (matching public/monitor/rt/) and --dry-run diff summaries without writing', t => {
    const parentDir = makeTempDir(t, 'wyarden-demo-rt-');
    const nonexistent = path.join(parentDir, 'not-created');

    // --dry-run on a nonexistent directory must not create it
    const dryNew = exporter.exportDemo({ outDir: nonexistent, layout: 'rt', dryRun: true });
    assert.equal(dryNew.dryRun, true);
    assert.equal(dryNew.layout, 'rt');
    assert.equal(dryNew.manifestPath, null);
    assert.equal(fs.existsSync(nonexistent), false, '--dry-run must not create outDir');
    assert.equal(dryNew.diff.exists, false);
    assert.equal(dryNew.diff.added.length, dryNew.fileCount);

    // Export rt layout into a temp dir: matches public/monitor/rt/ conventions
    const rtDir = path.join(parentDir, 'rt');
    const written = exporter.exportDemo({ outDir: rtDir, layout: 'rt' });
    assert.equal(fs.existsSync(path.join(rtDir, 'index.html')), false, 'rt layout omits index.html');
    assert.equal(fs.existsSync(path.join(rtDir, 'demo-manifest.json')), false, 'rt layout omits demo-manifest.json');
    assert.ok(fs.existsSync(path.join(rtDir, 'inspection.browser.js')), 'rt layout includes inspection.browser.js');
    assert.ok(fs.existsSync(path.join(rtDir, 'replay-host.js')), 'rt layout includes replay-host.js');
    assert.ok(fs.existsSync(path.join(rtDir, 'LICENSE')), 'rt layout includes LICENSE');
    assert.ok(fs.existsSync(path.join(rtDir, 'chrome-elbows.css')));
    assert.ok(fs.existsSync(path.join(rtDir, 'look-elbows.js')));

    // Simulate a stale target directory: 1 missing file, 1 modified file, 1 extra site file
    fs.unlinkSync(path.join(rtDir, 'look-elbows.js'));
    fs.writeFileSync(path.join(rtDir, 'style.css'), '/* modified */\n');
    fs.writeFileSync(path.join(rtDir, 'sim-feed.js'), '/* site-owned */\n');

    const cli = spawnSync(
      process.execPath,
      [EXPORT_TOOL, '--layout', 'rt', '--dry-run', '--out', rtDir],
      { encoding: 'utf8', windowsHide: true }
    );
    assert.equal(cli.status, 0, cli.stderr || cli.stdout);
    assert.match(cli.stdout, /Dry-run Wyarden 3D Monitor demo .* \[rt\]/);
    assert.match(cli.stdout, /1 added, 1 changed, \d+ unchanged, 1 extra/);
    assert.match(cli.stdout, /\+ added:\s+look-elbows\.js/);
    assert.match(cli.stdout, /~ changed:\s+style\.css/);
    assert.match(cli.stdout, /\? extra:\s+sim-feed\.js/);

    // Verify --dry-run did not restore or overwrite anything on disk
    assert.equal(fs.existsSync(path.join(rtDir, 'look-elbows.js')), false);
    assert.equal(fs.readFileSync(path.join(rtDir, 'style.css'), 'utf8'), '/* modified */\n');
    assert.equal(fs.existsSync(path.join(rtDir, 'sim-feed.js')), true);
  });
});

describe('tools/audit-looks.js', () => {
  it('audits all 17 looks and 21 themes accurately', () => {
    const report = auditor.auditLooks();
    assert.equal(report.summary.version, PKG.version);
    assert.equal(report.summary.totalLooks, 17);
    assert.equal(report.summary.builtLooks, 17);
    assert.equal(report.summary.stubLooks, 0);
    assert.equal(report.summary.totalThemes, 21);
    assert.equal(report.summary.standaloneThemes, 4);
    assert.equal(report.summary.customSpaceCount, 16);
    assert.ok(report.summary.totalLookBytes > 0);
    assert.ok(report.summary.totalLookKB > 0);
    assert.ok(report.summary.totalLookLines > 0);
    assert.ok(report.summary.totalMeshVertices > 0);
    assert.ok(report.summary.totalMeshLines > 0);

    assert.equal(report.looks.length, 17);
    assert.equal(report.themes.length, 21);
    const themeIds = new Set(report.themes.map(t => t.id));
    for (const standalone of ['glasshouse', 'glasshouse-original', 'battle-neon', 'abacus']) {
      assert.ok(themeIds.has(standalone), 'standalone ' + standalone + ' theme must be present');
    }

    for (const look of report.looks) {
      assert.ok(look.id && look.name);
      assert.ok(look.bytes > 0, look.id + ': bytes > 0');
      assert.ok(look.lines > 0, look.id + ': lines > 0');
      assert.equal(look.hasSpace, look.id !== 'nexus', look.id + ': custom space expectation');
      assert.equal(Object.keys(look.mesh.byKey).length, auditor.MESH_KEYS.length);
      assert.ok(look.mesh.vertices > 0 && look.mesh.lines > 0, look.id + ': positive mesh complexity');
      assert.ok(Array.isArray(look.recommendedThemes) && look.recommendedThemes.length >= 1, look.id + ': recommendedThemes');
      for (const themeId of look.recommendedThemes) {
        assert.ok(themeIds.has(themeId), look.id + ': unknown recommended theme ' + themeId);
      }
    }

    const editorLook = report.looks.find(l => l.id === 'editor-theme');
    assert.equal(editorLook.hasFromPage, true);
    const elbowsLook = report.looks.find(l => l.id === 'elbows');
    assert.equal(elbowsLook.chrome, 'elbows');
    assert.ok(elbowsLook.pageOverrides.length > 0);
  });

  it('produces non-empty Markdown and JSON reports via library and CLI', () => {
    const report = auditor.auditLooks();
    const md = auditor.formatMarkdown(report);
    assert.ok(md.includes('# Wyarden 3D Monitor'));
    assert.ok(md.includes('**Total looks:** 17'));
    assert.ok(md.includes('**Total themes:** 21'));
    assert.ok(md.includes('**Custom spaces:** 16 / 17'));
    for (const id of looksRegistry.ids()) {
      assert.ok(md.includes('`' + id + '`'), 'Markdown report missing look ' + id);
    }

    const cliMd = execFileSync(process.execPath, [AUDIT_TOOL], { encoding: 'utf8', windowsHide: true });
    assert.equal(cliMd, md);

    const cliJsonRaw = execFileSync(process.execPath, [AUDIT_TOOL, '--json'], { encoding: 'utf8', windowsHide: true });
    const cliJson = JSON.parse(cliJsonRaw);
    assert.deepEqual(cliJson, report);
  });
});
