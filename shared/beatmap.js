// Shared (Node + browser) .osu parser, mod math and slider geometry.
// All positions are in osu! playfield pixels (512x384).

export const MODS = {
  NF: 1, EZ: 2, TD: 4, HD: 8, HR: 16, SD: 32, DT: 64, RX: 128, HT: 256,
  NC: 512, FL: 1024, AU: 2048, SO: 4096, AP: 8192, PF: 16384,
};

export function modsToString(m) {
  const out = [];
  const add = (n, bit) => { if (m & bit) out.push(n); };
  add('EZ', MODS.EZ); add('NF', MODS.NF); add('HT', MODS.HT);
  add('HR', MODS.HR); add('SD', MODS.SD);
  if (m & MODS.PF) out.push('PF');
  if (m & MODS.NC) out.push('NC'); else add('DT', MODS.DT);
  add('HD', MODS.HD); add('FL', MODS.FL); add('SO', MODS.SO);
  add('RX', MODS.RX); add('AP', MODS.AP); add('TD', MODS.TD);
  return out;
}

export function clockRate(mods) {
  if (mods & (MODS.DT | MODS.NC)) return 1.5;
  if (mods & MODS.HT) return 0.75;
  return 1;
}

/** Effective CS/AR/OD/HP after EZ/HR (not clock-rate adjusted). */
export function effectiveDifficulty(d, mods) {
  let { cs, ar, od, hp } = d;
  if (mods & MODS.HR) {
    cs = Math.min(10, cs * 1.3); ar = Math.min(10, ar * 1.4);
    od = Math.min(10, od * 1.4); hp = Math.min(10, hp * 1.4);
  } else if (mods & MODS.EZ) {
    cs *= 0.5; ar *= 0.5; od *= 0.5; hp *= 0.5;
  }
  return { cs, ar, od, hp };
}

export const circleRadius = (cs) => 54.4 - 4.48 * cs;
export const preempt = (ar) => (ar < 5 ? 1800 - 120 * ar : 1200 - 150 * (ar - 5));
export const hitWindows = (od) => ({ w300: 80 - 6 * od, w100: 140 - 8 * od, w50: 200 - 10 * od });

const DEFAULT_COLORS = [
  [255, 192, 0], [0, 202, 0], [18, 124, 255], [242, 24, 57],
];

function parseSections(text) {
  const sections = {};
  let cur = null;
  for (let line of text.split(/\r?\n/)) {
    line = line.trim();
    if (!line || line.startsWith('//')) continue;
    const m = /^\[(.+)\]$/.exec(line);
    if (m) { cur = m[1]; sections[cur] = []; continue; }
    if (cur) sections[cur].push(line);
  }
  return sections;
}

function kv(lines = []) {
  const o = {};
  for (const l of lines) {
    const i = l.indexOf(':');
    if (i < 0) continue;
    o[l.slice(0, i).trim()] = l.slice(i + 1).trim();
  }
  return o;
}

// ---------- slider geometry ----------

function deCasteljau(pts, t) {
  let a = pts.map((p) => [p[0], p[1]]);
  for (let n = a.length - 1; n > 0; n--) {
    for (let i = 0; i < n; i++) {
      a[i][0] = a[i][0] * (1 - t) + a[i + 1][0] * t;
      a[i][1] = a[i][1] * (1 - t) + a[i + 1][1] * t;
    }
  }
  return a[0];
}

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

function polyLen(pts) {
  let l = 0;
  for (let i = 1; i < pts.length; i++) l += dist(pts[i - 1], pts[i]);
  return l;
}

function bezierPath(ctrl) {
  // split at duplicated points (red anchors)
  const segs = [];
  let cur = [ctrl[0]];
  for (let i = 1; i < ctrl.length; i++) {
    cur.push(ctrl[i]);
    if (i < ctrl.length - 1 && ctrl[i][0] === ctrl[i + 1][0] && ctrl[i][1] === ctrl[i + 1][1]) {
      segs.push(cur); cur = [];
    }
  }
  if (cur.length) segs.push(cur);
  const out = [];
  for (const s of segs) {
    if (s.length < 2) continue;
    const n = Math.max(s.length === 2 ? 1 : 8, Math.min(200, Math.ceil(polyLen(s) / 4)));
    for (let i = 0; i <= n; i++) {
      if (out.length && i === 0) continue;
      out.push(s.length === 2 ? [s[0][0] + (s[1][0] - s[0][0]) * (i / n), s[0][1] + (s[1][1] - s[0][1]) * (i / n)] : deCasteljau(s, i / n));
    }
  }
  return out;
}

function perfectPath(p) {
  const [a, b, c] = p;
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-6) return bezierPath(p); // collinear
  const a2 = a[0] ** 2 + a[1] ** 2, b2 = b[0] ** 2 + b[1] ** 2, c2 = c[0] ** 2 + c[1] ** 2;
  const ux = (a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d;
  const uy = (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d;
  const r = Math.hypot(a[0] - ux, a[1] - uy);
  const ang = (q) => Math.atan2(q[1] - uy, q[0] - ux);
  let t0 = ang(a), t1 = ang(b), t2 = ang(c);
  const TAU = Math.PI * 2;
  const norm = (x) => ((x % TAU) + TAU) % TAU;
  let dir = 1;
  // orientation: a -> b -> c must pass through b
  const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  dir = cross > 0 ? 1 : -1;
  const sweep = dir === 1 ? norm(t2 - t0) : -norm(t0 - t2);
  const n = Math.max(8, Math.ceil((Math.abs(sweep) * r) / 4));
  const out = [];
  for (let i = 0; i <= n; i++) {
    const t = t0 + (sweep * i) / n;
    out.push([ux + r * Math.cos(t), uy + r * Math.sin(t)]);
  }
  return out;
}

function trimPath(path, len) {
  const out = [path[0]];
  const cum = [0];
  let acc = 0;
  for (let i = 1; i < path.length; i++) {
    const seg = dist(path[i - 1], path[i]);
    if (acc + seg >= len) {
      const k = seg === 0 ? 0 : (len - acc) / seg;
      out.push([path[i - 1][0] + (path[i][0] - path[i - 1][0]) * k, path[i - 1][1] + (path[i][1] - path[i - 1][1]) * k]);
      cum.push(len);
      return { pts: out, cum, len };
    }
    acc += seg;
    out.push(path[i]); cum.push(acc);
  }
  // path shorter than requested length: extend along last segment
  if (acc < len && out.length >= 2) {
    const a = out[out.length - 2], b = out[out.length - 1];
    const sl = dist(a, b) || 1;
    const k = (len - acc) / sl;
    out.push([b[0] + (b[0] - a[0]) * k, b[1] + (b[1] - a[1]) * k]);
    cum.push(len);
  }
  return { pts: out, cum, len: Math.max(acc, len) };
}

export function sliderPos(sl, p) {
  // p in [0,1] along the path
  const target = p * sl.len;
  const { pts, cum } = sl.geom;
  let lo = 0, hi = cum.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] < target) lo = mid + 1; else hi = mid;
  }
  if (lo === 0) return pts[0];
  const a = pts[lo - 1], b = pts[lo];
  const span = cum[lo] - cum[lo - 1] || 1;
  const k = (target - cum[lo - 1]) / span;
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
}

/** Ball position at absolute time tt for slider object o. */
export function sliderBallAt(o, tt) {
  const sl = o.slider;
  const e = Math.min(Math.max(tt - o.t, 0), sl.dur);
  const spanIdx = Math.min(sl.slides - 1, Math.floor(e / sl.spanDur));
  let local = (e - spanIdx * sl.spanDur) / sl.spanDur;
  if (spanIdx % 2 === 1) local = 1 - local;
  return sliderPos(sl, local);
}

// ---------- main parser ----------

export function parseBeatmap(text) {
  const s = parseSections(text);
  const gen = kv(s.General);
  const meta = kv(s.Metadata);
  const dif = kv(s.Difficulty);
  const ar = dif.ApproachRate !== undefined ? +dif.ApproachRate : +dif.OverallDifficulty;
  const diff = {
    cs: +dif.CircleSize, ar, od: +dif.OverallDifficulty, hp: +dif.HPDrainRate,
    sm: +(dif.SliderMultiplier ?? 1.4), st: +(dif.SliderTickRate ?? 1),
  };

  const timing = (s.TimingPoints || []).map((l) => {
    const p = l.split(',');
    return {
      t: +p[0], bl: +p[1], unin: p.length > 6 ? p[6].trim() !== '0' : +p[1] > 0,
      set: +(p[3] ?? 0), idx: +(p[4] ?? 0), vol: p[5] !== undefined ? +p[5] : 100,
    };
  }).filter((p) => !Number.isNaN(p.t));
  const SETS = ['normal', 'normal', 'soft', 'drum'];
  const defaultSet = { normal: 'normal', soft: 'soft', drum: 'drum' }[(gen.SampleSet || 'Normal').toLowerCase()] || 'normal';
  const tpAt = (t) => {
    let r = { set: 0, idx: 0, vol: 100 };
    for (const p of timing) { if (p.t > t + 1e-6) break; r = p; }
    return r;
  };
  // Resolve the sample bank / index / volume for a hitsound at time t.
  // sample = { normalSet, addSet, idx, vol, file } from the object (0 = inherit from the timing point)
  const resolveSample = (t, sound, sample) => {
    const tp = tpAt(t);
    const setIdx = sample.normalSet || tp.set || 0; // 0 = beatmap default
    const normalSet = setIdx ? SETS[setIdx] : defaultSet;
    const addSet = sample.addSet ? SETS[sample.addSet] : normalSet;
    return { sound, normalSet, addSet, idx: sample.idx || tp.idx || 0, vol: (sample.vol || tp.vol || 100) / 100, file: sample.file || '' };
  };
  const parseSample = (str) => {
    if (!str) return { normalSet: 0, addSet: 0, idx: 0, vol: 0, file: '' };
    const q = str.split(':');
    return { normalSet: +q[0] || 0, addSet: +q[1] || 0, idx: +q[2] || 0, vol: +q[3] || 0, file: (q[4] || '').trim() };
  };
  const uninh = timing.filter((p) => p.unin && p.bl > 0);
  const beatAt = (t) => {
    let bl = uninh.length ? uninh[0].bl : 500;
    for (const p of uninh) { if (p.t <= t) bl = p.bl; else break; }
    return bl;
  };
  const svAt = (t) => {
    let sv = 1;
    for (const p of timing) {
      if (p.t > t) break;
      sv = p.unin ? 1 : Math.min(10, Math.max(0.1, -100 / p.bl));
    }
    return sv;
  };

  const colors = [];
  for (const l of s.Colours || []) {
    const m = /^Combo(\d+)\s*:\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(l);
    if (m) colors[+m[1] - 1] = [+m[2], +m[3], +m[4]];
  }
  const palette = colors.filter(Boolean).length ? colors.filter(Boolean) : DEFAULT_COLORS;

  let bg = null;
  for (const l of s.Events || []) {
    const m = /^0,0,"([^"]+)"/.exec(l);
    if (m) { bg = m[1]; break; }
  }

  const objects = [];
  let comboIdx = -1, comboNum = 0;
  (s.HitObjects || []).forEach((l) => {
    const p = l.split(',');
    const x = +p[0], y = +p[1], t = +p[2], type = +p[3];
    const isCircle = type & 1, isSlider = type & 2, isSpinner = type & 8;
    const newCombo = !!(type & 4) || isSpinner || objects.length === 0;
    if (newCombo) {
      comboIdx += 1 + (isSpinner ? 0 : (type >> 4) & 7);
      comboNum = 0;
    }
    if (!isSpinner) comboNum += 1;
    const o = { i: objects.length, x, y, t, endT: t, newCombo, comboIdx: Math.max(comboIdx, 0), comboNum };
    const hsound = +p[4] || 0;
    if (isCircle) {
      o.kind = 'circle';
      o.edges = [resolveSample(t, hsound, parseSample(p[5]))];
    } else if (isSlider) {
      o.kind = 'slider';
      const cp = (p[5] || 'L').split('|');
      const ctype = cp[0];
      const ctrl = [[x, y]];
      for (let k = 1; k < cp.length; k++) {
        const [cx, cy] = cp[k].split(':').map(Number);
        ctrl.push([cx, cy]);
      }
      const slides = +p[6] || 1;
      const length = +p[7] || 1;
      let path;
      if (ctype === 'P' && ctrl.length === 3) path = perfectPath(ctrl);
      else if (ctype === 'L' || ctype === 'C') path = ctrl; // catmull is rare, approximate linear
      else path = bezierPath(ctrl);
      const bl = beatAt(t), sv = svAt(t);
      const velocity = diff.sm * 100 * sv; // px per beat
      const dur = (length / velocity) * bl * slides;
      const spanDur = dur / slides;
      const geom = trimPath(path, length);
      const tickDist = (velocity / diff.st);
      const ticks = []; // fractional progress along a single span
      for (let d = tickDist; d < length - 10 * (velocity / bl) - 1e-6 && tickDist > 0; d += tickDist) ticks.push(d / length);
      o.slider = { ctype, slides, len: length, dur, spanDur, geom, ticks };
      o.endT = t + dur;
      // per-edge hitsounds: head, each repeat, tail
      const edgeSounds = (p[8] || '').split('|').map((v) => +v || 0);
      const edgeSets = (p[9] || '').split('|').map((v) => v.split(':').map((q) => +q || 0));
      const base = parseSample(p[10]);
      o.edges = [];
      for (let e = 0; e <= slides; e++) {
        const es = edgeSets[e] || [0, 0];
        const smp = { ...base, normalSet: es[0] || base.normalSet, addSet: es[1] || base.addSet };
        o.edges.push(resolveSample(t + e * spanDur, edgeSounds[e] ?? hsound, smp));
      }
      const hb = resolveSample(t, hsound, base);
      o.slideSample = { set: hb.normalSet, idx: hb.idx, vol: hb.vol, whistle: !!(hsound & 2) };
      o.tickSample = (tt) => resolveSample(tt, 0, base);
    } else if (isSpinner) {
      o.kind = 'spinner';
      o.endT = +p[5];
      o.x = 256; o.y = 192;
      o.edges = [resolveSample(o.endT, hsound, parseSample(p[6]))];
    } else return;
    objects.push(o);
  });

  return {
    audio: gen.AudioFilename,
    audioLeadIn: +(gen.AudioLeadIn || 0),
    meta: {
      title: meta.Title, titleUnicode: meta.TitleUnicode || meta.Title,
      artist: meta.Artist, artistUnicode: meta.ArtistUnicode || meta.Artist,
      creator: meta.Creator, version: meta.Version,
      beatmapId: +meta.BeatmapID || 0, setId: +meta.BeatmapSetID || 0,
    },
    diff, bg, palette, customPalette: colors.filter(Boolean).length > 0, objects,
  };
}

/** Return a copy of the objects with HR flip applied to y positions. */
export function applyMods(bm, mods) {
  const flip = !!(mods & MODS.HR);
  const eff = effectiveDifficulty(bm.diff, mods);
  const objects = bm.objects.map((o) => {
    if (!flip) return o;
    const c = { ...o, y: 384 - o.y };
    if (o.slider) {
      const g = o.slider.geom;
      c.slider = { ...o.slider, geom: { ...g, pts: g.pts.map(([x, y]) => [x, 384 - y]) } };
    }
    return c;
  });
  return { ...bm, objects, eff, rate: clockRate(mods) };
}
