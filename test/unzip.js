// The in-browser skin import pieces: zip reader and file selection (runs in Node).
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { zipEntries, zipRead } from '../shared/unzip.js';
import { pickSkinFiles, flat } from '../shared/skinfiles.js';

// minimal zip writer (CRCs left at 0: the reader does not check them)
function zip(files) {
  const locals = [], central = [];
  let off = 0;
  for (const { name, data, method = 8, size = data.length } of files) {
    const n = Buffer.from(name), body = method === 8 ? zlib.deflateRawSync(data) : data;
    const l = Buffer.alloc(30); l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(method, 8); l.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(method, 10);
    c.writeUInt32LE(body.length, 20); c.writeUInt32LE(size, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(off, 42);
    locals.push(l, n, body); central.push(c, n);
    off += 30 + n.length + body.length;
  }
  const cd = Buffer.concat(central), e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 8); e.writeUInt16LE(files.length, 10);
  e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
  return new Uint8Array(Buffer.concat([...locals, cd, e]));
}

const text = Buffer.from('[General]\nName: Zip\n'.repeat(50));
const z = zip([{ name: 'My Skin/', data: Buffer.alloc(0), method: 0 }, { name: 'My Skin/skin.ini', data: text }, { name: 'stored.png', data: Buffer.from('abc'), method: 0 }]);
const entries = zipEntries(z);
assert.deepEqual(entries.map((e) => e.name), ['My Skin/skin.ini', 'stored.png']);
assert.deepEqual(Buffer.from(await zipRead(z, entries[0])), text);
assert.equal(Buffer.from(await zipRead(z, entries[1])).toString(), 'abc');

assert.throws(() => zipEntries(new Uint8Array(40)), /not an .osk/);
assert.throws(() => zipEntries(z.subarray(0, z.length - 30)), /damaged/);
const liar = zip([{ name: 'bomb.png', data: Buffer.alloc(100000), size: 10 }]);
await assert.rejects(zipRead(liar, zipEntries(liar)[0]), /larger than/);

const f = (path, size = 1) => ({ path, size });
const picked = pickSkinFiles([f('a/deep/cursor.png', 2), f('a\\Cursor.png', 3), f('../../evil.png'), f('run.exe'), f('empty.png', 0), f('huge.png', 31e6)]);
assert.deepEqual(picked.map((p) => [p.name, p.size]), [['Cursor.png', 3], ['evil.png', 1]], 'least nested copy wins, junk dropped');
assert.equal(flat('x/y/<bad>.png'), '_bad_.png');
assert.throws(() => pickSkinFiles([f('run.exe')]), /No skin files/);
assert.throws(() => pickSkinFiles(Array.from({ length: 8 }, (_, i) => f(`${i}.png`, 29e6))), /too large/);
console.log('UNZIP OK');
