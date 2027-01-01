#!/usr/bin/env node
// @ts-check
/* Wyarden 3D monitor: read-only look curation audit (Markdown or --json). */
'use strict';
const fs = require('node:fs'), path = require('node:path');
const ROOT = path.resolve(__dirname, '..'), MEDIA = path.join(ROOT, 'media');
const MESH_KEYS = ['agent', 'subagent', 'tool', 'mcp', 'resource.file', 'resource.url', 'resource.context', 'stack'];

function countLines(text) {
  const n = text.replace(/\r\n/g, '\n');
  return n.length ? n.replace(/\n$/, '').split('\n').length : 0;
}
/** @param {any} look */
function measureMeshComplexity(look) {
  let vertices = 0, lines = 0, faces = 0;
  /** @type {Record<string, { vertices: number, lines: number, faces: number }>} */ const byKey = {};
  for (const key of MESH_KEYS) {
    const m = look.mesh(key), v = Array.isArray(m?.vertices) ? m.vertices.length : 0, l = Array.isArray(m?.lines) ? m.lines.length : 0, f = Array.isArray(m?.faces) ? m.faces.length : 0;
    byKey[key] = { vertices: v, lines: l, faces: f }; vertices += v; lines += l; faces += f;
  }
  return { vertices, lines, faces, byKey };
}
/** @param {{ root?: string, mediaDir?: string }} [options] */
function auditLooks(options = {}) {
  const root = options.root || ROOT, mediaDir = options.mediaDir || path.join(root, 'media');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const R = require(path.join(mediaDir, 'looks.js')), TH = require(path.join(mediaDir, 'themes.js')), E = require(path.join(mediaDir, 'engine.js'));
  /** @type {Record<string, any>} */ const loaded = {};
  for (const e of R.LIST) loaded[e.id] = require(path.join(mediaDir, 'look-' + e.id + '.js'));
  const shipped = TH.shipped(loaded);
  const looks = R.LIST.map(entry => {
    const look = loaded[entry.id], file = 'look-' + entry.id + '.js';
    const norm = fs.readFileSync(path.join(mediaDir, file), 'utf8').replace(/\r\n/g, '\n');
    return {
      id: entry.id, name: entry.name, group: entry.group, file, themeKind: look.theme, themeName: look.themeName || look.name,
      stub: !!look.stub, bytes: Buffer.byteLength(norm, 'utf8'), lines: countLines(norm),
      hasSpace: E.spaceOf(look) !== null, spaceId: E.spaceId(look), hasBackdrop: typeof look.backdrop === 'function',
      hasFromPage: typeof look.fromPage === 'function', chrome: typeof look.chrome === 'string' && look.chrome ? look.chrome : null,
      pageOverrides: look.page && typeof look.page === 'object' ? Object.keys(look.page).filter(k => Object.prototype.hasOwnProperty.call(R.PAGE, k)).sort() : [],
      mesh: measureMeshComplexity(look), recommendedThemes: TH.presets(look, shipped)
    };
  });
  const themes = [...shipped.values()].map(t => ({
    id: t.id, name: t.name, kind: t.kind, chrome: t.chrome || null,
    standalone: Object.prototype.hasOwnProperty.call(TH.OWN, t.id),
    recommendedBy: looks.filter(l => l.recommendedThemes.includes(t.id)).map(l => l.id)
  }));
  const totalLookBytes = looks.reduce((n, l) => n + l.bytes, 0);
  const summary = {
    version: pkg.version, totalLooks: looks.length, builtLooks: looks.filter(l => !l.stub).length, stubLooks: looks.filter(l => l.stub).length,
    totalThemes: themes.length, standaloneThemes: themes.filter(t => t.standalone).length,
    totalLookBytes, totalLookKB: Number((totalLookBytes / 1024).toFixed(1)), totalLookLines: looks.reduce((n, l) => n + l.lines, 0),
    customSpaceCount: looks.filter(l => l.hasSpace).length, backdropCount: looks.filter(l => l.hasBackdrop).length,
    fromPageCount: looks.filter(l => l.hasFromPage).length, chromeCount: looks.filter(l => !!l.chrome).length,
    pageOverrideCount: looks.filter(l => l.pageOverrides.length > 0).length,
    totalMeshVertices: looks.reduce((n, l) => n + l.mesh.vertices, 0), totalMeshLines: looks.reduce((n, l) => n + l.mesh.lines, 0)
  };
  return { summary, looks, themes };
}
/** @param {ReturnType<typeof auditLooks>} report */
function formatMarkdown(report) {
  const s = report.summary, standalone = report.themes.filter(t => t.standalone).map(t => '`' + t.id + '`');
  return [
    `# Wyarden 3D Monitor — Look Curation Audit (v${s.version})`, '', '## Summary', '',
    `- **Total looks:** ${s.totalLooks} (${s.builtLooks} built, ${s.stubLooks} stubs)`,
    `- **Total themes:** ${s.totalThemes}${standalone.length ? ' (including standalone: ' + standalone.join(', ') + ')' : ''}`,
    `- **Total look code:** ${s.totalLookKB.toFixed(1)} KB (${s.totalLookBytes} bytes, ${s.totalLookLines} lines)`,
    `- **Custom spaces:** ${s.customSpaceCount} / ${s.totalLooks}`, `- **Custom backdrops:** ${s.backdropCount} / ${s.totalLooks}`,
    `- **Dynamic \`fromPage\` looks:** ${s.fromPageCount} / ${s.totalLooks}`,
    `- **Chrome / \`page\` overrides:** ${s.chromeCount} chrome, ${s.pageOverrideCount} page-token overrides`,
    `- **Total mesh complexity (8 keys × ${s.totalLooks} looks):** ${s.totalMeshVertices} vertices, ${s.totalMeshLines} lines`, '',
    '## Looks', '',
    '| ID | Name | Group | Bytes | Lines | Space | Backdrop | fromPage | Chrome / Page | Meshes (V/L) | Recommended Themes |',
    '| --- | --- | --- | ---: | ---: | --- | :---: | :---: | --- | ---: | --- |',
    ...report.looks.map(l => {
      const cp = [l.chrome && 'chrome:`' + l.chrome + '`', l.pageOverrides.length && l.pageOverrides.length + ' page'].filter(Boolean).join(', ') || '—';
      return `| \`${l.id}\` | ${l.name} | ${l.group} | ${l.bytes} | ${l.lines} | ${l.hasSpace ? '`' + l.spaceId + '`' : 'floors (default)'} | ${l.hasBackdrop ? 'yes' : 'no'} | ${l.hasFromPage ? 'yes' : 'no'} | ${cp} | ${l.mesh.vertices} / ${l.mesh.lines} | ${l.recommendedThemes.map(id => '`' + id + '`').join(', ')} |`;
    }), ''
  ].join('\n');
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
const usage = () => 'Usage: node tools/audit-looks.js [--json]\n\n  --json  Emit machine-readable JSON instead of a Markdown table';

if (require.main === module) {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); }
  catch (e) { console.error('audit-looks: ' + e.message); console.error(usage()); process.exit(1); }
  if (opts.help) { console.log(usage()); process.exit(0); }
  const r = auditLooks();
  if (opts.json) console.log(JSON.stringify(r, null, 2)); else process.stdout.write(formatMarkdown(r));
}
module.exports = { auditLooks, formatMarkdown, measureMeshComplexity, countLines, parseArgs, MESH_KEYS, ROOT, MEDIA };
