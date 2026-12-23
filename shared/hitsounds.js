// Hitsound schedule + built-in synthesized fallback samples (pure JS, works in Node and the browser).

/**
 * Which sounds play, and when, for a simulated play.
 * Returns [{ t (map ms), set, kind, idx, vol, file, loopEnd? }] sorted by time.
 * Only objects that were actually hit make a sound (misses are silent, like in osu!).
 */
export function buildSchedule(bm, events) {
  const out = [];
  const edgeSounds = (edge, t) => {
    const base = { t, vol: edge.vol, idx: edge.idx, file: edge.file };
    out.push({ ...base, set: edge.normalSet, kind: 'hitnormal' });
    if (edge.sound & 2) out.push({ ...base, set: edge.addSet, kind: 'hitwhistle', file: '' });
    if (edge.sound & 4) out.push({ ...base, set: edge.addSet, kind: 'hitfinish', file: '' });
    if (edge.sound & 8) out.push({ ...base, set: edge.addSet, kind: 'hitclap', file: '' });
  };
  for (const e of events) {
    const o = bm.objects[e.obj];
    if (!o || !o.edges) continue;
    if (e.kind === 'circle') {
      if (e.j > 0) edgeSounds(o.edges[0], e.t);
    } else if (e.kind === 'sliderHead') {
      edgeSounds(o.edges[0], e.t);
      const ss = o.slideSample;
      if (ss) {
        out.push({ t: e.t, set: ss.set, kind: 'sliderslide', idx: ss.idx, vol: ss.vol * 0.55, file: '', loopEnd: o.endT });
        if (ss.whistle) out.push({ t: e.t, set: ss.set, kind: 'sliderwhistle', idx: ss.idx, vol: ss.vol * 0.4, file: '', loopEnd: o.endT });
      }
    } else if (e.kind === 'sliderTick' && e.ok) {
      if (e.type === 'repeat') {
        const edge = o.edges[e.edge];
        if (edge) edgeSounds(edge, e.at);
      } else if (o.tickSample) {
        const s = o.tickSample(e.at);
        out.push({ t: e.at, set: s.normalSet, kind: 'slidertick', idx: s.idx, vol: s.vol, file: '' });
      }
    } else if (e.kind === 'slider' && e.tailOk) {
      edgeSounds(o.edges[o.edges.length - 1], o.endT);
    } else if (e.kind === 'spinner' && e.j > 0) {
      edgeSounds(o.edges[0], e.t);
    }
  }
  out.sort((a, b) => a.t - b.t);
  return out;
}

// ------------------------------------------------------------------ synthesized samples
function rng(seed) { let s = seed >>> 0 || 1; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296) * 2 - 1; }

const PITCH = { normal: 1, soft: 0.8, drum: 0.6 };
const GAIN = { normal: 1, soft: 0.7, drum: 1 };

function normalize(a, peak) {
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i]));
  if (m > 0) for (let i = 0; i < a.length; i++) a[i] *= peak / m;
  return a;
}

export function isLoopKind(kind) { return kind === 'sliderslide' || kind === 'sliderwhistle'; }

/** Generate a mono Float32Array for a sample kind/set at the given sample rate. */
export function synthSample(kind, set, sr = 44100) {
  const p = PITCH[set] ?? 1;
  const n = (sec) => Math.max(1, Math.floor(sec * sr));
  const rand = rng(kind.length * 7919 + (set ? set.length : 0) * 104729);
  let a;
  if (kind === 'hitnormal') {
    a = new Float32Array(n(set === 'drum' ? 0.16 : 0.1));
    let lp = 0;
    for (let i = 0; i < a.length; i++) {
      const t = i / sr;
      const f = (set === 'soft' ? 330 : 480) * p * (1 + 1.6 * Math.exp(-t * 60));
      const body = Math.sin(2 * Math.PI * f * t) * Math.exp(-t * (set === 'drum' ? 28 : 45));
      lp += (rand() - lp) * 0.5;
      const click = lp * Math.exp(-t * 400) * (set === 'soft' ? 0.25 : 0.6);
      a[i] = body + click;
    }
    return normalize(a, 0.75 * GAIN[set]);
  }
  if (kind === 'hitwhistle') {
    a = new Float32Array(n(0.22));
    for (let i = 0; i < a.length; i++) {
      const t = i / sr;
      const f = 2300 * (p + 0.15) * (1 + 0.012 * Math.sin(2 * Math.PI * 22 * t));
      const env = Math.min(1, t / 0.012) * Math.exp(-t * 14);
      a[i] = Math.sin(2 * Math.PI * f * t) * env;
    }
    return normalize(a, 0.5);
  }
  if (kind === 'hitfinish') {
    a = new Float32Array(n(0.7));
    let prev = 0;
    for (let i = 0; i < a.length; i++) {
      const t = i / sr;
      const w = rand();
      const hp = w - prev; prev = w; // crude high-pass => cymbal-like hiss
      a[i] = hp * Math.exp(-t * 6) * Math.min(1, t / 0.004) + Math.sin(2 * Math.PI * 140 * p * t) * Math.exp(-t * 18) * 0.5;
    }
    return normalize(a, 0.7);
  }
  if (kind === 'hitclap') {
    a = new Float32Array(n(0.2));
    let prev = 0;
    const bursts = [0, 0.013, 0.027, 0.045];
    for (let i = 0; i < a.length; i++) {
      const t = i / sr;
      let env = 0;
      for (const b of bursts) if (t >= b) env += Math.exp(-(t - b) * (b === 0.045 ? 40 : 160)) * (b === 0.045 ? 1 : 0.7);
      const w = rand();
      const bp = (w - prev) * 0.5 + w * 0.3; prev = w;
      a[i] = bp * env;
    }
    return normalize(a, 0.65);
  }
  if (kind === 'slidertick') {
    a = new Float32Array(n(0.05));
    for (let i = 0; i < a.length; i++) {
      const t = i / sr;
      a[i] = Math.sin(2 * Math.PI * 1500 * p * t) * Math.exp(-t * 110) + rand() * Math.exp(-t * 600) * 0.3;
    }
    return normalize(a, 0.45);
  }
  if (kind === 'sliderslide') {
    // seamless 0.5 s loop: only whole-cycle sinusoids
    a = new Float32Array(n(0.5));
    for (let i = 0; i < a.length; i++) {
      const t = i / sr;
      a[i] = Math.sin(2 * Math.PI * 110 * t) * 0.5 + Math.sin(2 * Math.PI * 220 * t) * 0.3 + Math.sin(2 * Math.PI * 1340 * t) * 0.12 * (0.6 + 0.4 * Math.sin(2 * Math.PI * 8 * t));
    }
    return normalize(a, 0.25);
  }
  if (kind === 'sliderwhistle') {
    a = new Float32Array(n(0.5));
    for (let i = 0; i < a.length; i++) {
      const t = i / sr;
      a[i] = Math.sin(2 * Math.PI * 1900 * t) * (0.7 + 0.3 * Math.sin(2 * Math.PI * 6 * t));
    }
    return normalize(a, 0.18);
  }
  return new Float32Array(n(0.01));
}

/** Candidate sample names for lookup, best first (names are lower-case, no extension). */
export function sampleNames(item) {
  const names = [];
  const sfx = item.idx > 1 ? String(item.idx) : '';
  if (item.file) names.push(item.file.toLowerCase().replace(/\.(wav|ogg|mp3)$/i, ''));
  names.push(`${item.set}-${item.kind}${sfx}`);
  if (sfx) names.push(`${item.set}-${item.kind}`);
  return names;
}

// ------------------------------------------------------------------ intro sound
/** Cues synced to the intro animation in render.js (times in video seconds). */
export function introCues(INTRO) {
  if (!(INTRO > 0)) return [];
  const pop = (vt, freq, vol = 0.5) => ({ vt, kind: 'intropop', freq, vol, set: '', idx: 0 });
  const cue = (vt, kind, vol) => ({ vt, kind, freq: 0, vol, set: '', idx: 0 });
  return [
    cue(0.05, 'introriser', 0.4),
    pop(0.2, 523, 0.5), pop(0.65, 659, 0.4), pop(0.95, 784, 0.35),
    cue(1.15, 'introwhoosh', 0.4),
    pop(2.45, 659, 0.5), pop(2.6, 784, 0.5), pop(2.75, 988, 0.6),
    cue(Math.max(1, INTRO - 0.9), 'introriser', 0.45),
    cue(Math.max(0.5, INTRO - 0.04), 'introboom', 0.85),
  ].sort((a, b) => a.vt - b.vt);
}

export function synthIntro(kind, freq = 660, sr = 44100) {
  const n = (sec) => Math.max(1, Math.floor(sec * sr));
  const rand = rng(kind.length * 31337 + Math.round(freq));
  let a;
  if (kind === 'intropop') {
    a = new Float32Array(n(0.38));
    for (let i = 0; i < a.length; i++) {
      const t = i / sr;
      const f = freq * (1 + 0.04 * Math.exp(-t * 40));
      const env = Math.min(1, t / 0.004) * Math.exp(-t * 11);
      a[i] = (Math.sin(2 * Math.PI * f * t) + 0.3 * Math.sin(2 * Math.PI * f * 2 * t) * Math.exp(-t * 20)) * env + rand() * Math.exp(-t * 500) * 0.15;
    }
    return normalize(a, 0.6);
  }
  if (kind === 'introriser') {
    const len = 0.9;
    a = new Float32Array(n(len));
    let ph = 0, lp = 0;
    for (let i = 0; i < a.length; i++) {
      const t = i / sr, k = t / len;
      const f = 180 * Math.pow(7, k);
      ph += (2 * Math.PI * f) / sr;
      lp += (rand() - lp) * (0.03 + 0.5 * k * k);
      const env = k * k * Math.min(1, (len - t) / 0.03);
      a[i] = (Math.sin(ph) * 0.5 + lp * 0.7) * env;
    }
    return normalize(a, 0.55);
  }
  if (kind === 'introwhoosh') {
    const len = 0.55;
    a = new Float32Array(n(len));
    let lp = 0;
    for (let i = 0; i < a.length; i++) {
      const t = i / sr, k = t / len;
      lp += (rand() - lp) * (0.02 + 0.45 * Math.sin(Math.PI * k));
      a[i] = lp * Math.sin(Math.PI * k) ** 2;
    }
    return normalize(a, 0.5);
  }
  if (kind === 'introboom') {
    a = new Float32Array(n(1.3));
    let ph = 0, prev = 0;
    for (let i = 0; i < a.length; i++) {
      const t = i / sr;
      ph += (2 * Math.PI * (45 + 70 * Math.exp(-t * 6))) / sr;
      const w = rand(); const hp = w - prev; prev = w;
      a[i] = Math.sin(ph) * Math.exp(-t * 3.2) * Math.min(1, t / 0.003) + hp * Math.exp(-t * 14) * 0.5;
    }
    return normalize(a, 0.9);
  }
  return new Float32Array(n(0.01));
}
