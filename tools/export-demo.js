#!/usr/bin/env node
// @ts-check
/* Wyarden 3D monitor: static website demo exporter and validator.
 *
 *   node tools/export-demo.js [--out <dir>] [--layout standalone|rt] [--dry-run]
 *   node tools/export-demo.js --check
 *
 * Automates step 7 of CONTRIBUTING.md: builds a standalone static copy of the monitor from media/
 * (matching lib/view.js's demo script wiring and wyarden.com's public/monitor/ structure) with a
 * clean static Content-Security-Policy (no inline scripts, compatible with wyarden.com's _headers),
 * external inspection.browser.js, deterministic LF-normalized output, optional --dry-run diff
 * summary against an existing target directory, and demo-manifest.json. Zero npm dependencies
 * (Node built-ins only).
 */
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = ROOT;
const MEDIA = path.join(ROOT, 'media');
const UI_DIR = path.join(ROOT, 'ui');
const DEFAULT_OUT = path.join(ROOT, 'dist', 'demo');
const TEXT_EXTENSIONS = new Set(['.css', '.html', '.js', '.json', '.md', '.svg', '.txt']);
const TEXT_BASENAMES = new Set(['LICENSE']);
const ASSET_EXTENSIONS = new Set(['.png', '.svg']);
const INSPECTION_FILE = 'inspection.browser.js';
const LAYOUTS = new Set(['standalone', 'rt']);

function isTextFile(name) {
  return TEXT_EXTENSIONS.has(path.extname(name).toLowerCase()) ||
    TEXT_BASENAMES.has(path.basename(name));
}

function normalizeBytes(name, bytes) {
  return isTextFile(name)
    ? Buffer.from(bytes.toString('utf8').replace(/\r\n/g, '\n'), 'utf8')
    : bytes;
}

function sha256Hex(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function sha256Base64(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('base64');
}

/** Static CSP matching wyarden.com's public/monitor/stage.html and public/_headers (zero inline scripts). */
function staticPolicy() {
  return "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'none'; base-uri 'none'; form-action 'none'";
}

/**
 * Wrap CommonJS lib/inspection.js as an external browser script (matching public/monitor/rt/inspection.browser.js).
 * @param {{ root?: string, inspectionPath?: string, version?: string }} [options]
 */
function buildInspectionBrowser(options = {}) {
  const root = options.root || ROOT;
  const inspectionPath = options.inspectionPath || path.join(root, 'lib', 'inspection.js');
  if (!fs.existsSync(inspectionPath)) throw new Error('Inspection module not found: ' + inspectionPath);

  let version = options.version;
  if (!version) {
    const pkgPath = path.join(root, 'package.json');
    if (fs.existsSync(pkgPath)) {
      version = JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version;
    }
  }
  const source = fs.readFileSync(inspectionPath, 'utf8').replace(/\r\n/g, '\n').replace(/\n+$/, '');
  const header = version
    ? '/* lib/inspection.js of Wyarden ' + version + ', wrapped for a browser. */\n'
    : '/* lib/inspection.js wrapped for a browser. */\n';
  return header +
    'window.WyInspection = (function () { const module = { exports: {} };\n' +
    source + '\n' +
    'return module.exports; })();\n';
}

/**
 * Build the static demo index.html from media/page.html + external inspection.browser.js.
 * @param {{ root?: string, mediaDir?: string, inspectionPath?: string, version?: string, assetPrefix?: string }} [options]
 */
function buildDemoHtml(options = {}) {
  const root = options.root || ROOT;
  const mediaDir = options.mediaDir || path.join(root, 'media');
  const uiTemplate = path.join(root, 'ui', 'page.html');
  const legacyTemplate = path.join(mediaDir, 'page.html');
  const defaultTemplate = path.join(ROOT, 'ui', 'page.html');
  const templatePath = fs.existsSync(uiTemplate)
    ? uiTemplate
    : fs.existsSync(legacyTemplate)
      ? legacyTemplate
      : defaultTemplate;
  if (!fs.existsSync(templatePath)) throw new Error('Template not found: ' + uiTemplate);

  const inspectionBrowser = buildInspectionBrowser(options);
  const template = fs.readFileSync(templatePath, 'utf8').replace(/\r\n/g, '\n');
  const csp = staticPolicy();

  const rawPrefix = typeof options.assetPrefix === 'string' ? options.assetPrefix.replace(/^\/+|\/+$/g, '') : '';
  const prefix = rawPrefix ? rawPrefix + '/' : '';
  const baseValue = rawPrefix || '.';

  let html = template
    .replace(/<meta\s+http-equiv="Content-Security-Policy"\s+content="[^"]*"\s*\/?>/i,
      '<meta http-equiv="Content-Security-Policy" content="' + csp + '">')
    .split('{{csp}}').join(csp)
    .split(' nonce="{{nonce}}"').join('')
    .split('{{base}}/').join(prefix)
    .split('{{base}}').join(baseValue)
    .replace(/(href|src)="\.\.\/media\//g, '$1="' + prefix);

  // Strip entomatica-host.js in static demo exports so demo-host.js cleanly owns acquireVsCodeApi.
  html = html.replace(/<script\s+src="[^"]*entomatica-host\.js"><\/script>\s*\n?/g, '');

  const pageScript = '<script src="' + prefix + 'page.js"></script>';
  if (!html.includes(pageScript)) {
    throw new Error('ui/page.html does not contain the expected page.js script tag');
  }

  const demoScripts =
    '<script src="' + prefix + INSPECTION_FILE + '"></script>\n' +
    '<script src="' + prefix + 'demo-scenario.js"></script>\n' +
    '<script src="' + prefix + 'demo-host.js"></script>\n' +
    pageScript;

  html = html.replace(pageScript, demoScripts);
  return { html, csp, inspectionBrowser };
}

/**
 * Extract external <script src>, <link href>, and inline <script> bodies from generated HTML.
 * @param {string} html
 */
function extractReferences(html) {
  const clean = html.replace(/<!--[\s\S]*?-->/g, '');
  /** @type {string[]} */
  const scripts = [];
  /** @type {string[]} */
  const inlineScripts = [];
  const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = scriptRe.exec(clean)) !== null) {
    const attrs = match[1];
    const body = match[2];
    const srcMatch = /\bsrc="([^"]+)"/i.exec(attrs);
    if (srcMatch) scripts.push(srcMatch[1]);
    else inlineScripts.push(body);
  }
  /** @type {string[]} */
  const links = [];
  const linkRe = /<link\b([^>]*)>/gi;
  while ((match = linkRe.exec(clean)) !== null) {
    const hrefMatch = /\bhref="([^"]+)"/i.exec(match[1]);
    if (hrefMatch) links.push(hrefMatch[1]);
  }
  return { scripts, links, inlineScripts };
}

function isSafeRelativeRef(ref) {
  return typeof ref === 'string' && ref.length > 0 &&
    !/^(?:[a-z]+:|\/\/|\/)/i.test(ref) &&
    !ref.split('/').includes('..');
}

function loadLookIds(mediaDir) {
  const looksPath = path.join(mediaDir, 'looks.js');
  if (!fs.existsSync(looksPath)) return null;
  delete require.cache[require.resolve(looksPath)];
  const registry = require(looksPath);
  return typeof registry.ids === 'function' ? registry.ids() : null;
}

/**
 * Validate the demo page and media/ assets without writing any files.
 * @param {{ root?: string, mediaDir?: string, inspectionPath?: string, version?: string }} [options]
 */
function checkDemo(options = {}) {
  const root = options.root || ROOT;
  const mediaDir = options.mediaDir || path.join(root, 'media');
  /** @type {string[]} */
  const errors = [];
  let built;
  try {
    built = buildDemoHtml({
      root,
      mediaDir,
      inspectionPath: options.inspectionPath,
      version: options.version
    });
  } catch (error) {
    return { ok: false, errors: [error.message], scripts: [], links: [], looks: [], html: '', inspectionBrowser: '' };
  }

  const { html, inspectionBrowser } = built;
  const unresolved = html.match(/\{\{[^}]*\}\}/g);
  if (unresolved) {
    errors.push('Unresolved template placeholders in index.html: ' + [...new Set(unresolved)].join(', '));
  }

  const { scripts, links, inlineScripts } = extractReferences(html);
  if (inlineScripts.length > 0) {
    errors.push('Static demo HTML must contain zero inline <script> blocks (wyarden.com _headers enforces script-src \'self\')');
  }

  const cspMatch = /<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i.exec(html);
  if (!cspMatch) {
    errors.push('Missing Content-Security-Policy meta tag in index.html');
  } else {
    const csp = cspMatch[1];
    if (/'unsafe-inline'|'unsafe-eval'|nonce-|'sha256-/i.test(csp)) {
      errors.push('Static CSP must not contain unsafe-inline, unsafe-eval, nonce, or inline hash directives: ' + csp);
    }
    if (!/\bscript-src\s+'self'(?:;|$)/.test(csp)) {
      errors.push("Static CSP must enforce script-src 'self': " + csp);
    }
  }

  if (!inspectionBrowser.includes('window.WyInspection')) {
    errors.push('Generated ' + INSPECTION_FILE + ' does not define window.WyInspection');
  }

  for (const ref of [...links, ...scripts]) {
    if (!isSafeRelativeRef(ref)) {
      errors.push('Unsafe or non-relative asset reference in index.html: ' + ref);
      continue;
    }
    if (ref === INSPECTION_FILE) continue;
    const target = path.join(mediaDir, ref);
    if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
      errors.push('Referenced asset missing from media/: ' + ref);
    }
  }

  if (!links.includes('chrome-elbows.css')) {
    errors.push('Expected chrome-elbows.css to be linked in index.html');
  }

  const inspectionIdx = scripts.indexOf(INSPECTION_FILE);
  const scenarioIdx = scripts.indexOf('demo-scenario.js');
  const hostIdx = scripts.indexOf('demo-host.js');
  const pageIdx = scripts.indexOf('page.js');
  if (inspectionIdx < 0) errors.push(INSPECTION_FILE + ' is not loaded in index.html');
  if (scenarioIdx < 0) errors.push('demo-scenario.js is not loaded in index.html');
  if (hostIdx < 0) errors.push('demo-host.js is not loaded in index.html');
  if (pageIdx < 0) errors.push('page.js is not loaded in index.html');
  if (inspectionIdx >= 0 && scenarioIdx >= 0 && inspectionIdx >= scenarioIdx) {
    errors.push(INSPECTION_FILE + ' must load before demo-scenario.js');
  }
  if (scenarioIdx >= 0 && hostIdx >= 0 && scenarioIdx >= hostIdx) {
    errors.push('demo-scenario.js must load before demo-host.js');
  }
  if (hostIdx >= 0 && pageIdx >= 0 && hostIdx >= pageIdx) {
    errors.push('demo-host.js must load before page.js');
  }

  const demoHostPath = path.join(mediaDir, 'demo-host.js');
  if (fs.existsSync(demoHostPath)) {
    const demoHostSrc = fs.readFileSync(demoHostPath, 'utf8');
    if (!/window\.acquireVsCodeApi\s*=/.test(demoHostSrc)) {
      errors.push('media/demo-host.js does not wire window.acquireVsCodeApi in place of the VS Code webview host');
    }
  }
  const demoScenarioPath = path.join(mediaDir, 'demo-scenario.js');
  if (fs.existsSync(demoScenarioPath)) {
    const demoScenarioSrc = fs.readFileSync(demoScenarioPath, 'utf8');
    if (!/window\.WyScenario\s*=/.test(demoScenarioSrc)) {
      errors.push('media/demo-scenario.js does not define window.WyScenario');
    }
  }

  const lookIds = loadLookIds(mediaDir);
  if (!lookIds || !lookIds.length) {
    errors.push('Could not load look list from media/looks.js');
  } else {
    const looksIdx = scripts.indexOf('looks.js');
    const themesIdx = scripts.indexOf('themes.js');
    for (const id of lookIds) {
      const file = 'look-' + id + '.js';
      const idx = scripts.indexOf(file);
      if (idx < 0) {
        errors.push('Look "' + id + '" from media/looks.js is missing <script src="' + file + '"> in index.html');
      } else {
        if (looksIdx >= 0 && idx < looksIdx) errors.push(file + ' must load after looks.js');
        if (themesIdx >= 0 && idx > themesIdx) errors.push(file + ' must load before themes.js');
      }
      const diskPath = path.join(mediaDir, file);
      if (!fs.existsSync(diskPath) || !fs.statSync(diskPath).isFile()) {
        errors.push('Look file missing from media/: ' + file);
      }
    }
  }

  return { ok: errors.length === 0, errors, scripts, links, looks: lookIds || [], html, inspectionBrowser };
}

/**
 * Collect all files for the demo bundle in memory (deterministic order & LF text).
 * @param {{ root?: string, mediaDir?: string, layout?: string, licensePath?: string, inspectionPath?: string, version?: string }} [options]
 */
function collectBundleFiles(options = {}) {
  const root = options.root || ROOT;
  const mediaDir = options.mediaDir || path.join(root, 'media');
  const layout = options.layout || 'standalone';
  if (!LAYOUTS.has(layout)) {
    throw new Error('Unknown layout: ' + layout + ' (expected standalone or rt)');
  }

  const check = checkDemo(options);
  if (!check.ok) {
    throw new Error('Demo check failed:\n- ' + check.errors.join('\n- '));
  }

  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const relSet = new Set([...check.links, ...check.scripts, 'chrome-elbows.css']);
  relSet.delete(INSPECTION_FILE);
  for (const id of check.looks) relSet.add('look-' + id + '.js');

  for (const entry of fs.readdirSync(mediaDir, { withFileTypes: true })) {
    if (!entry.isFile() || entry.name.startsWith('.')) continue;
    if (ASSET_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
      relSet.add(entry.name);
    }
  }
  if (layout === 'rt' && fs.existsSync(path.join(mediaDir, 'replay-host.js'))) {
    relSet.add('replay-host.js');
  }

  /** @type {Map<string, Buffer>} */
  const fileMap = new Map();
  if (layout === 'standalone') {
    fileMap.set('index.html', Buffer.from(check.html, 'utf8'));
  }
  fileMap.set(INSPECTION_FILE, Buffer.from(check.inspectionBrowser, 'utf8'));
  for (const rel of [...relSet].sort()) {
    const raw = fs.readFileSync(path.join(mediaDir, rel));
    fileMap.set(rel, normalizeBytes(rel, raw));
  }
  if (layout === 'rt') {
    const licensePath = options.licensePath || path.join(REPO_ROOT, 'LICENSE');
    if (fs.existsSync(licensePath) && fs.statSync(licensePath).isFile()) {
      fileMap.set('LICENSE', normalizeBytes('LICENSE', fs.readFileSync(licensePath)));
    }
  }

  const sortedNames = [...fileMap.keys()].sort();
  /** @type {Record<string, { bytes: number, sha256: string }>} */
  const manifestFiles = {};
  for (const name of sortedNames) {
    const buf = fileMap.get(name);
    manifestFiles[name] = { bytes: buf.length, sha256: sha256Hex(buf) };
  }
  const manifest = { version: pkg.version, layout, files: manifestFiles };
  const manifestJson = JSON.stringify(manifest, null, 2) + '\n';

  return { version: pkg.version, layout, files: fileMap, manifest, manifestJson };
}

/**
 * Compare a bundle's file map against an existing target directory without modifying anything.
 * @param {string} outDir
 * @param {Map<string, Buffer>} files
 * @param {{ ignoreExtra?: string[] }} [options]
 */
function diffTarget(outDir, files, options = {}) {
  const ignoreExtra = new Set(options.ignoreExtra || []);
  const exists = fs.existsSync(outDir) && fs.statSync(outDir).isDirectory();
  /** @type {string[]} */
  const added = [];
  /** @type {string[]} */
  const changed = [];
  /** @type {string[]} */
  const unchanged = [];
  /** @type {string[]} */
  const extra = [];

  for (const name of [...files.keys()].sort()) {
    const dest = path.join(outDir, name);
    if (!exists || !fs.existsSync(dest) || !fs.statSync(dest).isFile()) {
      added.push(name);
      continue;
    }
    const current = normalizeBytes(name, fs.readFileSync(dest));
    if (Buffer.compare(current, files.get(name)) === 0) unchanged.push(name);
    else changed.push(name);
  }

  if (exists) {
    for (const entry of fs.readdirSync(outDir, { withFileTypes: true })) {
      if (!entry.isFile() || entry.name.startsWith('.')) continue;
      if (!files.has(entry.name) && !ignoreExtra.has(entry.name)) {
        extra.push(entry.name);
      }
    }
    extra.sort();
  }

  return { exists, added, changed, unchanged, extra };
}

/** Format a concise human-readable summary of what changed compared to the target directory. */
function formatDiffSummary(diff) {
  const lines = [
    'Diff vs target (' + (diff.exists ? 'existing directory' : 'new directory') + '): ' +
      diff.added.length + ' added, ' +
      diff.changed.length + ' changed, ' +
      diff.unchanged.length + ' unchanged, ' +
      diff.extra.length + ' extra'
  ];
  if (diff.added.length) lines.push('  + added:   ' + diff.added.join(', '));
  if (diff.changed.length) lines.push('  ~ changed: ' + diff.changed.join(', '));
  if (diff.extra.length) lines.push('  ? extra:   ' + diff.extra.join(', '));
  return lines.join('\n');
}

/**
 * Write the static demo bundle (and demo-manifest.json in standalone layout) into outDir, or preview with dryRun.
 * @param {{ outDir?: string, dryRun?: boolean, root?: string, mediaDir?: string, layout?: string, licensePath?: string, inspectionPath?: string, version?: string }} [options]
 */
function exportDemo(options = {}) {
  const outDir = path.resolve(options.outDir || DEFAULT_OUT);
  const dryRun = options.dryRun === true;
  const { version, layout, files, manifest, manifestJson } = collectBundleFiles(options);
  const writeManifest = layout === 'standalone';
  const manifestPath = writeManifest ? path.join(outDir, 'demo-manifest.json') : null;

  const diff = diffTarget(outDir, files, { ignoreExtra: writeManifest ? ['demo-manifest.json'] : [] });

  let totalBytes = 0;
  for (const data of files.values()) totalBytes += data.length;

  if (!dryRun) {
    fs.mkdirSync(outDir, { recursive: true });
    for (const name of [...files.keys()].sort()) {
      const dest = path.join(outDir, name);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, files.get(name));
    }
    if (manifestPath) {
      fs.writeFileSync(manifestPath, Buffer.from(manifestJson, 'utf8'));
    }
  }

  return { outDir, version, layout, dryRun, fileCount: files.size, totalBytes, manifest, manifestPath, diff };
}

/** @param {string[]} argv */
function parseArgs(argv) {
  const opts = { check: false, dryRun: false, layout: 'standalone', outDir: DEFAULT_OUT, help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--check') {
      opts.check = true;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (arg === '--out') {
      if (i + 1 >= argv.length || !argv[i + 1]) throw new Error('--out requires a directory path');
      opts.outDir = argv[++i];
    } else if (arg.startsWith('--out=')) {
      const value = arg.slice('--out='.length);
      if (!value) throw new Error('--out requires a directory path');
      opts.outDir = value;
    } else if (arg === '--layout') {
      if (i + 1 >= argv.length || !argv[i + 1]) throw new Error('--layout requires standalone or rt');
      opts.layout = argv[++i];
    } else if (arg.startsWith('--layout=')) {
      const value = arg.slice('--layout='.length);
      if (!value) throw new Error('--layout requires standalone or rt');
      opts.layout = value;
    } else {
      throw new Error('Unknown argument: ' + arg);
    }
  }
  if (!LAYOUTS.has(opts.layout)) {
    throw new Error('Unknown layout: ' + opts.layout + ' (expected standalone or rt)');
  }
  return opts;
}

function usage() {
  return [
    'Usage: node tools/export-demo.js [--out <dir>] [--layout standalone|rt] [--dry-run] [--check]',
    '',
    '  --out <dir>              Output directory for the demo bundle (default: dist/demo)',
    '  --layout standalone|rt   Bundle layout: standalone (index.html + assets + manifest) or rt (wyarden.com public/monitor/rt/ runtime files)',
    '  --dry-run                Preview bundle and diff against --out without writing any files',
    '  --check                  Validate demo HTML, host wiring, and media assets without writing'
  ].join('\n');
}

if (require.main === module) {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error('export-demo: ' + error.message);
    console.error(usage());
    process.exit(1);
  }
  if (opts.help) {
    console.log(usage());
    process.exit(0);
  }
  if (opts.check) {
    const result = checkDemo();
    if (!result.ok) {
      console.error('Demo check FAILED:');
      for (const err of result.errors) console.error('  - ' + err);
      process.exit(1);
    }
    console.log('Demo check OK: ' + result.scripts.length + ' scripts, ' + result.links.length +
      ' stylesheets, ' + result.looks.length + ' looks verified (0 inline scripts).');
    process.exit(0);
  }
  try {
    const result = exportDemo({ outDir: opts.outDir, layout: opts.layout, dryRun: opts.dryRun });
    const verb = result.dryRun ? 'Dry-run' : 'Exported';
    const manifestNote = result.manifestPath ? ' + demo-manifest.json' : '';
    console.log(verb + ' Wyarden 3D Monitor demo v' + result.version + ' [' + result.layout + ']: ' +
      result.fileCount + ' files (' + result.totalBytes + ' bytes)' + manifestNote + ' -> ' + result.outDir);
    if (result.dryRun || result.diff.exists) {
      console.log(formatDiffSummary(result.diff));
    }
  } catch (error) {
    console.error('export-demo: ' + error.message);
    process.exit(1);
  }
}

module.exports = {
  buildInspectionBrowser,
  buildDemoHtml,
  extractReferences,
  checkDemo,
  collectBundleFiles,
  diffTarget,
  formatDiffSummary,
  exportDemo,
  normalizeBytes,
  sha256Hex,
  sha256Base64,
  staticPolicy,
  parseArgs,
  DEFAULT_OUT,
  ROOT,
  REPO_ROOT,
  MEDIA,
  INSPECTION_FILE,
  TEXT_EXTENSIONS
};
