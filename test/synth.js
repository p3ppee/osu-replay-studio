// Synthetic map / replay / .osz / .osr generator used by the end-to-end test.
import crypto from 'node:crypto';
import AdmZip from 'adm-zip';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { parseBeatmap, sliderBallAt, MODS } from '../shared/beatmap.js';
const require = createRequire(import.meta.url);
const LZMA = require('lzma');

export async function makeSynthetic({ mods = 0, objects = 120, failAt = null } = {}) {
  const lines = [
    'osu file format v14', '', '[General]', 'AudioFilename: audio.wav', '',
    '[Metadata]', 'Title:Synthetic Dreams', 'Artist:Test Artist', 'Creator:ClaudeMapper', 'Version:Final Boss', 'BeatmapID:1', 'BeatmapSetID:2', '',
    '[Difficulty]', 'HPDrainRate:5', 'CircleSize:4', 'OverallDifficulty:8.5', 'ApproachRate:9.3', 'SliderMultiplier:1.8', 'SliderTickRate:1', '',
    '[Events]', '0,0,"bg.jpg",0,0', '',
    '[TimingPoints]', '1000,333,4,1,0,100,1,0', '', '[HitObjects]',
  ];
  let t = 1000, nc = 0;
  for (let i = 0; i < objects; i++) {
    const a = i * 0.55, x = Math.round(256 + 190 * Math.cos(a) * Math.cos(i * 0.07)), y = Math.round(192 + 140 * Math.sin(a * 1.3));
    const flag = i % 9 === 0 ? 5 : 1;
    const hs = [0, 2, 4, 8, 0, 2 | 8][i % 6];
    if (i % 6 === 5) {
      const x2 = Math.min(500, Math.max(10, x + 80)), y2 = Math.max(20, y - 50), x3 = Math.min(500, x2 + 80);
      lines.push(`${x},${y},${t},${flag === 5 ? 6 : 2},0,P|${x2}:${y2}|${x3}:${y},${i % 12 === 5 ? 2 : 1},${i % 12 === 5 ? 140 : 190},${hs}|${i % 12 === 5 ? '2|0' : '8'},0:0|0:0|0:0,0:0:0:0:`);
      t += 333 * 2;
    } else lines.push(`${x},${y},${t},${flag},${hs}`);
    t += 333;
    nc++;
  }
  lines.push(`256,192,${t + 300},12,0,${t + 2300}`);
  const osu = lines.join('\n');
  const bm = parseBeatmap(osu);

  // replay: press ~5-15ms late with jitter, follow sliders, skip two objects
  const rnd = (() => { let s = 7; return () => (s = (s * 16807) % 2147483647) / 2147483647; })();
  const evs = [];
  for (const o of bm.objects) {
    if (o.i === 30 || o.i === 31) continue;
    if (o.kind === 'spinner') { evs.push({ o, t: o.t, hold: o.endT - o.t }); continue; }
    evs.push({ o, t: o.t + Math.round((rnd() - 0.45) * 30), hold: o.kind === 'slider' ? o.slider.dur + 20 : 45 });
  }
  const frames = [];
  for (let ms = 0; ms < (failAt ?? t + 4000); ms += 8) {
    let x = 256, y = 192, k = 0;
    for (const e of evs) {
      if (ms >= e.t - 60 && ms < e.t + e.hold + 40) {
        if (e.o.kind === 'slider') [x, y] = sliderBallAt(e.o, Math.max(ms, e.o.t));
        else if (e.o.kind === 'spinner') { x = 256 + 80 * Math.cos(ms / 40); y = 192 + 80 * Math.sin(ms / 40); }
        else [x, y] = [e.o.x, e.o.y];
      }
      if (ms >= e.t && ms < e.t + e.hold) k = 5;
    }
    frames.push([ms, x, y, k]);
  }
  let text = '0|256|-500|0,-1|256|-500|0,', prev = 0;
  for (const [ms, x, y, k] of frames) { text += `${ms - prev}|${x.toFixed(1)}|${y.toFixed(1)}|${k},`; prev = ms; }
  text += '-12345|0|0|32767';

  const md5 = crypto.createHash('md5').update(Buffer.from(osu)).digest('hex');
  const compressed = await new Promise((res, rej) => LZMA.compress(text, 5, (r, e) => (e ? rej(e) : res(Buffer.from(r.map((b) => (b < 0 ? b + 256 : b)))))));
  const str = (s) => { const b = Buffer.from(s); return Buffer.concat([Buffer.from([0x0b, b.length]), b]); };
  const head = Buffer.alloc(5); head.writeUInt8(0, 0); head.writeInt32LE(20240101, 1);
  const c = Buffer.alloc(23);
  c.writeUInt16LE(objects - 4, 0); c.writeUInt16LE(1, 2); c.writeUInt16LE(0, 4); c.writeUInt16LE(0, 6); c.writeUInt16LE(0, 8); c.writeUInt16LE(2, 10);
  c.writeInt32LE(987654, 12); c.writeUInt16LE(Math.floor(objects * 0.7), 16); c.writeUInt8(0, 18); c.writeInt32LE(mods, 19);
  const ts = Buffer.alloc(8); ts.writeBigInt64LE(639000000000000000n);
  const len = Buffer.alloc(4); len.writeInt32LE(compressed.length);
  const sid = Buffer.alloc(8);
  const osr = Buffer.concat([head, str(md5), str('mrekk'), str('h'), c, str(''), ts, len, compressed, sid]);

  const zip = new AdmZip();
  zip.addFile('map.osu', Buffer.from(osu));
  zip.addFile('audio.wav', makeWav(30));
  zip.addFile('bg.jpg', fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'bg.jpg')));
  return { osu, osr, osz: zip.toBuffer(), md5 };
}

/** A real, decodable WAV: a quiet chord with a beat, so the audio path can be verified. */
export function makeWav(seconds, sr = 44100) {
  const n = seconds * sr, buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVEfmt ', 8); buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * 2, 28);
  buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const t = i / sr, beat = Math.exp(-((t * 3) % 1) * 6);
    const v = (Math.sin(2 * Math.PI * 220 * t) + Math.sin(2 * Math.PI * 277 * t) + Math.sin(2 * Math.PI * 330 * t)) * 0.12 + Math.sin(2 * Math.PI * 70 * t) * beat * 0.4;
    buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), 44 + i * 2);
  }
  return buf;
}
