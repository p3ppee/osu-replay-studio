import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const LZMA = require('lzma');

class Reader {
  constructor(buf) { this.b = buf; this.o = 0; }
  u8() { return this.b[this.o++]; }
  i16() { const v = this.b.readInt16LE(this.o); this.o += 2; return v; }
  u16() { const v = this.b.readUInt16LE(this.o); this.o += 2; return v; }
  i32() { const v = this.b.readInt32LE(this.o); this.o += 4; return v; }
  i64() { const v = this.b.readBigInt64LE(this.o); this.o += 8; return v; }
  uleb() {
    let r = 0, s = 0, byte;
    do { byte = this.u8(); r |= (byte & 0x7f) << s; s += 7; } while (byte & 0x80);
    return r;
  }
  str() {
    const flag = this.u8();
    if (flag === 0) return '';
    const len = this.uleb();
    const s = this.b.toString('utf8', this.o, this.o + len);
    this.o += len;
    return s;
  }
}

function decompress(bytes) {
  return new Promise((resolve, reject) => {
    LZMA.decompress(Array.from(bytes), (result, err) => {
      if (err) return reject(err);
      resolve(typeof result === 'string' ? result : Buffer.from(result).toString('utf8'));
    });
  });
}

export async function parseOsr(buf) {
  const r = new Reader(buf);
  const mode = r.u8();
  const version = r.i32();
  const beatmapMd5 = r.str();
  const player = r.str();
  const replayMd5 = r.str();
  const n300 = r.u16(), n100 = r.u16(), n50 = r.u16(), geki = r.u16(), katu = r.u16(), nMiss = r.u16();
  const score = r.i32();
  const maxCombo = r.u16();
  const perfect = r.u8();
  const mods = r.i32();
  r.str(); // life graph
  const ticks = r.i64();
  const len = r.i32();
  const data = buf.subarray(r.o, r.o + len);
  r.o += len;
  let scoreId = 0;
  if (r.o + 8 <= buf.length) scoreId = Number(r.i64());
  // windows ticks -> unix ms
  const playedAt = Number((ticks - 621355968000000000n) / 10000n);
  const text = await decompress(data);
  return {
    mode, version, beatmapMd5, player, replayMd5,
    n300, n100, n50, geki, katu, nMiss, score, maxCombo, perfect: !!perfect, mods,
    playedAt, scoreId, replayText: text,
  };
}
