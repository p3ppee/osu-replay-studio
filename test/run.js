// Offline sanity test: synthetic map + synthetic replay through parser, judge, pp and .osr parsing.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { parseBeatmap, applyMods, MODS, sliderBallAt } from '../shared/beatmap.js';
import { parseReplayFrames, judgeReplay, unstableRate } from '../shared/judge.js';
import { computePP } from '../lib/pp.js';
import { parseOsr } from '../lib/osr.js';
const require = createRequire(import.meta.url);
const LZMA = require('lzma');

// ---- synthetic beatmap: 40 circles + sliders + a spinner
const lines = [
  'osu file format v14', '', '[General]', 'AudioFilename: audio.mp3', '',
  '[Metadata]', 'Title:Test Song', 'Artist:Test Artist', 'Creator:me', 'Version:Insane', 'BeatmapID:1', 'BeatmapSetID:2', '',
  '[Difficulty]', 'HPDrainRate:5', 'CircleSize:4', 'OverallDifficulty:8', 'ApproachRate:9', 'SliderMultiplier:1.6', 'SliderTickRate:1', '',
  '[TimingPoints]', '1000,375,4,1,0,100,1,0', '', '[HitObjects]',
];
const objs = [];
let t = 1000;
for (let i = 0; i < 40; i++) {
  const x = 100 + (i % 8) * 40, y = 100 + Math.floor(i / 8) * 40;
  if (i % 7 === 6) {
    lines.push(`${x},${y},${t},6,0,P|${x + 60}:${y - 40}|${x + 120}:${y},1,150`);
  } else lines.push(`${x},${y},${t},${i % 5 === 0 ? 5 : 1},0`);
  t += 375;
}
lines.push(`256,192,${t + 500},12,0,${t + 1500}`);
const osu = lines.join('\n');

const bm0 = parseBeatmap(osu);
assert.equal(bm0.objects.length, 41);
assert.ok(bm0.objects.some((o) => o.kind === 'slider' && o.slider.dur > 0));
const sl = bm0.objects.find((o) => o.kind === 'slider');
console.log('slider dur ms', sl.slider.dur.toFixed(1), 'ticks', sl.slider.ticks.length);

// ---- synthetic perfect-ish replay: follow every object, press 6ms late, miss object #10
const frames = [];
const allEvents = [];
for (const o of bm0.objects) {
  if (o.i === 10) continue;
  allEvents.push({ o, t: o.t + 6, x: o.x, y: o.y, press: true, hold: o.kind === 'slider' ? o.slider.dur : 40 });
}
let text = '0|256|-500|0,-1|256|-500|0,';
const fr = [];
let cur = 0;
const timeline = [];
for (let ms = 0; ms < 20000; ms += 8) {
  let x = 256, y = 192, k = 0;
  for (const e of allEvents) {
    if (ms >= e.t - 40 && ms < e.t + e.hold + 40) {
      x = e.x; y = e.y;
      if (e.o.kind === 'slider') [x, y] = sliderBallAt(e.o, Math.max(ms, e.o.t));
    }
    if (ms >= e.t && ms < e.t + e.hold) k = 5;
  }
  fr.push([ms, x, y, k]);
}
let prevT = 0;
for (const [ms, x, y, k] of fr) { text += `${ms - prevT}|${x}|${y}|${k},`; prevT = ms; }
text += '-12345|0|0|32767';

const frames2 = parseReplayFrames(text);
assert.ok(frames2.length > 500);
assert.ok(frames2[0].y > -400, 'setup frames removed');

for (const mods of [0, MODS.HR, MODS.DT]) {
  const bm = applyMods(bm0, mods);
  const sim = judgeReplay(bm, frames2);
  console.log("mods", mods, sim.final, "events", sim.events.length);
  assert.equal(sim.results.length, 41);
  if (mods === 0) {
    assert.equal(sim.final.nMiss, 1, 'exactly the skipped object is a miss');
    assert.ok(sim.final.n300 >= 38, 'most hits are 300s');
    const pp = computePP(osu, mods, sim.results, sim.events);
    console.log('stars', pp.stars.toFixed(2), 'final pp', pp.pp.at(-1).toFixed(2), 'SS pp', pp.ssPP.toFixed(2));
    assert.ok(pp.pp.at(-1) > 0 && pp.pp.at(-1) < pp.ssPP);
    const ur = unstableRate(sim.hitErrors.map((h) => h.err));
    console.log('UR', ur.toFixed(2));
    assert.ok(ur < 40);
  }
}

// ---- .osr container round trip
const compressed = await new Promise((res, rej) => LZMA.compress(text, 5, (r, e) => (e ? rej(e) : res(Buffer.from(r.map((b) => (b < 0 ? b + 256 : b)))))));
const str = (s) => { const b = Buffer.from(s); return Buffer.concat([Buffer.from([0x0b, b.length]), b]); };
const head = Buffer.alloc(1 + 4); head.writeUInt8(0, 0); head.writeInt32LE(20240101, 1);
const counts = Buffer.alloc(12 + 4 + 2 + 1 + 4);
counts.writeUInt16LE(39, 0); counts.writeUInt16LE(1, 2); counts.writeUInt16LE(0, 4); counts.writeUInt16LE(0, 6); counts.writeUInt16LE(0, 8); counts.writeUInt16LE(1, 10);
counts.writeInt32LE(123456, 12); counts.writeUInt16LE(40, 16); counts.writeUInt8(0, 18); counts.writeInt32LE(MODS.HD, 19);
const ts = Buffer.alloc(8); ts.writeBigInt64LE(638000000000000000n);
const len = Buffer.alloc(4); len.writeInt32LE(compressed.length);
const sid = Buffer.alloc(8); sid.writeBigInt64LE(42n);
const osr = Buffer.concat([head, str('abcdef0123456789abcdef0123456789'), str('TestPlayer'), str('replayhash'), counts, str(''), ts, len, compressed, sid]);
const parsed = await parseOsr(osr);
assert.equal(parsed.player, 'TestPlayer');
assert.equal(parsed.mods, MODS.HD);
assert.equal(parsed.nMiss, 1);
assert.equal(parsed.scoreId, 42);
assert.equal(parseReplayFrames(parsed.replayText).length, frames2.length);
console.log('osr round trip ok');
console.log('ALL OK');
