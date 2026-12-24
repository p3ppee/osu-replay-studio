// Small .zip/.osk reader (browser + Node): reads the central directory and inflates with DecompressionStream.
// No zip64 and no encryption; skins need neither.

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (u16(b, o) | (u16(b, o + 2) << 16)) >>> 0;

/** List the file entries of a zip held in a Uint8Array. Nothing is decompressed here. */
export function zipEntries(b) {
  if (!(b?.length >= 22 && b[0] === 0x50 && b[1] === 0x4b)) throw new Error('This is not an .osk/.zip file');
  let end = b.length - 22;
  const min = Math.max(0, end - 0xffff); // the end record may be followed by a comment
  while (end >= min && u32(b, end) !== 0x06054b50) end--;
  if (end < min) throw new Error('This .osk/.zip file is damaged or incomplete');
  const count = u16(b, end + 10);
  let o = u32(b, end + 16);
  if (count === 0xffff || o === 0xffffffff) throw new Error('This archive is too large (zip64 is not supported)');
  const dec = new TextDecoder();
  const out = [];
  for (let i = 0; i < count; i++) {
    if (o + 46 > b.length || u32(b, o) !== 0x02014b50) throw new Error('This .osk/.zip file is damaged or incomplete');
    const flags = u16(b, o + 8), method = u16(b, o + 10), packed = u32(b, o + 20), size = u32(b, o + 24);
    const nameLen = u16(b, o + 28), extraLen = u16(b, o + 30), commentLen = u16(b, o + 32), local = u32(b, o + 42);
    const name = dec.decode(b.subarray(o + 46, o + 46 + nameLen));
    if (!name.endsWith('/')) out.push({ name, size, packed, method, encrypted: !!(flags & 1), local });
    o += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** Decompress one entry. Stops as soon as the output exceeds the size the archive declares. */
export async function zipRead(b, e) {
  if (e.encrypted) throw new Error('Password-protected archives are not supported');
  if (e.local + 30 > b.length || u32(b, e.local) !== 0x04034b50) throw new Error('This .osk/.zip file is damaged or incomplete');
  const start = e.local + 30 + u16(b, e.local + 26) + u16(b, e.local + 28);
  const raw = b.subarray(start, start + e.packed);
  if (raw.length !== e.packed) throw new Error('This .osk/.zip file is damaged or incomplete');
  if (e.method === 0) return raw.slice();
  if (e.method !== 8) throw new Error(`Unsupported compression in ${e.name}`);
  const reader = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const out = new Uint8Array(e.size);
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (n + value.length > e.size) { await reader.cancel(); throw new Error(`${e.name} is larger than the archive says`); }
    out.set(value, n);
    n += value.length;
  }
  if (n !== e.size) throw new Error('This .osk/.zip file is damaged or incomplete');
  return out;
}
