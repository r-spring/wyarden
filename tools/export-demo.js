#!/usr/bin/env node
// @ts-check
/* Wyarden 3D monitor: static website demo exporter and validator. */
'use strict';
const crypto = require('node:crypto'), fs = require('node:fs'), path = require('node:path');

const ROOT = path.resolve(__dirname, '..'), REPO_ROOT = ROOT;
const MEDIA = path.join(ROOT, 'media'), DEFAULT_OUT = path.join(ROOT, 'dist', 'demo');
const TEXT_EXTENSIONS = new Set(['.css', '.html', '.js', '.json', '.md', '.svg', '.txt']);
const TEXT_BASENAMES = new Set(['LICENSE']), ASSET_EXTENSIONS = new Set(['.png', '.svg']);
const INSPECTION_FILE = 'inspection.browser.js', LAYOUTS = new Set(['standalone', 'rt']);

const isTextFile = name => TEXT_EXTENSIONS.has(path.extname(name).toLowerCase()) || TEXT_BASENAMES.has(path.basename(name));
const normalizeBytes = (name, bytes) => (isTextFile(name) ? Buffer.from(bytes.toString('utf8').replace(/\r\n/g, '\n'), 'utf8') : bytes);
const sha256Hex = buf => crypto.createHash('sha256').update(buf).digest('hex');
const sha256Base64 = text => crypto.createHash('sha256').update(text, 'utf8').digest('base64');
const staticPolicy = () => "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'none'; base-uri 'none'; form-action 'none'";
const isSafeRelativeRef = ref => typeof ref === 'string' && ref.length > 0 && !ref.includes('\\') && !ref.includes('\0') && !/^(?:[a-z]+:|\/\/|\/)/i.test(ref) && !ref.split('/').includes('..');

const isRegularFile = p => { try { return fs.lstatSync(p).isFile(); } catch { return false; } };

/** @param {{ root?: string, inspectionPath?: string, version?: string }} [options] */
function buildInspectionBrowser(options = {}) {
  const root = options.root || ROOT, inspectionPath = options.inspectionPath || path.join(root, 'lib', 'inspection.js');
  if (!fs.existsSync(inspectionPath)) throw new Error('Inspection module not found: ' + inspectionPath);
  let version = options.version;
  if (!version && fs.existsSync(path.join(root, 'package.json'))) version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  const safeVersion = version ? String(version).replace(/\*\//g, '').replace(/[\r\n]+/g, ' ').trim() : '';
  const source = fs.readFileSync(inspectionPath, 'utf8').replace(/\r\n/g, '\n').replace(/\n+$/, '');
  return (safeVersion ? `/* lib/inspection.js of Wyarden ${safeVersion}, wrapped for a browser. */\n` : '/* lib/inspection.js wrapped for a browser. */\n') +
    'window.WyInspection = (function () { const module = { exports: {} };\n' + source + '\nreturn module.exports; })();\n';
}

/** @param {{ root?: string, mediaDir?: string, inspectionPath?: string, version?: string, assetPrefix?: string }} [options] */
function buildDemoHtml(options = {}) {
  const root = options.root || ROOT, mediaDir = options.mediaDir || path.join(root, 'media'), uiTemplate = path.join(root, 'ui', 'page.html');
  const templatePath = [uiTemplate, path.join(mediaDir, 'page.html'), path.join(ROOT, 'ui', 'page.html')].find(p => fs.existsSync(p));
  if (!templatePath) throw new Error('Template not found: ' + uiTemplate);
  const inspectionBrowser = buildInspectionBrowser(options), csp = staticPolicy();
  const rawPrefix = typeof options.assetPrefix === 'string' ? options.assetPrefix.replace(/^\/+|\/+$/g, '') : '';
  if (rawPrefix && (!isSafeRelativeRef(rawPrefix) || /["'<>\s&?#]/.test(rawPrefix))) throw new Error('Unsafe assetPrefix: ' + options.assetPrefix);
  const prefix = rawPrefix ? rawPrefix + '/' : '';
  let html = fs.readFileSync(templatePath, 'utf8').replace(/\r\n/g, '\n')
    .replace(/<meta\s+http-equiv="Content-Security-Policy"\s+content="[^"]*"\s*\/?>/i, () => `<meta http-equiv="Content-Security-Policy" content="${csp}">`)
    .split('{{csp}}').join(csp).split(' nonce="{{nonce}}"').join('').split('{{base}}/').join(prefix).split('{{base}}').join(rawPrefix || '.')
    .replace(/(href|src)="\.\.\/media\//g, (_, attr) => `${attr}="${prefix}`)
    // The static demo has no Entomatica around it: demo-host.js alone provides acquireVsCodeApi.
    .replace(/<script\s+src="[^"]*entomatica-host\.js"><\/script>\s*\n?/g, '');
  const pageScript = `<script src="${prefix}page.js"></script>`;
  if (!html.includes(pageScript)) throw new Error('ui/page.html does not contain the expected page.js script tag');
  const demoScripts = [INSPECTION_FILE, 'demo-scenario.js', 'demo-host.js'].map(f => `<script src="${prefix}${f}"></script>\n`).join('') + pageScript;
  return { html: html.replace(pageScript, () => demoScripts), csp, inspectionBrowser };
}

/** @param {string} html */
function extractReferences(html) {
  const clean = html.replace(/<!--[\s\S]*?-->/g, '');
  /** @type {string[]} */ const scripts = [], /** @type {string[]} */ inlineScripts = [], /** @type {string[]} */ links = [];
  for (const m of clean.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const src = /\bsrc=(?:"([^"]+)"|'([^']+)')/i.exec(m[1]);
    if (src) scripts.push(src[1] || src[2]); else inlineScripts.push(m[2]);
  }
  for (const m of clean.matchAll(/<link\b([^>]*)>/gi)) {
    const href = /\bhref=(?:"([^"]+)"|'([^']+)')/i.exec(m[1]);
    if (href) links.push(href[1] || href[2]);
  }
  return { scripts, links, inlineScripts };
}

function loadLookIds(mediaDir) {
  const p = path.join(mediaDir, 'looks.js');
  if (!fs.existsSync(p)) return null;
  delete require.cache[require.resolve(p)];
  const r = require(p);
  return typeof r.ids === 'function' ? r.ids() : null;
}

/** @param {{ root?: string, mediaDir?: string, inspectionPath?: string, version?: string }} [options] */
function checkDemo(options = {}) {
  const root = options.root || ROOT, mediaDir = options.mediaDir || path.join(root, 'media');
  /** @type {string[]} */ const errors = [];
  let built;
  try { built = buildDemoHtml({ root, mediaDir, inspectionPath: options.inspectionPath, version: options.version }); }
  catch (e) { return { ok: false, errors: [e.message], scripts: [], links: [], looks: [], html: '', inspectionBrowser: '' }; }
  const { html, inspectionBrowser } = built;
  const unresolved = html.match(/\{\{[^}]*\}\}/g);
  if (unresolved) errors.push('Unresolved template placeholders in index.html: ' + [...new Set(unresolved)].join(', '));
  const { scripts, links, inlineScripts } = extractReferences(html);
  if (inlineScripts.length) errors.push("Static demo HTML must contain zero inline <script> blocks (wyarden.com _headers enforces script-src 'self')");
  const cspMatch = /<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i.exec(html);
  if (!cspMatch) errors.push('Missing Content-Security-Policy meta tag in index.html');
  else {
    const csp = cspMatch[1];
    if (/'unsafe-inline'|'unsafe-eval'|nonce-|'sha256-/i.test(csp)) errors.push('Static CSP must not contain unsafe-inline, unsafe-eval, nonce, or inline hash directives: ' + csp);
    if (!/\bscript-src\s+'self'(?:;|$)/.test(csp)) errors.push("Static CSP must enforce script-src 'self': " + csp);
  }
  if (!inspectionBrowser.includes('window.WyInspection')) errors.push('Generated ' + INSPECTION_FILE + ' does not define window.WyInspection');
  const resolvedMedia = path.resolve(mediaDir);
  for (const ref of [...links, ...scripts]) {
    if (!isSafeRelativeRef(ref)) { errors.push('Unsafe or non-relative asset reference in index.html: ' + ref); continue; }
    if (ref === INSPECTION_FILE) continue;
    const target = path.resolve(resolvedMedia, ref), rel = path.relative(resolvedMedia, target);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) errors.push('Asset reference escapes media/: ' + ref);
    else if (!isRegularFile(target)) errors.push('Referenced asset missing from media/: ' + ref);
  }
  if (!links.includes('chrome-elbows.css')) errors.push('Expected chrome-elbows.css to be linked in index.html');
  const order = [INSPECTION_FILE, 'demo-scenario.js', 'demo-host.js', 'page.js'], idxs = order.map(f => scripts.indexOf(f));
  order.forEach((f, i) => { if (idxs[i] < 0) errors.push(f + ' is not loaded in index.html'); });
  for (let i = 0; i < order.length - 1; i++) if (idxs[i] >= 0 && idxs[i + 1] >= 0 && idxs[i] >= idxs[i + 1]) errors.push(order[i] + ' must load before ' + order[i + 1]);
  const checkSrc = (file, re, msg) => { const p = path.join(mediaDir, file); if (fs.existsSync(p) && !re.test(fs.readFileSync(p, 'utf8'))) errors.push(msg); };
  checkSrc('demo-host.js', /window\.acquireVsCodeApi\s*=/, 'media/demo-host.js does not wire window.acquireVsCodeApi in place of the VS Code webview host');
  checkSrc('demo-scenario.js', /window\.WyScenario\s*=/, 'media/demo-scenario.js does not define window.WyScenario');
  const lookIds = loadLookIds(mediaDir);
  if (!lookIds?.length) errors.push('Could not load look list from media/looks.js');
  else {
    const looksIdx = scripts.indexOf('looks.js'), themesIdx = scripts.indexOf('themes.js');
    for (const id of lookIds) {
      const file = 'look-' + id + '.js', idx = scripts.indexOf(file), disk = path.join(mediaDir, file);
      if (idx < 0) errors.push(`Look "${id}" from media/looks.js is missing <script src="${file}"> in index.html`);
      else { if (looksIdx >= 0 && idx < looksIdx) errors.push(file + ' must load after looks.js'); if (themesIdx >= 0 && idx > themesIdx) errors.push(file + ' must load before themes.js'); }
      if (!isRegularFile(disk)) errors.push('Look file missing from media/: ' + file);
    }
  }
  return { ok: !errors.length, errors, scripts, links, looks: lookIds || [], html, inspectionBrowser };
}

/** @param {{ root?: string, mediaDir?: string, layout?: string, licensePath?: string, inspectionPath?: string, version?: string }} [options] */
function collectBundleFiles(options = {}) {
  const root = options.root || ROOT, mediaDir = options.mediaDir || path.join(root, 'media'), layout = options.layout || 'standalone';
  if (!LAYOUTS.has(layout)) throw new Error('Unknown layout: ' + layout + ' (expected standalone or rt)');
  const check = checkDemo(options);
  if (!check.ok) throw new Error('Demo check failed:\n- ' + check.errors.join('\n- '));
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const relSet = new Set([...check.links, ...check.scripts, 'chrome-elbows.css', ...check.looks.map(id => 'look-' + id + '.js')]);
  relSet.delete(INSPECTION_FILE);
  for (const e of fs.readdirSync(mediaDir, { withFileTypes: true })) if (e.isFile() && !e.name.startsWith('.') && ASSET_EXTENSIONS.has(path.extname(e.name).toLowerCase())) relSet.add(e.name);
  if (layout === 'rt' && fs.existsSync(path.join(mediaDir, 'replay-host.js'))) relSet.add('replay-host.js');
  /** @type {Map<string, Buffer>} */ const files = new Map();
  if (layout === 'standalone') files.set('index.html', Buffer.from(check.html, 'utf8'));
  files.set(INSPECTION_FILE, Buffer.from(check.inspectionBrowser, 'utf8'));
  for (const rel of [...relSet].sort()) files.set(rel, normalizeBytes(rel, fs.readFileSync(path.join(mediaDir, rel))));
  if (layout === 'rt') {
    const lic = options.licensePath || path.resolve(root, '..', '..', 'LICENSE');
    if (isRegularFile(lic)) files.set('LICENSE', normalizeBytes('LICENSE', fs.readFileSync(lic)));
  }
  /** @type {Record<string, { bytes: number, sha256: string }>} */ const manifestFiles = {};
  for (const name of [...files.keys()].sort()) { const buf = files.get(name); manifestFiles[name] = { bytes: buf.length, sha256: sha256Hex(buf) }; }
  const manifest = { version: pkg.version, layout, files: manifestFiles };
  return { version: pkg.version, layout, files, manifest, manifestJson: JSON.stringify(manifest, null, 2) + '\n' };
}

/** @param {string} outDir @param {Map<string, Buffer>} files @param {{ ignoreExtra?: string[] }} [options] */
function diffTarget(outDir, files, options = {}) {
  const ignore = new Set(options.ignoreExtra || []), exists = fs.existsSync(outDir) && fs.statSync(outDir).isDirectory();
  /** @type {string[]} */ const added = [], /** @type {string[]} */ changed = [], /** @type {string[]} */ unchanged = [], /** @type {string[]} */ extra = [];
  for (const name of [...files.keys()].sort()) {
    const dest = path.join(outDir, name);
    if (!exists || !isRegularFile(dest)) added.push(name);
    else (Buffer.compare(normalizeBytes(name, fs.readFileSync(dest)), files.get(name)) === 0 ? unchanged : changed).push(name);
  }
  if (exists) {
    for (const e of fs.readdirSync(outDir, { withFileTypes: true })) if (e.isFile() && !e.name.startsWith('.') && !files.has(e.name) && !ignore.has(e.name)) extra.push(e.name);
    extra.sort();
  }
  return { exists, added, changed, unchanged, extra };
}
function formatDiffSummary(d) {
  const lines = [`Diff vs target (${d.exists ? 'existing directory' : 'new directory'}): ${d.added.length} added, ${d.changed.length} changed, ${d.unchanged.length} unchanged, ${d.extra.length} extra`];
  if (d.added.length) lines.push('  + added:   ' + d.added.join(', '));
  if (d.changed.length) lines.push('  ~ changed: ' + d.changed.join(', '));
  if (d.extra.length) lines.push('  ? extra:   ' + d.extra.join(', '));
  return lines.join('\n');
}

/** @param {{ outDir?: string, dryRun?: boolean, root?: string, mediaDir?: string, layout?: string, licensePath?: string, inspectionPath?: string, version?: string }} [options] */
function exportDemo(options = {}) {
  const outDir = path.resolve(options.outDir || DEFAULT_OUT), dryRun = options.dryRun === true;
  const { version, layout, files, manifest, manifestJson } = collectBundleFiles(options);
  const writeManifest = layout === 'standalone', manifestPath = writeManifest ? path.join(outDir, 'demo-manifest.json') : null;
  const diff = diffTarget(outDir, files, { ignoreExtra: writeManifest ? ['demo-manifest.json'] : [] });
  const totalBytes = [...files.values()].reduce((n, b) => n + b.length, 0);
  if (!dryRun) {
    fs.mkdirSync(outDir, { recursive: true });
    for (const name of [...files.keys()].sort()) { const dest = path.join(outDir, name); fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.writeFileSync(dest, files.get(name)); }
    if (manifestPath) fs.writeFileSync(manifestPath, Buffer.from(manifestJson, 'utf8'));
  }
  return { outDir, version, layout, dryRun, fileCount: files.size, totalBytes, manifest, manifestPath, diff };
}

/** @param {string[]} argv */
function parseArgs(argv) {
  const opts = { check: false, dryRun: false, layout: 'standalone', outDir: DEFAULT_OUT, help: false };
  const val = (i, flag, msg) => { const v = argv[i].includes('=') ? argv[i].slice(flag.length + 1) : argv[i + 1]; if (!v) throw new Error(msg); return v; };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--check') opts.check = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '-h' || a === '--help') opts.help = true;
    else if (a === '--out' || a.startsWith('--out=')) { opts.outDir = val(i, '--out', '--out requires a directory path'); if (a === '--out') i++; }
    else if (a === '--layout' || a.startsWith('--layout=')) { opts.layout = val(i, '--layout', '--layout requires standalone or rt'); if (a === '--layout') i++; }
    else throw new Error('Unknown argument: ' + a);
  }
  if (!LAYOUTS.has(opts.layout)) throw new Error('Unknown layout: ' + opts.layout + ' (expected standalone or rt)');
  return opts;
}
const usage = () => [
  'Usage: node tools/export-demo.js [--out <dir>] [--layout standalone|rt] [--dry-run] [--check]', '',
  '  --out <dir>              Output directory for the demo bundle (default: dist/demo)',
  '  --layout standalone|rt   Bundle layout: standalone (index.html + assets + manifest) or rt (wyarden.com public/monitor/rt/ runtime files)',
  '  --dry-run                Preview bundle and diff against --out without writing any files',
  '  --check                  Validate demo HTML, host wiring, and media assets without writing'
].join('\n');

if (require.main === module) {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); } catch (e) { console.error('export-demo: ' + e.message); console.error(usage()); process.exit(1); }
  if (opts.help) { console.log(usage()); process.exit(0); }
  if (opts.check) {
    const r = checkDemo();
    if (!r.ok) { console.error('Demo check FAILED:'); for (const err of r.errors) console.error('  - ' + err); process.exit(1); }
    console.log(`Demo check OK: ${r.scripts.length} scripts, ${r.links.length} stylesheets, ${r.looks.length} looks verified (0 inline scripts).`);
    process.exit(0);
  }
  try {
    const r = exportDemo({ outDir: opts.outDir, layout: opts.layout, dryRun: opts.dryRun });
    console.log(`${r.dryRun ? 'Dry-run' : 'Exported'} Wyarden 3D Monitor demo v${r.version} [${r.layout}]: ${r.fileCount} files (${r.totalBytes} bytes)${r.manifestPath ? ' + demo-manifest.json' : ''} -> ${r.outDir}`);
    if (r.dryRun || r.diff.exists) console.log(formatDiffSummary(r.diff));
  } catch (e) { console.error('export-demo: ' + e.message); process.exit(1); }
}

module.exports = {
  buildInspectionBrowser, buildDemoHtml, extractReferences, checkDemo, collectBundleFiles, diffTarget, formatDiffSummary, exportDemo,
  normalizeBytes, sha256Hex, sha256Base64, staticPolicy, parseArgs, DEFAULT_OUT, ROOT, REPO_ROOT, MEDIA, INSPECTION_FILE, TEXT_EXTENSIONS
};
