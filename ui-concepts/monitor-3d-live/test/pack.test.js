// The VSIX that tools/pack.js writes: what it lists is what the archive holds, and no tool ships.
'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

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
  it('carries the page and no part of tools/ or the tests', () => {
    const { out, entries } = require('../tools/pack.js').build();
    const names = zipNames(fs.readFileSync(out));
    assert.deepEqual(names, entries.map(e => e.name), 'the archive holds what pack.js listed');
    for (const name of ['extension/media/page.html', 'extension/media/page.js', 'extension/media/host-feed.js', 'extension/LICENSE.txt']) assert.ok(names.includes(name), name);
    assert.deepEqual(names.filter(n => /(^|\/)(tools|test)\/|preview/i.test(n)), [], 'nothing of tools/ or test/, and nothing named preview');
  });
});
