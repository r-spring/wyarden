// The VSIX that tools/pack.js writes: what it lists is what the archive holds, and no tool ships.
'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

/** The names in a zip's central directory (the VSIX that tools/pack.js wrote). */
function zipNames(buffer) {
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(end >= 0, 'the VSIX has a central directory');
  const count = buffer.readUInt16LE(end + 10);
  let at = buffer.readUInt32LE(end + 16);
  const names = [];
  for (let i = 0; i < count; i++) {
    assert.equal(buffer.readUInt32LE(at), 0x02014b50, 'a central directory entry');
    const n = buffer.readUInt16LE(at + 28), extra = buffer.readUInt16LE(at + 30), comment = buffer.readUInt16LE(at + 32);
    names.push(buffer.subarray(at + 46, at + 46 + n).toString('utf8'));
    at += 46 + n + extra + comment;
  }
  return names;
}

describe('the VSIX', () => {
  it('refuses a local untracked file in a shipping directory', t => {
    const pathToFile = path.join(__dirname, '..', 'media', 'local-only-' + process.pid + '.txt');
    t.after(() => fs.unlinkSync(pathToFile));
    fs.writeFileSync(pathToFile, 'synthetic local-only content', { flag: 'wx' });
    assert.throws(() => require('../tools/pack.js').build(), /untracked file/);
  });

  it('produces the same archive for LF and CRLF source without rewriting binary assets', () => {
    const { packageBytes, zip } = require('../tools/pack.js');
    const image = Buffer.from([137, 80, 78, 71, 13, 10, 255]);
    const binary = { name: 'extension/media/example.png', data: packageBytes('example.png', image) };
    const build = eol => zip([
      { name: 'extension/LICENSE.txt', data: packageBytes('LICENSE.txt', Buffer.from('License' + eol)) },
      { name: 'extension/extension.js', data: packageBytes('extension.js', Buffer.from("'use strict';" + eol)) },
      binary
    ]);
    assert.deepEqual(build('\n'), build('\r\n'));
    assert.strictEqual(binary.data, image);
  });

  it('carries the page and no part of tools/ or the tests', () => {
    const { out, entries } = require('../tools/pack.js').build();
    const names = zipNames(fs.readFileSync(out));
    assert.deepEqual(names, entries.map(e => e.name), 'the archive holds what pack.js listed');
    for (const name of ['extension/manifest.json', 'extension/ui/page.html', 'extension/media/page.html', 'extension/media/page.js', 'extension/media/host-feed.js', 'extension/LICENSE.txt']) assert.ok(names.includes(name), name);
    assert.deepEqual(names.filter(n => /(^|\/)(tools|test)\/|preview/i.test(n)), [], 'nothing of tools/ or test/, and nothing named preview');
  });
  it('names in its manifest only files it holds, with the links and banner a gallery shows', () => {
    const { entries, pkg } = require('../tools/pack.js').build();
    const manifest = entries.find(e => e.name === 'extension.vsixmanifest').data.toString('utf8');
    const paths = [...manifest.matchAll(/(?:Path="|<License>|<Icon>)(extension\/[^"<]+)/g)].map(m => m[1]);
    assert.ok(paths.includes('extension/CHANGELOG.md') && paths.includes('extension/README.md'), 'the listing\'s readme and changelog');
    for (const p of paths) assert.ok(entries.some(e => e.name === p), p + ' is in the archive');
    for (const [id, value] of [['Links.Support', pkg.bugs.url], ['Links.Learn', pkg.homepage], ['Branding.Color', pkg.galleryBanner.color]]) {
      assert.ok(manifest.includes('Id="Microsoft.VisualStudio.Services.' + id + '" Value="' + value + '"'), id);
    }
    assert.ok(manifest.includes('Id="Microsoft.VisualStudio.Code.SponsorLink" Value="' + pkg.sponsor.url + '"'), 'SponsorLink');
  });
});
