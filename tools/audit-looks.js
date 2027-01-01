#!/usr/bin/env node
// @ts-check
/* Wyarden 3D monitor: read-only look curation audit.
 *
 *   node tools/audit-looks.js           prints a Markdown maintenance report for all looks and themes
 *   node tools/audit-looks.js --json    prints machine-readable JSON
 *
 * Inspects media/looks.js, media/themes.js, and every media/look-*.js file without modifying
 * anything, producing objective size, feature, mesh-complexity, and theme-pairing metrics.
 * Zero npm dependencies (Node built-ins only).
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const MEDIA = path.join(ROOT, 'media');
const MESH_KEYS = ['agent', 'subagent', 'tool', 'mcp', 'resource.file', 'resource.url', 'resource.context', 'stack'];

function countLines(text) {
  const normalized = text.replace(/\r\n/g, '\n');
  if (!normalized.length) return 0;
  return normalized.replace(/\n$/, '').split('\n').length;
}

/**
 * Measure vertex, line, and face counts across a look's 8 standard mesh keys.
 * @param {any} look
 */
function measureMeshComplexity(look) {
  let vertices = 0;
  let lines = 0;
  let faces = 0;
  /** @type {Record<string, { vertices: number, lines: number, faces: number }>} */
  const byKey = {};
  for (const key of MESH_KEYS) {
    const mesh = look.mesh(key);
    const v = Array.isArray(mesh && mesh.vertices) ? mesh.vertices.length : 0;
    const l = Array.isArray(mesh && mesh.lines) ? mesh.lines.length : 0;
    const f = Array.isArray(mesh && mesh.faces) ? mesh.faces.length : 0;
    byKey[key] = { vertices: v, lines: l, faces: f };
    vertices += v;
    lines += l;
    faces += f;
  }
  return { vertices, lines, faces, byKey };
}

/**
 * Read-only audit of all looks in media/looks.js and themes in media/themes.js.
 * @param {{ root?: string, mediaDir?: string }} [options]
 */
function auditLooks(options = {}) {
  const root = options.root || ROOT;
  const mediaDir = options.mediaDir || path.join(root, 'media');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const R = require(path.join(mediaDir, 'looks.js'));
  const TH = require(path.join(mediaDir, 'themes.js'));
  const E = require(path.join(mediaDir, 'engine.js'));

  /** @type {Record<string, any>} */
  const loaded = {};
  for (const entry of R.LIST) {
    loaded[entry.id] = require(path.join(mediaDir, 'look-' + entry.id + '.js'));
  }
  const shippedThemes = TH.shipped(loaded);

  const looks = R.LIST.map(entry => {
    const look = loaded[entry.id];
    const file = 'look-' + entry.id + '.js';
    const raw = fs.readFileSync(path.join(mediaDir, file), 'utf8');
    const normalized = raw.replace(/\r\n/g, '\n');
    const bytes = Buffer.byteLength(normalized, 'utf8');
    const lines = countLines(normalized);
    const hasSpace = E.spaceOf(look) !== null;
    const spaceId = E.spaceId(look);
    const hasBackdrop = typeof look.backdrop === 'function';
    const hasFromPage = typeof look.fromPage === 'function';
    const chrome = typeof look.chrome === 'string' && look.chrome ? look.chrome : null;
    const pageOverrides = look.page && typeof look.page === 'object'
      ? Object.keys(look.page).filter(k => Object.prototype.hasOwnProperty.call(R.PAGE, k)).sort()
      : [];
    const mesh = measureMeshComplexity(look);
    const recommendedThemes = TH.presets(look, shippedThemes);

    return {
      id: entry.id,
      name: entry.name,
      group: entry.group,
      file,
      themeKind: look.theme,
      themeName: look.themeName || look.name,
      stub: !!look.stub,
      bytes,
      lines,
      hasSpace,
      spaceId,
      hasBackdrop,
      hasFromPage,
      chrome,
      pageOverrides,
      mesh,
      recommendedThemes
    };
  });

  const themes = [...shippedThemes.values()].map(t => ({
    id: t.id,
    name: t.name,
    kind: t.kind,
    chrome: t.chrome || null,
    standalone: Object.prototype.hasOwnProperty.call(TH.OWN, t.id),
    recommendedBy: looks.filter(l => l.recommendedThemes.includes(t.id)).map(l => l.id)
  }));

  const totalLookBytes = looks.reduce((n, l) => n + l.bytes, 0);
  const totalLookLines = looks.reduce((n, l) => n + l.lines, 0);
  const summary = {
    version: pkg.version,
    totalLooks: looks.length,
    builtLooks: looks.filter(l => !l.stub).length,
    stubLooks: looks.filter(l => l.stub).length,
    totalThemes: themes.length,
    standaloneThemes: themes.filter(t => t.standalone).length,
    totalLookBytes,
    totalLookKB: Number((totalLookBytes / 1024).toFixed(1)),
    totalLookLines,
    customSpaceCount: looks.filter(l => l.hasSpace).length,
    backdropCount: looks.filter(l => l.hasBackdrop).length,
    fromPageCount: looks.filter(l => l.hasFromPage).length,
    chromeCount: looks.filter(l => !!l.chrome).length,
    pageOverrideCount: looks.filter(l => l.pageOverrides.length > 0).length,
    totalMeshVertices: looks.reduce((n, l) => n + l.mesh.vertices, 0),
    totalMeshLines: looks.reduce((n, l) => n + l.mesh.lines, 0)
  };

  return { summary, looks, themes };
}

/**
 * Format an audit report as a Markdown document with summary totals and a look table.
 * @param {ReturnType<typeof auditLooks>} report
 */
function formatMarkdown(report) {
  const s = report.summary;
  const standalone = report.themes.filter(t => t.standalone).map(t => '`' + t.id + '`');
  const rows = [
    '# Wyarden 3D Monitor — Look Curation Audit (v' + s.version + ')',
    '',
    '## Summary',
    '',
    '- **Total looks:** ' + s.totalLooks + ' (' + s.builtLooks + ' built, ' + s.stubLooks + ' stubs)',
    '- **Total themes:** ' + s.totalThemes + (standalone.length ? ' (including standalone: ' + standalone.join(', ') + ')' : ''),
    '- **Total look code:** ' + s.totalLookKB.toFixed(1) + ' KB (' + s.totalLookBytes + ' bytes, ' + s.totalLookLines + ' lines)',
    '- **Custom spaces:** ' + s.customSpaceCount + ' / ' + s.totalLooks,
    '- **Custom backdrops:** ' + s.backdropCount + ' / ' + s.totalLooks,
    '- **Dynamic `fromPage` looks:** ' + s.fromPageCount + ' / ' + s.totalLooks,
    '- **Chrome / `page` overrides:** ' + s.chromeCount + ' chrome, ' + s.pageOverrideCount + ' page-token overrides',
    '- **Total mesh complexity (8 keys × ' + s.totalLooks + ' looks):** ' + s.totalMeshVertices + ' vertices, ' + s.totalMeshLines + ' lines',
    '',
    '## Looks',
    '',
    '| ID | Name | Group | Bytes | Lines | Space | Backdrop | fromPage | Chrome / Page | Meshes (V/L) | Recommended Themes |',
    '| --- | --- | --- | ---: | ---: | --- | :---: | :---: | --- | ---: | --- |'
  ];

  for (const l of report.looks) {
    const spaceCell = l.hasSpace ? '`' + l.spaceId + '`' : 'floors (default)';
    const chromePageParts = [];
    if (l.chrome) chromePageParts.push('chrome:`' + l.chrome + '`');
    if (l.pageOverrides.length) chromePageParts.push(l.pageOverrides.length + ' page');
    const chromePageCell = chromePageParts.length ? chromePageParts.join(', ') : '—';
    const meshCell = l.mesh.vertices + ' / ' + l.mesh.lines;
    const themesCell = l.recommendedThemes.map(id => '`' + id + '`').join(', ');
    rows.push(
      '| `' + l.id + '` | ' + l.name + ' | ' + l.group + ' | ' + l.bytes + ' | ' + l.lines + ' | ' +
      spaceCell + ' | ' + (l.hasBackdrop ? 'yes' : 'no') + ' | ' + (l.hasFromPage ? 'yes' : 'no') + ' | ' +
      chromePageCell + ' | ' + meshCell + ' | ' + themesCell + ' |'
    );
  }
  rows.push('');
  return rows.join('\n');
}

/** @param {string[]} argv */
function parseArgs(argv) {
  const opts = { json: false, help: false };
  for (const arg of argv) {
    if (arg === '--json') opts.json = true;
    else if (arg === '-h' || arg === '--help') opts.help = true;
    else throw new Error('Unknown argument: ' + arg);
  }
  return opts;
}

function usage() {
  return [
    'Usage: node tools/audit-looks.js [--json]',
    '',
    '  --json  Emit machine-readable JSON instead of a Markdown table'
  ].join('\n');
}

if (require.main === module) {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error('audit-looks: ' + error.message);
    console.error(usage());
    process.exit(1);
  }
  if (opts.help) {
    console.log(usage());
    process.exit(0);
  }
  const report = auditLooks();
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    process.stdout.write(formatMarkdown(report));
  }
}

module.exports = {
  auditLooks,
  formatMarkdown,
  measureMeshComplexity,
  countLines,
  parseArgs,
  MESH_KEYS,
  ROOT,
  MEDIA
};
