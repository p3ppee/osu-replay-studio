// Builds a small but complete test skin (PNG + WAV + skin.ini) with no dependencies.
// Shapes are deliberately unlike the built-in look so a screenshot shows whether the skin was applied.
import zlib from 'node:zlib';
import AdmZip from 'adm-zip';

const crcTable = (() => { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

export function png(w, h, fn) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    for (let x = 0; x < w; x++) { const [r, g, b, a] = fn(x, y, w, h); raw.set([r, g, b, a], y * (w * 4 + 1) + 1 + x * 4); }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const FONT = { // 3x5 bitmap digits
  0: '111101101101111', 1: '010110010010111', 2: '111001111100111', 3: '111001111001111', 4: '101101111001001',
  5: '111100111001111', 6: '111100111101111', 7: '111001001001001', 8: '111101111101111', 9: '111101111001111',
};
const NONE = [0, 0, 0, 0];
const rad = (x, y, w, h) => Math.hypot(x - w / 2 + 0.5, y - h / 2 + 0.5);

export function skinFiles() {
  const f = [];
  const add = (name, data) => f.push({ name, data });
  // hitcircle: light hexagon-ish rounded square (tinted by the combo colour)
  add('hitcircle@2x.png', png(256, 256, (x, y, w, h) => {
    const d = Math.max(Math.abs(x - w / 2), Math.abs(y - h / 2)) * 0.9 + rad(x, y, w, h) * 0.45;
    if (d > 118) return NONE;
    const v = d > 108 ? 120 : 250 - d * 0.5;
    return [v, v, v, 255];
  }));
  add('hitcircleoverlay@2x.png', png(256, 256, (x, y, w, h) => {
    const d = rad(x, y, w, h);
    const ang = Math.atan2(y - h / 2, x - w / 2);
    if (d > 100 && d < 118) return [255, 205, 60, 255]; // gold ring
    if (d > 118 && d < 126 && Math.floor((ang + Math.PI) / (Math.PI / 12)) % 2 === 0) return [255, 255, 255, 255]; // studs
    return NONE;
  }));
  add('approachcircle@2x.png', png(256, 256, (x, y, w, h) => { const d = rad(x, y, w, h); return d > 118 && d < 126 ? [255, 255, 255, 255] : NONE; }));
  for (let n = 0; n <= 9; n++) {
    add(`default-${n}@2x.png`, png(40, 56, (x, y) => {
      const gx = Math.floor((x - 4) / 10), gy = Math.floor((y - 3) / 10);
      if (x < 4 || y < 3 || gx < 0 || gx > 2 || gy < 0 || gy > 4) return NONE;
      return FONT[n][gy * 3 + gx] === '1' ? [255, 40, 100, 255] : NONE; // pink-red digits
    }));
  }
  add('cursor@2x.png', png(128, 128, (x, y, w, h) => { const d = Math.abs(x - 64) + Math.abs(y - 64); return d < 38 ? [60, 230, 255, d > 28 ? 255 : 220] : NONE; })); // cyan diamond
  add('cursortrail@2x.png', png(64, 64, (x, y, w, h) => { const d = rad(x, y, w, h); return d < 20 ? [60, 230, 255, Math.round(160 * (1 - d / 20))] : NONE; }));
  add('sliderb0@2x.png', png(256, 256, (x, y, w, h) => (rad(x, y, w, h) < 95 ? [255, 235, 40, 255] : NONE)));
  add('sliderfollowcircle@2x.png', png(256, 256, (x, y, w, h) => { const d = rad(x, y, w, h); return d > 118 && d < 126 ? [255, 235, 40, 200] : NONE; }));
  add('reversearrow@2x.png', png(256, 256, (x, y, w, h) => (x > 90 && x < 190 && Math.abs(y - 128) < (190 - x) * 0.9 ? [255, 255, 255, 255] : NONE)));
  add('sliderscorepoint@2x.png', png(32, 32, (x, y, w, h) => (rad(x, y, w, h) < 10 ? [255, 255, 255, 255] : NONE)));
  add('hit0@2x.png', png(128, 128, (x, y) => (Math.abs(x - y) < 12 || Math.abs(x + y - 127) < 12 ? [255, 50, 50, 255] : NONE)));
  add('hit50@2x.png', png(128, 128, (x, y, w, h) => (rad(x, y, w, h) < 40 ? [80, 140, 255, 255] : NONE)));
  add('hit100@2x.png', png(128, 128, (x, y, w, h) => (rad(x, y, w, h) < 40 ? [90, 230, 110, 255] : NONE)));
  add('hit300@2x.png', png(128, 128, (x, y, w, h) => (rad(x, y, w, h) < 40 ? [255, 215, 90, 255] : NONE)));
  // a recognisable hit sound: short 1.2 kHz blip
  const sr = 44100, n = Math.floor(sr * 0.06), wav = Buffer.alloc(44 + n * 2);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + n * 2, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sr, 24); wav.writeUInt32LE(sr * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) wav.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 1200 * i) / sr) * Math.exp(-i / 800) * 28000), 44 + i * 2);
  add('normal-hitnormal.wav', wav);
  add('skin.ini', Buffer.from('[General]\r\nName: Test Skin\r\nAuthor: tester\r\n\r\n[Colours]\r\nCombo1: 255,90,90\r\nCombo2: 90,200,255\r\nCombo3: 130,255,130\r\nSliderBorder: 255,255,255\r\n\r\n[Fonts]\r\nHitCirclePrefix: default\r\nHitCircleOverlap: 0\r\n'));
  return f;
}

export function makeOsk() {
  const z = new AdmZip();
  for (const f of skinFiles()) z.addFile(f.name, f.data);
  return z.toBuffer();
}
