// Approximate osu!standard (stable-like) hit simulation from replay frames.
// Produces a time-ordered event list used for the live HUD (combo, misses, acc, UR, hit error bar).
import { circleRadius, hitWindows, sliderBallAt } from './beatmap.js';

/** Parse decompressed replay text "w|x|y|z,..." into absolute-time frames. */
export function parseReplayFrames(text) {
  const frames = [];
  let t = 0;
  for (const chunk of text.split(',')) {
    if (!chunk) continue;
    const p = chunk.split('|');
    if (p.length < 4) continue;
    const w = parseInt(p[0], 10);
    if (w === -12345) continue; // RNG seed frame
    t += w;
    const x = parseFloat(p[1]), y = parseFloat(p[2]), k = parseInt(p[3], 10);
    if (Number.isNaN(x) || Number.isNaN(y)) continue;
    frames.push({ t, x, y, k });
  }
  // drop the two off-screen setup frames at the start
  while (frames.length && frames[0].y <= -400) frames.shift();
  return frames;
}

/** Cursor position at time t (linear interpolation, binary search). */
export function cursorAt(frames, t) {
  if (!frames.length) return [256, 192];
  let lo = 0, hi = frames.length - 1, i = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].t <= t) { i = mid; lo = mid + 1; } else hi = mid - 1;
  }
  const a = frames[i], b = frames[i + 1];
  if (!b || t <= a.t) return [a.x, a.y];
  const k = (t - a.t) / (b.t - a.t || 1);
  return [a.x + (b.x - a.x) * k, a.y + (b.y - a.y) * k];
}

function binFrame(frames, t) {
  let lo = 0, hi = frames.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].t <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

const keyDown = (k) => (k & 15) !== 0;

export function judgeReplay(bm, frames) {
  const { objects, eff } = bm;
  const R = circleRadius(eff.cs);
  const follow = R * 2.4;
  const { w300, w100, w50 } = hitWindows(eff.od);
  const MISS_WINDOW = 400;

  // key presses (rising edges of key1 / key2)
  const presses = [];
  let prev1 = false, prev2 = false;
  for (const f of frames) {
    const k1 = (f.k & 5) !== 0, k2 = (f.k & 10) !== 0;
    if ((k1 && !prev1) || (k2 && !prev2)) presses.push({ t: f.t, x: f.x, y: f.y, used: false });
    prev1 = k1; prev2 = k2;
  }

  const heldAt = (t) => {
    const i = binFrame(frames, t);
    return i >= 0 && keyDown(frames[i].k);
  };
  const curAt = (t) => cursorAt(frames, t);

  const events = [];
  const hitErrors = []; // {t, err}
  const results = [];   // per-object judgement
  let combo = 0, maxCombo = 0;
  let n300 = 0, n100 = 0, n50 = 0, nMiss = 0;
  let lock = -Infinity;
  let pi = 0; // pointer into presses
  let lastEventT = -Infinity;

  const pushEvent = (t, kind, objIdx, extra = {}) => {
    const tt = Math.max(t, lastEventT);
    lastEventT = tt;
    const judged = n300 + n100 + n50 + nMiss;
    const acc = judged ? (300 * n300 + 100 * n100 + 50 * n50) / (300 * judged) : 1;
    events.push({ t: tt, kind, obj: objIdx, combo, maxCombo, n300, n100, n50, nMiss, acc, ...extra });
  };
  const comboHit = () => { combo++; if (combo > maxCombo) maxCombo = combo; };
  const comboBreak = () => { combo = 0; };

  // try to hit object head with a key press; returns {hit, t, err} and consumes the press
  const tryHead = (o) => {
    while (pi < presses.length && presses[pi].t < o.t - MISS_WINDOW) pi++;
    for (let j = pi; j < presses.length; j++) {
      const p = presses[j];
      if (p.t > o.t + w50) break;
      if (p.used || p.t < lock) continue;
      if (Math.hypot(p.x - o.x, p.y - o.y) > R) continue;
      p.used = true;
      const err = p.t - o.t;
      if (Math.abs(err) <= w50) return { hit: true, t: p.t, err };
      return { hit: false, t: p.t, err, early: true }; // too early -> miss
    }
    return { hit: false, t: o.t + w50, err: null };
  };

  for (const o of objects) {
    if (o.kind === 'circle') {
      const r = tryHead(o);
      let j = 0;
      if (r.hit) {
        const a = Math.abs(r.err);
        j = a <= w300 ? 300 : a <= w100 ? 100 : 50;
        lock = r.t;
        hitErrors.push({ t: r.t, err: r.err, j });
        comboHit();
      } else { lock = r.t; comboBreak(); }
      if (j === 300) n300++; else if (j === 100) n100++; else if (j === 50) n50++; else nMiss++;
      results.push({ i: o.i, j });
      pushEvent(r.t, 'circle', o.i, { j, err: r.hit ? r.err : null });
    } else if (o.kind === 'slider') {
      const r = tryHead(o);
      let total = 1, hits = 0;
      if (r.hit) {
        hits++; lock = r.t; comboHit();
        hitErrors.push({ t: r.t, err: r.err, j: -1 });
        pushEvent(r.t, 'sliderHead', o.i, { err: r.err });
      } else {
        lock = r.t; comboBreak();
        pushEvent(r.t, 'sliderHeadMiss', o.i, {});
      }
      const sl = o.slider;
      const check = (tt) => {
        if (!heldAt(tt)) return false;
        const c = curAt(tt);
        const b = sliderBallAt(o, tt);
        return Math.hypot(c[0] - b[0], c[1] - b[1]) <= follow;
      };
      const elems = [];
      for (let s = 0; s < sl.slides; s++) {
        const base = o.t + s * sl.spanDur;
        for (const f of sl.ticks) {
          const tt = base + (s % 2 === 0 ? f : 1 - f) * sl.spanDur;
          elems.push({ t: tt, type: 'tick' });
        }
        if (s < sl.slides - 1) elems.push({ t: base + sl.spanDur, type: 'repeat', edge: s + 1 });
      }
      elems.sort((a, b) => a.t - b.t);
      for (const e of elems) {
        total++;
        if (check(e.t)) { hits++; comboHit(); pushEvent(e.t, 'sliderTick', o.i, { ok: true, type: e.type, edge: e.edge, at: e.t }); }
        else { comboBreak(); pushEvent(e.t, 'sliderBreak', o.i, { ok: false, type: e.type, edge: e.edge, at: e.t }); }
      }
      // tail (lenient end)
      total++;
      const tailT = Math.max(o.t + sl.dur / 2, o.endT - 36);
      const tailOk = check(tailT);
      if (tailOk) { hits++; comboHit(); }
      const ratio = hits / total;
      const j = ratio >= 1 ? 300 : ratio >= 0.5 ? 100 : ratio > 0 ? 50 : 0;
      if (j === 300) n300++; else if (j === 100) n100++; else if (j === 50) n50++; else nMiss++;
      if (j === 0) comboBreak();
      results.push({ i: o.i, j });
      pushEvent(tailT, 'slider', o.i, { j, tailOk });
    } else {
      // spinner: judged 300 if any key was held during it
      let held = false;
      for (const f of frames) {
        if (f.t > o.endT) break;
        if (f.t >= o.t && keyDown(f.k)) { held = true; break; }
      }
      const j = held ? 300 : 0;
      if (j === 300) { n300++; comboHit(); } else { nMiss++; comboBreak(); }
      results.push({ i: o.i, j });
      pushEvent(o.endT, 'spinner', o.i, { j });
    }
  }

  const final = { n300, n100, n50, nMiss, maxCombo };
  return { events, hitErrors, results, final, windows: { w300, w100, w50 }, radius: R };
}

export function unstableRate(errors) {
  const n = errors.length;
  if (n < 2) return 0;
  let mean = 0;
  for (const e of errors) mean += e;
  mean /= n;
  let v = 0;
  for (const e of errors) v += (e - mean) ** 2;
  return Math.sqrt(v / n) * 10;
}
