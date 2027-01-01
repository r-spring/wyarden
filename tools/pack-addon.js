#!/usr/bin/env node
// @ts-check
/* Wyarden 3D monitor: deterministic Entomatica Add-on v2 package builder & manifest validator.
 *
 *   node tools/pack-addon.js            validates manifest.json and writes dist/entomatica.wyarden-<version>.zip
 *   node tools/pack-addon.js --dir      also materializes dist/entomatica.wyarden-<version>/ bundle directory
 *   node tools/pack-addon.js --check    validates manifest.json and shipped assets without writing dist/
 *
 * Zero npm dependencies (Node built-ins only). Normalizes LF line endings and fixes ZIP timestamps
 * so the same source produces byte-identical archives across Windows and Linux.
 */
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const SHIPPED = ['manifest.json', 'package.json', 'addon.js', 'README.md', 'LICENSE', 'CHANGELOG.md', 'THIRD_PARTY_NOTICES.md', 'lib', 'ui', 'media'];
const TEXT_EXTENSIONS = new Set(['.css', '.html', '.js', '.json', '.md', '.svg', '.txt']);
const TEXT_BASENAMES = new Set(['LICENSE']);

const VALID_MODES = new Set(['bundle', 'companion', 'hybrid']);
const VALID_PLACEMENTS = new Set(['tab', 'floating', 'sidebar']);
const VALID_MOUNTS = new Set(['bar.pill', 'card.badge', 'composer.advisor', 'composer.action', 'settings.section']);
const VALID_RETENTIONS = new Set(['volatile', '7d', '30d', '90d', 'keep']);
const VALID_CAPABILITIES = new Set([
  'telemetry.lifecycle', 'telemetry.shape', 'telemetry.model', 'telemetry.usage', 'telemetry.outcome',
  'board.tasks', 'board.processes', 'board.activity', 'board.multi', 'inspect.ondemand',
  'action.focus', 'action.advise', 'action.propose_plan', 'action.record_verdict',
  'ui.slots', 'ui.panel'
]);
const VALID_ENTRY_TARGETS = new Set(['node', 'windows-x64', 'linux-x64', 'linux-arm64']);
const ID_RE = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/;
const LOCAL_ID_RE = /^[a-z][a-z0-9_-]{0,47}$/;
const SEMVER_RE = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;

function packageBytes(name, bytes) {
  const isText = TEXT_EXTENSIONS.has(path.extname(name).toLowerCase()) || TEXT_BASENAMES.has(path.basename(name));
  return isText ? Buffer.from(bytes.toString('utf8').replace(/\r\n/g, '\n'), 'utf8') : bytes;
}

function isSafeRelPath(rel) {
  if (typeof rel !== 'string' || !rel || rel.startsWith('/') || rel.includes('\\') || rel.includes('\0')) return false;
  return !rel.split('/').some(seg => seg === '' || seg === '.' || seg === '..');
}

/**
 * Strictly validate an Entomatica Add-on v2 `manifest.json` object against bundle root `root`.
 * @param {any} manifest
 * @param {string} [root]
 * @returns {string[]} array of validation error strings (empty when valid)
 */
function validateManifest(manifest, root = ROOT) {
  /** @type {string[]} */
  const errors = [];
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return ['manifest.json must be a JSON object'];
  }
  if (manifest.schema !== 2) errors.push('manifest.schema must be 2');
  if (typeof manifest.id !== 'string' || manifest.id.length < 3 || manifest.id.length > 64 || !ID_RE.test(manifest.id)) {
    errors.push('manifest.id must be a dotted lowercase ASCII identifier (3..64 chars)');
  }
  if (typeof manifest.name !== 'string' || !manifest.name.trim() || manifest.name.length > 64) {
    errors.push('manifest.name must be 1..64 chars');
  }
  if (typeof manifest.version !== 'string' || !SEMVER_RE.test(manifest.version)) {
    errors.push('manifest.version must be MAJOR.MINOR.PATCH semver');
  }
  if (!VALID_MODES.has(manifest.mode)) {
    errors.push('manifest.mode must be bundle, companion, or hybrid');
  }
  if (!manifest.publisher || typeof manifest.publisher !== 'object' || typeof manifest.publisher.name !== 'string' || !manifest.publisher.name.trim()) {
    errors.push('manifest.publisher.name is required');
  }

  // Entry validation
  if (manifest.mode !== 'companion') {
    if (!manifest.entry || typeof manifest.entry !== 'object' || !Object.keys(manifest.entry).length) {
      errors.push('manifest.entry must declare at least one runnable target');
    } else {
      for (const [target, rel] of Object.entries(manifest.entry)) {
        if (!VALID_ENTRY_TARGETS.has(target)) errors.push('unknown manifest.entry target: ' + target);
        if (!isSafeRelPath(rel)) {
          errors.push('invalid relative path in manifest.entry.' + target);
        } else {
          const full = path.join(root, /** @type {string} */ (rel));
          if (!fs.existsSync(full) || !fs.lstatSync(full).isFile()) {
            errors.push('manifest.entry.' + target + ' file missing or not a regular file: ' + rel);
          }
        }
      }
    }
  }

  // Capabilities
  const seenCaps = new Set();
  for (const field of ['requires', 'optional']) {
    const list = manifest[field];
    if (!Array.isArray(list)) {
      errors.push('manifest.' + field + ' must be an array');
      continue;
    }
    for (const cap of list) {
      if (typeof cap !== 'string' || !VALID_CAPABILITIES.has(cap)) errors.push('unknown capability: ' + String(cap));
      else if (seenCaps.has(cap)) errors.push('duplicate capability across requires/optional: ' + cap);
      else seenCaps.add(cap);
    }
  }

  // UI panels & slots
  const ui = manifest.ui || {};
  const panels = Array.isArray(ui.panels) ? ui.panels : [];
  const slots = Array.isArray(ui.slots) ? ui.slots : [];
  if (panels.length && !seenCaps.has('ui.panel')) errors.push('ui.panels requires "ui.panel" capability');
  if (slots.length && !seenCaps.has('ui.slots')) errors.push('ui.slots requires "ui.slots" capability');

  for (const p of panels) {
    if (!p || typeof p !== 'object') { errors.push('invalid ui.panel entry'); continue; }
    if (typeof p.id !== 'string' || !LOCAL_ID_RE.test(p.id)) errors.push('invalid panel id: ' + String(p.id));
    if (typeof p.title !== 'string' || !p.title.trim()) errors.push('panel missing title: ' + String(p.id));
    if (!isSafeRelPath(p.entry) || !p.entry.startsWith('ui/')) {
      errors.push('panel entry must be a relative path under ui/: ' + String(p.entry));
    } else {
      const full = path.join(root, p.entry);
      if (!fs.existsSync(full) || !fs.lstatSync(full).isFile()) errors.push('panel entry file missing: ' + p.entry);
    }
    if (p.placement !== undefined && !VALID_PLACEMENTS.has(p.placement)) errors.push('invalid panel placement: ' + String(p.placement));
    if (p.default_placement !== undefined && !VALID_PLACEMENTS.has(p.default_placement)) errors.push('invalid panel default_placement: ' + String(p.default_placement));
    if (p.placements !== undefined) {
      if (!Array.isArray(p.placements) || !p.placements.length || p.placements.some(pl => !VALID_PLACEMENTS.has(pl))) {
        errors.push('invalid panel placements array on ' + String(p.id));
      }
    }
  }
  for (const s of slots) {
    if (!s || typeof s !== 'object') { errors.push('invalid ui.slot entry'); continue; }
    if (typeof s.id !== 'string' || !LOCAL_ID_RE.test(s.id)) errors.push('invalid slot id: ' + String(s.id));
    if (!VALID_MOUNTS.has(s.mount)) errors.push('invalid slot mount: ' + String(s.mount));
  }

  // Storage
  if (manifest.storage) {
    const st = manifest.storage;
    if (!Array.isArray(st.retention_options) || st.retention_options.some(r => !VALID_RETENTIONS.has(r))) {
      errors.push('invalid storage.retention_options');
    } else if (!st.retention_options.includes(st.default_retention)) {
      errors.push('storage.default_retention must be in retention_options');
    }
  }

  return errors;
}

function filesUnder(rel, root = ROOT) {
  const full = path.join(root, rel);
  const stat = fs.lstatSync(full);
  if (stat.isFile()) return [rel];
  if (!stat.isDirectory()) throw new Error('Cannot package non-regular entry: ' + rel);
  return fs.readdirSync(full, { withFileTypes: true })
    .filter(entry => !entry.name.startsWith('.'))
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .flatMap(entry => filesUnder(path.join(rel, entry.name), root));
}

const CRC = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; table[n] = c >>> 0; }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) c = CRC[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Deterministic ZIP writer (fixed DOS timestamp 2026-01-01 00:00:00). */
function zip(entries) {
  const DOS_TIME = 0, DOS_DATE = (46 << 9) | (1 << 5) | 1;
  const parts = [], central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const packed = zlib.deflateRawSync(entry.data, { level: 9 });
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x0800, 6); head.writeUInt16LE(8, 8);
    head.writeUInt16LE(DOS_TIME, 10); head.writeUInt16LE(DOS_DATE, 12); head.writeUInt32LE(crc32(entry.data), 14);
    head.writeUInt32LE(packed.length, 18); head.writeUInt32LE(entry.data.length, 22); head.writeUInt16LE(name.length, 26); head.writeUInt16LE(0, 28);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(20, 4); dir.writeUInt16LE(20, 6); dir.writeUInt16LE(0x0800, 8); dir.writeUInt16LE(8, 10);
    dir.writeUInt16LE(DOS_TIME, 12); dir.writeUInt16LE(DOS_DATE, 14); dir.writeUInt32LE(crc32(entry.data), 16);
    dir.writeUInt32LE(packed.length, 20); dir.writeUInt32LE(entry.data.length, 24); dir.writeUInt16LE(name.length, 28);
    dir.writeUInt32LE(offset, 42);
    parts.push(head, name, packed);
    central.push(dir, name);
    offset += head.length + name.length + packed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directory, end]);
}

/**
 * Validate and build the Entomatica Add-on v2 package.
 * @param {{ root?: string, outDir?: string, writeDir?: boolean, checkOnly?: boolean, allowUntracked?: boolean }} [options]
 */
function build(options = {}) {
  const root = options.root || ROOT;
  const manifestRaw = fs.readFileSync(path.join(root, 'manifest.json'), 'utf8');
  const manifest = JSON.parse(manifestRaw);
  const errors = validateManifest(manifest, root);
  if (errors.length) throw new Error('Invalid manifest.json:\n  - ' + errors.join('\n  - '));

  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  if (pkg.version !== manifest.version) {
    throw new Error('Version mismatch: package.json (' + pkg.version + ') != manifest.json (' + manifest.version + ')');
  }

  const presentTop = SHIPPED.filter(rel => fs.existsSync(path.join(root, rel)));
  const names = presentTop.flatMap(rel => filesUnder(rel, root)).map(n => n.split(path.sep).join('/'));

  if (!options.allowUntracked && fs.existsSync(path.join(root, '.git'))) {
    const tracked = new Set(execFileSync('git', ['ls-files', '-z', '--', ...presentTop], {
      cwd: root, encoding: 'utf8', windowsHide: true
    }).split('\0'));
    const extra = names.find(name => !tracked.has(name));
    if (extra) throw new Error('Cannot package untracked file (git add first or pass allowUntracked): ' + extra);
  }

  const entries = names.map(name => ({
    name,
    data: packageBytes(name, fs.readFileSync(path.join(root, name)))
  }));

  const archive = zip(entries);
  const sha256 = crypto.createHash('sha256').update(archive).digest('hex');
  if (options.checkOnly) {
    return { out: null, bundleDir: null, entries, manifest, sha256, bytes: archive.length };
  }

  const outBase = options.outDir || path.join(root, 'dist');
  const stem = manifest.id + '-' + manifest.version;
  const out = path.join(outBase, stem + '.zip');
  fs.mkdirSync(outBase, { recursive: true });
  fs.writeFileSync(out, archive);

  let bundleDir = null;
  if (options.writeDir) {
    bundleDir = path.join(outBase, stem);
    fs.rmSync(bundleDir, { recursive: true, force: true });
    for (const entry of entries) {
      const dest = path.join(bundleDir, entry.name);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, entry.data);
    }
  }
  return { out, bundleDir, entries, manifest, sha256, bytes: archive.length };
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  const res = build({
    writeDir: argv.includes('--dir'),
    checkOnly: argv.includes('--check'),
    allowUntracked: argv.includes('--allow-untracked')
  });
  for (const entry of res.entries) console.log(String(entry.data.length).padStart(8) + '  ' + entry.name);
  console.log('\n' + res.entries.length + ' files, ' + res.bytes + ' bytes, SHA-256: ' + res.sha256 + (res.out ? ' -> ' + res.out : ' (check only)'));
}

module.exports = { build, validateManifest, zip, crc32, packageBytes, SHIPPED };
