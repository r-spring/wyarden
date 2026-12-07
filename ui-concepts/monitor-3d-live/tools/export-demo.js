#!/usr/bin/env node
/* Wyarden 3D monitor: static website demo exporter and validator.
 *
 *   node tools/export-demo.js [--out <dir>]   writes a self-contained static demo bundle (default: dist/demo)
 *   node tools/export-demo.js --check         validates media/ for demo export without writing
 *
 * Automates step 7 of CONTRIBUTING.md: builds a standalone static copy of the monitor from media/
 * (matching lib/view.js's demo script wiring) with a clean static Content-Security-Policy and
 * deterministic LF-normalized output + demo-manifest.json. Zero npm dependencies (Node built-ins only).
 */
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const MEDIA = path.join(ROOT, 'media');
const DEFAULT_OUT = path.join(ROOT, 'dist', 'demo');
const TEXT_EXTENSIONS = new Set(['.css', '.html', '.js', '.json', '.md', '.svg', '.txt']);
const ASSET_EXTENSIONS = new Set(['.png', '.svg']);

function normalizeBytes(name, bytes) {
  return TEXT_EXTENSIONS.has(path.extname(name).toLowerCase())
    ? Buffer.from(bytes.toString('utf8').replace(/\r\n/g, '\n'), 'utf8')
    : bytes;
}

function sha256Hex(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function sha256Base64(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('base64');
}

/** Static CSP matching lib/view.js's restrictions, replacing per-request nonces with 'self' + inline script hash. */
function staticPolicy(inspectionHash) {
  return "default-src 'none'; script-src 'self' 'sha256-" + inspectionHash +
    "'; style-src 'self'; img-src 'self' data:; connect-src 'none'; base-uri 'none'; form-action 'none'";
}

/** Build the static demo index.html from media/page.html + lib/inspection.js, matching lib/view.js showDemo(). */
function buildDemoHtml(options = {}) {
  const root = options.root || ROOT;
  const mediaDir = options.mediaDir || path.join(root, 'media');
  const inspectionPath = options.inspectionPath || path.join(root, 'lib', 'inspection.js');
  const templatePath = path.join(mediaDir, 'page.html');

  if (!fs.existsSync(templatePath)) throw new Error('Template not found: ' + templatePath);
  if (!fs.existsSync(inspectionPath)) throw new Error('Inspection module not found: ' + inspectionPath);

  const template = fs.readFileSync(templatePath, 'utf8').replace(/\r\n/g, '\n');
  const inspection = fs.readFileSync(inspectionPath, 'utf8').replace(/\r\n/g, '\n');
  if (/<\/script/i.test(inspection)) throw new Error('lib/inspection.js contains a closing </script sequence');

  const inspectionBody = 'window.WyInspection = (function () { const module = { exports: {} };\n' +
    inspection + '\nreturn module.exports; })();';
  const inspectionHash = sha256Base64(inspectionBody);
  const csp = staticPolicy(inspectionHash);

  let html = template
    .split('{{csp}}').join(csp)
    .split(' nonce="{{nonce}}"').join('')
    .split('{{base}}/').join('')
    .split('{{base}}').join('.');

  const pageScript = '<script src="page.js"></script>';
  if (!html.includes(pageScript)) {
    throw new Error('media/page.html does not contain the expected page.js script tag');
  }

  const demoScripts =
    '<script>' + inspectionBody + '</script>\n' +
    '<script src="demo-scenario.js"></script>\n' +
    '<script src="demo-host.js"></script>\n' +
    pageScript;

  html = html.replace(pageScript, demoScripts);
  return { html, csp, inspectionHash, inspectionBody };
}

/** Extract external <script src>, <link href>, and inline <script> bodies from generated HTML. */
function extractReferences(html) {
  const clean = html.replace(/<!--[\s\S]*?-->/g, '');
  const scripts = [];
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

/** Validate the demo page and media/ assets without writing any files. */
function checkDemo(options = {}) {
  const root = options.root || ROOT;
  const mediaDir = options.mediaDir || path.join(root, 'media');
  const errors = [];
  let built;
  try {
    built = buildDemoHtml({ root, mediaDir, inspectionPath: options.inspectionPath });
  } catch (error) {
    return { ok: false, errors: [error.message], scripts: [], links: [], looks: [], html: '' };
  }

  const { html } = built;
  const unresolved = html.match(/\{\{[^}]*\}\}/g);
  if (unresolved) {
    errors.push('Unresolved template placeholders in index.html: ' + [...new Set(unresolved)].join(', '));
  }

  const cspMatch = /<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i.exec(html);
  if (!cspMatch) {
    errors.push('Missing Content-Security-Policy meta tag in index.html');
  } else {
    const csp = cspMatch[1];
    if (/'unsafe-inline'|'unsafe-eval'|nonce-/i.test(csp)) {
      errors.push('Static CSP must not contain unsafe-inline, unsafe-eval, or nonce directives: ' + csp);
    }
    const refsForCsp = extractReferences(html);
    for (const body of refsForCsp.inlineScripts) {
      const expectedHash = "'sha256-" + sha256Base64(body) + "'";
      if (!csp.includes(expectedHash)) {
        errors.push('Static CSP is missing script hash ' + expectedHash + ' for inline script');
      }
    }
  }

  const { scripts, links, inlineScripts } = extractReferences(html);
  for (const ref of [...links, ...scripts]) {
    if (!isSafeRelativeRef(ref)) {
      errors.push('Unsafe or non-relative asset reference in index.html: ' + ref);
      continue;
    }
    const target = path.join(mediaDir, ref);
    if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
      errors.push('Referenced asset missing from media/: ' + ref);
    }
  }

  if (!links.includes('chrome-elbows.css')) {
    errors.push('Expected chrome-elbows.css to be linked in index.html');
  }

  const hasInspection = inlineScripts.some(body => body.includes('window.WyInspection'));
  if (!hasInspection) {
    errors.push('Inline window.WyInspection wrapper is missing from index.html');
  }

  const scenarioIdx = scripts.indexOf('demo-scenario.js');
  const hostIdx = scripts.indexOf('demo-host.js');
  const pageIdx = scripts.indexOf('page.js');
  if (scenarioIdx < 0) errors.push('demo-scenario.js is not loaded in index.html');
  if (hostIdx < 0) errors.push('demo-host.js is not loaded in index.html');
  if (pageIdx < 0) errors.push('page.js is not loaded in index.html');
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

  return { ok: errors.length === 0, errors, scripts, links, looks: lookIds || [], html };
}

/** Collect all files for the standalone demo bundle in memory (deterministic order & LF text). */
function collectBundleFiles(options = {}) {
  const root = options.root || ROOT;
  const mediaDir = options.mediaDir || path.join(root, 'media');
  const check = checkDemo(options);
  if (!check.ok) {
    throw new Error('Demo check failed:\n- ' + check.errors.join('\n- '));
  }

  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const relSet = new Set([...check.links, ...check.scripts, 'chrome-elbows.css']);
  for (const id of check.looks) relSet.add('look-' + id + '.js');

  for (const entry of fs.readdirSync(mediaDir, { withFileTypes: true })) {
    if (!entry.isFile() || entry.name.startsWith('.')) continue;
    if (ASSET_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
      relSet.add(entry.name);
    }
  }

  const fileMap = new Map();
  fileMap.set('index.html', Buffer.from(check.html, 'utf8'));
  for (const rel of [...relSet].sort()) {
    const raw = fs.readFileSync(path.join(mediaDir, rel));
    fileMap.set(rel, normalizeBytes(rel, raw));
  }

  const sortedNames = [...fileMap.keys()].sort();
  const manifestFiles = {};
  for (const name of sortedNames) {
    const buf = fileMap.get(name);
    manifestFiles[name] = { bytes: buf.length, sha256: sha256Hex(buf) };
  }
  const manifest = { version: pkg.version, files: manifestFiles };
  const manifestJson = JSON.stringify(manifest, null, 2) + '\n';

  return { version: pkg.version, files: fileMap, manifest, manifestJson };
}

/** Write the standalone static demo bundle and demo-manifest.json into outDir. */
function exportDemo(options = {}) {
  const outDir = path.resolve(options.outDir || DEFAULT_OUT);
  const { version, files, manifest, manifestJson } = collectBundleFiles(options);

  fs.mkdirSync(outDir, { recursive: true });
  let totalBytes = 0;
  for (const name of [...files.keys()].sort()) {
    const dest = path.join(outDir, name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const data = files.get(name);
    fs.writeFileSync(dest, data);
    totalBytes += data.length;
  }
  const manifestPath = path.join(outDir, 'demo-manifest.json');
  fs.writeFileSync(manifestPath, Buffer.from(manifestJson, 'utf8'));

  return { outDir, version, fileCount: files.size, totalBytes, manifest, manifestPath };
}

function parseArgs(argv) {
  const opts = { check: false, outDir: DEFAULT_OUT, help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--check') {
      opts.check = true;
    } else if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (arg === '--out') {
      if (i + 1 >= argv.length || !argv[i + 1]) throw new Error('--out requires a directory path');
      opts.outDir = argv[++i];
    } else if (arg.startsWith('--out=')) {
      const value = arg.slice('--out='.length);
      if (!value) throw new Error('--out requires a directory path');
      opts.outDir = value;
    } else {
      throw new Error('Unknown argument: ' + arg);
    }
  }
  return opts;
}

function usage() {
  return [
    'Usage: node tools/export-demo.js [--out <dir>] [--check]',
    '',
    '  --out <dir>  Output directory for the static demo bundle (default: dist/demo)',
    '  --check      Validate demo HTML, host wiring, and media assets without writing'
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
      ' stylesheets, ' + result.looks.length + ' looks verified.');
    process.exit(0);
  }
  try {
    const result = exportDemo({ outDir: opts.outDir });
    console.log('Exported Wyarden 3D Monitor demo v' + result.version + ': ' +
      result.fileCount + ' files (' + result.totalBytes + ' bytes) + demo-manifest.json -> ' + result.outDir);
  } catch (error) {
    console.error('export-demo: ' + error.message);
    process.exit(1);
  }
}

module.exports = {
  buildDemoHtml,
  extractReferences,
  checkDemo,
  collectBundleFiles,
  exportDemo,
  normalizeBytes,
  sha256Hex,
  sha256Base64,
  staticPolicy,
  parseArgs,
  DEFAULT_OUT,
  ROOT,
  MEDIA,
  TEXT_EXTENSIONS
};
