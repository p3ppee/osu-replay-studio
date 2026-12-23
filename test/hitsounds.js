// Hitsound schedule + synthesized samples, using the same synthetic play as the other tests.
import assert from 'node:assert/strict';
import { parseBeatmap, applyMods } from '../shared/beatmap.js';
import { parseReplayFrames, judgeReplay } from '../shared/judge.js';
import { buildSchedule, synthSample, sampleNames, introCues, synthIntro } from '../shared/hitsounds.js';
import { parseOsr } from '../lib/osr.js';
import { makeSynthetic } from './synth.js';

const { osu, osr } = await makeSynthetic({});
const rep = await parseOsr(osr);
const bm = applyMods(parseBeatmap(osu), 0);
const sim = judgeReplay(bm, parseReplayFrames(rep.replayText));
const sched = buildSchedule(bm, sim.events);

const byKind = {};
for (const s of sched) byKind[s.kind] = (byKind[s.kind] || 0) + 1;
console.log('schedule', sched.length, byKind);
assert.ok(byKind.hitnormal > 100, 'normal sounds for the hit objects');
assert.ok(byKind.hitwhistle > 5 && byKind.hitfinish > 5 && byKind.hitclap > 5, 'additions follow the hitSound flags');
assert.ok(byKind.slidertick > 0, 'slider ticks make a sound');
assert.ok(byKind.sliderslide > 0, 'slider slide loop starts');
assert.ok(sched.every((s, i) => i === 0 || sched[i - 1].t <= s.t), 'sorted by time');
assert.ok(sched.every((s) => s.vol > 0 && s.vol <= 1 && ['normal', 'soft', 'drum'].includes(s.set)));

// the two skipped objects (30, 31) must be silent
const o30 = bm.objects[30], o31 = bm.objects[31];
const near = (o) => sched.filter((s) => s.kind !== 'sliderslide' && Math.abs(s.t - o.t) < 120);
assert.equal(near(o30).length, 0, 'missed object makes no sound');
assert.equal(near(o31).length, 0, 'missed object makes no sound');

// sample names: custom file first, then set-kind[idx], then without idx
assert.deepEqual(sampleNames({ set: 'soft', kind: 'hitclap', idx: 3, file: 'My.wav' }), ['my', 'soft-hitclap3', 'soft-hitclap']);
assert.deepEqual(sampleNames({ set: 'normal', kind: 'hitnormal', idx: 1, file: '' }), ['normal-hitnormal']);

for (const set of ['normal', 'soft', 'drum']) {
  for (const kind of ['hitnormal', 'hitwhistle', 'hitfinish', 'hitclap', 'slidertick', 'sliderslide', 'sliderwhistle']) {
    const a = synthSample(kind, set, 44100);
    assert.ok(a.length > 100, `${set}-${kind} has data`);
    let peak = 0; for (const x of a) { assert.ok(Number.isFinite(x)); peak = Math.max(peak, Math.abs(x)); }
    assert.ok(peak > 0.05 && peak <= 1, `${set}-${kind} audible, no clipping (peak ${peak.toFixed(2)})`);
  }
}

const cues = introCues(4.4);
assert.ok(cues.length >= 8 && cues.every((c, i) => i === 0 || cues[i - 1].vt <= c.vt), 'intro cues sorted');
assert.ok(cues.every((c) => c.vt >= 0 && c.vt < 4.4 && c.vol > 0 && c.vol <= 1), 'intro cues inside the intro');
assert.equal(introCues(0).length, 0, 'no cues when the intro is off');
for (const [k, f] of [['intropop', 523], ['introriser', 0], ['introwhoosh', 0], ['introboom', 0]]) {
  const a = synthIntro(k, f, 48000);
  let peak = 0; for (const x of a) { assert.ok(Number.isFinite(x)); peak = Math.max(peak, Math.abs(x)); }
  assert.ok(a.length > 1000 && peak > 0.3 && peak <= 1, `${k} audible (${peak.toFixed(2)})`);
}
console.log('HITSOUNDS OK');
