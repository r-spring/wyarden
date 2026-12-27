// @ts-check
/* Wyarden 3D monitor: builds the deterministic VSIX archive using Node's zlib. */
'use strict';
const fs = require('node:fs'), path = require('node:path'), zlib = require('node:zlib');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..'), REPO = path.resolve(ROOT, '..', '..');
const SHIPPED = ['package.json', 'manifest.json', 'extension.js', 'README.md', 'lib', 'media', 'ui'];
const TEXT_EXTENSIONS = new Set(['.css', '.html', '.js', '.json', '.md', '.svg', '.txt']);
const TYPES = { '.json': 'application/json', '.js': 'application/javascript', '.html': 'text/html', '.css': 'text/css', '.md': 'text/markdown', '.txt': 'text/plain', '.png': 'image/png', '.svg': 'image/svg+xml', '.vsixmanifest': 'text/xml' };
const packageBytes = (name, bytes) => (TEXT_EXTENSIONS.has(path.extname(name).toLowerCase()) ? Buffer.from(bytes.toString('utf8').replace(/\r\n/g, '\n')) : bytes);
const xml = t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function filesUnder(rel) {
  const full = path.join(ROOT, rel), stat = fs.lstatSync(full);
  if (stat.isFile()) return [rel];
  if (!stat.isDirectory()) throw new Error('Cannot package a non-regular entry: ' + rel);
  return fs.readdirSync(full, { withFileTypes: true }).filter(e => !e.name.startsWith('.')).sort((a, b) => (a.name < b.name ? -1 : 1)).flatMap(e => filesUnder(path.join(rel, e.name)));
}

function manifest(pkg) {
  const prop = (id, v) => `      <Property Id="${id}" Value="${xml(v)}"/>\n`;
  return '<?xml version="1.0" encoding="utf-8"?>\n' +
    '<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">\n' +
    `  <Metadata>\n    <Identity Language="en-US" Id="${xml(pkg.name)}" Version="${xml(pkg.version)}" Publisher="${xml(pkg.publisher)}"/>\n` +
    `    <DisplayName>${xml(pkg.displayName)}</DisplayName>\n    <Description xml:space="preserve">${xml(pkg.description)}</Description>\n` +
    `    <Tags>${xml((pkg.keywords || []).join(','))}</Tags>\n    <Categories>${xml((pkg.categories || ['Other']).join(','))}</Categories>\n` +
    '    <GalleryFlags>Public</GalleryFlags>\n    <Properties>\n' +
    prop('Microsoft.VisualStudio.Code.Engine', pkg.engines.vscode) + prop('Microsoft.VisualStudio.Code.ExtensionDependencies', '') +
    prop('Microsoft.VisualStudio.Code.ExtensionPack', '') + prop('Microsoft.VisualStudio.Code.ExtensionKind', 'workspace') +
    prop('Microsoft.VisualStudio.Code.LocalizedLanguages', '') +
    ['Source', 'Getstarted', 'GitHub'].map(l => prop('Microsoft.VisualStudio.Services.Links.' + l, pkg.repository.url)).join('') +
    (pkg.bugs?.url ? prop('Microsoft.VisualStudio.Services.Links.Support', pkg.bugs.url) : '') +
    (pkg.homepage ? prop('Microsoft.VisualStudio.Services.Links.Learn', pkg.homepage) : '') +
    (pkg.sponsor?.url ? prop('Microsoft.VisualStudio.Code.SponsorLink', pkg.sponsor.url) : '') +
    (pkg.galleryBanner ? prop('Microsoft.VisualStudio.Services.Branding.Color', pkg.galleryBanner.color) + prop('Microsoft.VisualStudio.Services.Branding.Theme', pkg.galleryBanner.theme) : '') +
    prop('Microsoft.VisualStudio.Services.GitHubFlavoredMarkdown', 'true') + prop('Microsoft.VisualStudio.Services.Content.Pricing', 'Free') +
    `    </Properties>\n    <License>extension/LICENSE.txt</License>\n    <Icon>extension/${xml(pkg.icon)}</Icon>\n  </Metadata>\n` +
    '  <Installation>\n    <InstallationTarget Id="Microsoft.VisualStudio.Code"/>\n  </Installation>\n  <Dependencies/>\n  <Assets>\n' +
    '    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/>\n' +
    '    <Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true"/>\n' +
    '    <Asset Type="Microsoft.VisualStudio.Services.Content.Changelog" Path="extension/CHANGELOG.md" Addressable="true"/>\n' +
    `    <Asset Type="Microsoft.VisualStudio.Services.Icons.Default" Path="extension/${xml(pkg.icon)}" Addressable="true"/>\n` +
    '    <Asset Type="Microsoft.VisualStudio.Services.Content.License" Path="extension/LICENSE.txt" Addressable="true"/>\n  </Assets>\n</PackageManifest>\n';
}

function contentTypes(names) {
  const used = new Set(['.vsixmanifest']);
  for (const name of names) {
    const ext = path.extname(name).toLowerCase();
    if (!TYPES[ext]) throw new Error('no content type for ' + name + ': add its extension to TYPES, or do not ship it');
    used.add(ext);
  }
  return '<?xml version="1.0" encoding="utf-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    [...used].sort().map(ext => `<Default Extension="${ext}" ContentType="${TYPES[ext]}"/>`).join('') + '</Types>\n';
}

const CRC = Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function crc32(buf) { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

function zip(entries) {
  const DOS_DATE = (46 << 9) | (1 << 5) | 1, parts = [], central = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8'), packed = zlib.deflateRawSync(e.data, { level: 9 }), crc = crc32(e.data);
    const head = Buffer.alloc(30), dir = Buffer.alloc(46);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x0800, 6); head.writeUInt16LE(8, 8);
    head.writeUInt16LE(DOS_DATE, 12); head.writeUInt32LE(crc, 14); head.writeUInt32LE(packed.length, 18); head.writeUInt32LE(e.data.length, 22); head.writeUInt16LE(name.length, 26);
    dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(20, 4); dir.writeUInt16LE(20, 6); dir.writeUInt16LE(0x0800, 8); dir.writeUInt16LE(8, 10);
    dir.writeUInt16LE(DOS_DATE, 14); dir.writeUInt32LE(crc, 16); dir.writeUInt32LE(packed.length, 20); dir.writeUInt32LE(e.data.length, 24); dir.writeUInt16LE(name.length, 28); dir.writeUInt32LE(offset, 42);
    parts.push(head, name, packed); central.push(dir, name); offset += head.length + name.length + packed.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directory, end]);
}

function build() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const names = SHIPPED.flatMap(filesUnder).map(n => n.split(path.sep).join('/'));
  if (fs.existsSync(path.join(REPO, '.git'))) {
    const tracked = new Set(execFileSync('git', ['ls-files', '-z', '--', ...SHIPPED], { cwd: ROOT, encoding: 'utf8', windowsHide: true }).split('\0'));
    const extra = names.find(n => !tracked.has(n));
    if (extra) throw new Error('Cannot package an untracked file: ' + extra);
  }
  const license = path.join(REPO, 'LICENSE'), changelog = path.join(REPO, 'CHANGELOG.md');
  for (const file of [license, changelog]) {
    let st = null; try { st = fs.lstatSync(file); } catch {}
    if (!st) throw new Error("the repository's " + path.basename(file) + ' was not found at ' + file);
    if (!st.isFile()) throw new Error('Cannot package a non-regular entry: ' + path.basename(file));
  }
  const entries = [
    { name: 'extension.vsixmanifest', data: Buffer.from(manifest(pkg), 'utf8') },
    { name: '[Content_Types].xml', data: Buffer.from(contentTypes([...names, 'LICENSE.txt']), 'utf8') },
    { name: 'extension/LICENSE.txt', data: packageBytes('LICENSE.txt', fs.readFileSync(license)) },
    { name: 'extension/CHANGELOG.md', data: packageBytes('CHANGELOG.md', fs.readFileSync(changelog)) },
    ...names.map(n => ({ name: 'extension/' + n, data: packageBytes(n, fs.readFileSync(path.join(ROOT, n))) }))
  ];
  const out = path.join(ROOT, 'dist', pkg.name + '-' + pkg.version + '.vsix');
  fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, zip(entries));
  return { out, entries, pkg };
}

if (require.main === module) {
  const { out, entries } = build();
  for (const e of entries) console.log(String(e.data.length).padStart(8) + '  ' + e.name);
  console.log('\n' + entries.length + ' files, ' + fs.statSync(out).size + ' bytes: ' + out);
}
module.exports = { build, zip, crc32, manifest, contentTypes, packageBytes, SHIPPED };
