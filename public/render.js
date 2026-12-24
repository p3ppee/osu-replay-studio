// Frame renderer: intro card -> gameplay with live HUD -> result card.
// Pure Canvas 2D, deterministic in video time `v` (seconds) so preview and export match exactly.
import { parseBeatmap, applyMods, circleRadius, preempt, sliderBallAt, sliderPos, MODS } from '/shared/beatmap.js';
import { cursorAt } from '/shared/judge.js';
import { createSkinArt } from '/skinart.js';

const FONT = "'Poppins','Segoe UI',system-ui,-apple-system,sans-serif";
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const lerp = (a, b, t) => a + (b - a) * t;
const seg = (v, start, dur) => clamp((v - start) / dur);
const E = {
  out: (t) => 1 - (1 - t) ** 3,
  inOut: (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2),
  in: (t) => t ** 3,
  back: (t) => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2; },
};

const SR_STOPS = [[0, [196, 173, 157]], [3, [233, 230, 221]], [5, [2, 116, 189]], [6.5, [245, 114, 81]], [9, [245, 114, 81]]];
// text colour that reads on the star pill for a given star rating
const starText = (sr) => (sr > 4.3 && sr < 5.8 ? '#E9E6DD' : '#000');
export function starColor(sr) {
  if (sr <= SR_STOPS[0][0]) return rgb(SR_STOPS[0][1]);
  for (let i = 1; i < SR_STOPS.length; i++) {
    if (sr <= SR_STOPS[i][0]) {
      const [a, ca] = SR_STOPS[i - 1], [b, cb] = SR_STOPS[i];
      const t = (sr - a) / (b - a);
      return rgb(ca.map((c, k) => Math.round(lerp(c, cb[k], t))));
    }
  }
  return rgb(SR_STOPS.at(-1)[1]);
}
const rgb = (c, a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
const CIRCLE_OPACITY = 0.86;
const SLIDER_OPACITY = 0.82;

function rr(ctx, x, y, w, h, r) {
  r = Math.min(r, 5, w / 2, h / 2); // sharp, UI-like corners everywhere
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function txt(ctx, s, x, y, o = {}) {
  const { size = 32, weight = 600, color = '#E9E6DD', align = 'left', alpha = 1, base = 'alphabetic', maxW = 0, ls = 0 } = o;
  let sz = size;
  ctx.font = `${weight} ${sz}px ${FONT}`;
  if (maxW) { while (ctx.measureText(s).width > maxW && sz > 12) { sz -= 1; ctx.font = `${weight} ${sz}px ${FONT}`; } }
  ctx.globalAlpha *= alpha;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = base;
  if ('letterSpacing' in ctx) ctx.letterSpacing = ls ? `${ls}px` : '0px';
  ctx.fillText(s, x, y);
  if (ls && 'letterSpacing' in ctx) ctx.letterSpacing = '0px';
  ctx.globalAlpha /= alpha || 1;
}

const fmt = (n, d = 0) => n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });

export function rankOf(r) {
  const total = r.n300 + r.n100 + r.n50 + r.nMiss || 1;
  const p300 = r.n300 / total, p50 = r.n50 / total;
  const silver = r.mods & (MODS.HD | MODS.FL);
  if (r.n100 + r.n50 + r.nMiss === 0) return silver ? 'SS' : 'SS';
  if (p300 > 0.9 && p50 <= 0.01 && r.nMiss === 0) return 'S';
  if ((p300 > 0.8 && r.nMiss === 0) || p300 > 0.9) return 'A';
  if ((p300 > 0.7 && r.nMiss === 0) || p300 > 0.8) return 'B';
  if (p300 > 0.6) return 'C';
  return 'D';
}
const RANK_COLORS = { F: '#F57251', SS: '#E9E6DD', S: '#E9E6DD', A: '#0274BD', B: '#C4AD9D', C: '#C4AD9D', D: '#F57251' };

export function createRenderer(data, assets, opts = {}) {
  const format = opts.format || 'vertical';
  const accent = opts.accent || '#F57251';
  const W = 1080, H = format === 'square' ? 1080 : 1920;
  const INTRO = opts.intro === false ? 0 : 4.4;
  const OUTRO = opts.outro === false ? 0 : 3.6;
  const rep = data.replay;
  const bm = applyMods(parseBeatmap(data.osuText), rep.mods);
  const rate = bm.rate;
  const objs = bm.objects;
  const R = circleRadius(bm.eff.cs);
  const pre = preempt(bm.eff.ar);
  const fadeIn = Math.min(400, pre * 0.66);
  const hd = !!(rep.mods & MODS.HD);
  const frames = data.frames.map(([t, x, y, k]) => ({ t, x, y, k }));
  // key overlay: which of K1 K2 M1 M2 are down at each frame, and how many presses so far
  // osu!lazer (version >= 30000000) stores every press as M1/M2, even keyboard ones, so those count as K1/K2
  const lazer = rep.version >= 30000000;
  const KEYS = lazer
    ? [['K1', (k) => k & 1], ['K2', (k) => k & 2]]
    : [['K1', (k) => k & 4], ['K2', (k) => k & 8], ['M1', (k) => (k & 1) && !(k & 4)], ['M2', (k) => (k & 2) && !(k & 8)]];
  const keyCounts = KEYS.map(() => new Int32Array(frames.length));
  { const c = KEYS.map(() => 0), prev = KEYS.map(() => false);
    frames.forEach((f, i) => { KEYS.forEach(([, fn], j) => { const d = !!fn(f.k | 0); if (d && !prev[j]) c[j]++; prev[j] = d; keyCounts[j][i] = c[j]; }); }); }
  const keysUsed = KEYS.map((_, j) => j < 2 || (keyCounts[j][frames.length - 1] || 0) > 0);
  const { w50 } = data.windows;
  const w = data.windows;

  // pp calibration so the live counter ends on the replay's real final pp
  let ppScale = 1;
  if (opts.calibratePP !== false && Number.isFinite(data.finalPPOfficial) && data.finalPPOfficial >= 0 && data.finalPP > 0) {
    const r = data.finalPPOfficial / data.finalPP;
    if (Number.isFinite(r) && r >= 0) ppScale = r;
  }
  const events = data.events.map((e) => ({ ...e, pp: e.pp * ppScale }));
  const evT = events.map((e) => e.t);
  const lastEv = (m) => { let lo = 0, hi = evT.length - 1, a = -1; while (lo <= hi) { const mid = (lo + hi) >> 1; if (evT[mid] <= m) { a = mid; lo = mid + 1; } else hi = mid - 1; } return a; };
  const finalPP = (data.finalPPOfficial || data.finalPP) ;

  // per-object results
  const info = objs.map(() => ({}));
  for (const e of events) {
    const f = info[e.obj]; if (!f) continue;
    if (e.kind === 'circle' || e.kind === 'spinner') { f.resolveT = e.t; f.j = e.j; f.hit = e.err != null || e.kind === 'spinner'; }
    else if (e.kind === 'sliderHead') f.headT = e.t;
    else if (e.kind === 'sliderHeadMiss') f.headMissT = e.t;
    else if (e.kind === 'slider') { f.resolveT = e.t; f.j = e.j; }
  }
  // cumulative UR
  const he = data.hitErrors;
  const urCum = []; { let n = 0, mean = 0, M2 = 0; for (const h of he) { n++; const d = h.err - mean; mean += d / n; M2 += d * (h.err - mean); urCum.push(n > 1 ? 10 * Math.sqrt(M2 / n) : 0); } }
  const heT = he.map((h) => h.t);
  const lastHe = (m) => { let lo = 0, hi = heT.length - 1, a = -1; while (lo <= hi) { const mid = (lo + hi) >> 1; if (heT[mid] <= m) { a = mid; lo = mid + 1; } else hi = mid - 1; } return a; };

  const firstT = objs[0]?.t ?? 0;
  const lastT = objs.reduce((a, o) => Math.max(a, o.endT), 0);
  let startT = Math.max(0, firstT - Math.max(pre, 1500) - 600);
  const natEnd = lastT + 1200;
  const failT = data.failTime ?? null;
  let endT = failT != null ? Math.min(natEnd, failT + 1100) : natEnd;
  // user-chosen clip (map time in ms)
  if (opts.clipStart != null && Number.isFinite(opts.clipStart)) startT = Math.max(0, Math.min(opts.clipStart, endT - 1500));
  const clipped = opts.clipEnd != null && Number.isFinite(opts.clipEnd) && opts.clipEnd < endT;
  if (clipped) endT = Math.max(startT + 1500, opts.clipEnd);
  const cutT = failT != null && !clipped ? failT : clipped ? endT : null;
  const playDur = (endT - startT) / 1000 / rate;
  const total = INTRO + playDur + OUTRO;
  const maxDur = objs.reduce((a, o) => Math.max(a, o.endT - o.t), 0);
  const objT = objs.map((o) => o.t);
  const firstIdxAfter = (t) => { let lo = 0, hi = objT.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (objT[mid] <= t) lo = mid + 1; else hi = mid; } return lo; };

  const mapTime = (v) => {
    if (v <= INTRO) return startT;
    return Math.min(endT, startT + (v - INTRO) * 1000 * rate);
  };

  // --- layout
  // Playfield size adapts to the circle size so circles at the edges are never cut off.
  const sq0 = format === 'square';
  const cxPf = 540, cyPf = sq0 ? 540 : 1080;
  const availW = 1010, availH = sq0 ? 560 : 800;
  const pfS = Math.min(sq0 ? 1.5 : 1.875, (availW - 28) / (512 + 2 * R), (availH - 28) / (384 + 2 * R));
  const pfPad = R * pfS + 14;
  const L = { pf: { x: cxPf - 256 * pfS, y: cyPf - 192 * pfS, s: pfS }, introK: sq0 ? 0.8 : 1 };
  const pfW = 512 * pfS, pfH = 384 * pfS;
  const skinArt = assets.skin ? createSkinArt(assets.skin, R, pfS, assets.createCanvas) : null;
  const panel = { x: L.pf.x - pfPad, y: L.pf.y - pfPad, w: pfW + 2 * pfPad, h: pfH + 2 * pfPad };

  // --- pre-rendered background (full resolution; blur and dim are adjustable)
  const bgBlur = opts.bgBlur ?? 3;      // px at 1080 wide, 0 = perfectly sharp
  const bgDim = opts.bgDim ?? 0.5;      // 0..1
  const bgCache = {};
  function background() {
    if (bgCache.c) return bgCache.c;
    const c = assets.createCanvas(W, H);
    const g = c.getContext('2d');
    g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
    const img = assets.bg;
    if (img) {
      const iw = img.width, ih = img.height;
      const k = Math.max(W / iw, H / ih);               // "cover"
      const dw = iw * k, dh = ih * k;
      g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
      if (bgBlur > 0 && 'filter' in g) {
        // native blur at full resolution; draw slightly oversized so the edges do not fade out
        const grow = 1 + (bgBlur * 6) / Math.min(dw, dh);
        g.filter = `blur(${bgBlur}px)`;
        g.drawImage(img, (W - dw * grow) / 2, (H - dh * grow) / 2, dw * grow, dh * grow);
        g.filter = 'none';
      } else if (bgBlur > 0) {
        // no canvas filter support: mild blur through a modest downscale (never the old 1/14 smear)
        const f = 1 + bgBlur * 0.5;
        const small = assets.createCanvas(Math.round(W / f), Math.round(H / f));
        const sg = small.getContext('2d');
        sg.imageSmoothingEnabled = true; sg.imageSmoothingQuality = 'high';
        const ks = Math.max(small.width / iw, small.height / ih);
        sg.drawImage(img, (small.width - iw * ks) / 2, (small.height - ih * ks) / 2, iw * ks, ih * ks);
        g.drawImage(small, 0, 0, W, H);
      } else {
        g.drawImage(img, (W - dw) / 2, (H - dh) / 2, dw, dh);
      }
    } else {
      const gr = g.createLinearGradient(0, 0, W, H);
      gr.addColorStop(0, '#1b0f0a'); gr.addColorStop(1, '#021a2b');
      g.fillStyle = gr; g.fillRect(0, 0, W, H);
    }
    g.fillStyle = `rgba(0,0,0,${bgDim})`; g.fillRect(0, 0, W, H);
    const vg = g.createRadialGradient(W / 2, H / 2, H * 0.3, W / 2, H / 2, H * 0.85);
    vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(0,0,0,0.4)');
    g.fillStyle = vg; g.fillRect(0, 0, W, H);
    bgCache.c = c;
    return c;
  }

  const initials = (rep.player || '?').slice(0, 2).toUpperCase();
  function avatar(ctx, cx, cy, r, alpha = 1) {
    ctx.save();
    ctx.globalAlpha *= alpha;
    rr(ctx, cx - r, cy - r, r * 2, r * 2, 5); ctx.clip();
    if (assets.avatar) ctx.drawImage(assets.avatar, cx - r, cy - r, r * 2, r * 2);
    else {
      const g = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
      g.addColorStop(0, accent); g.addColorStop(1, '#0274BD');
      ctx.fillStyle = g; ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
      txt(ctx, initials, cx, cy + r * 0.3, { size: r * 0.9, weight: 700, align: 'center' });
    }
    ctx.restore();
  }

  const modPills = (rep.modsList || []).filter((m) => m !== 'NF' || true);

  function pill(ctx, x, y, label, o = {}) {
    const { size = 28, h = 46, bg = 'rgba(233,230,221,0.14)', color = '#E9E6DD', align = 'left', alpha = 1, padX = 22 } = o;
    ctx.font = `700 ${size}px ${FONT}`;
    const w0 = ctx.measureText(label).width + padX * 2;
    const x0 = align === 'center' ? x - w0 / 2 : align === 'right' ? x - w0 : x;
    ctx.save(); ctx.globalAlpha *= alpha;
    ctx.fillStyle = bg; rr(ctx, x0, y, w0, h, h / 2); ctx.fill();
    txt(ctx, label, x0 + w0 / 2, y + h / 2 + size * 0.35, { size, weight: 700, color, align: 'center' });
    ctx.restore();
    return w0;
  }

  // ---------------------------------------------------------------- INTRO
  function drawIntro(ctx, v) {
    const ia = 1 - E.in(seg(v, INTRO - 0.5, 0.4));
    if (ia <= 0) return;
    const exitY = -60 * E.in(seg(v, INTRO - 0.5, 0.4));
    ctx.save();
    ctx.translate(W / 2, H / 2 + exitY);
    ctx.scale(L.introK, L.introK);
    ctx.globalAlpha = ia;

    // accent line wipe
    const lw = 780 * E.out(seg(v, 0.05, 0.7));
    ctx.fillStyle = accent; rr(ctx, -lw / 2, -590, lw, 6, 3); ctx.fill();

    // avatar with sweeping ring
    const as = E.back(seg(v, 0.2, 0.65));
    if (as > 0) {
      ctx.save(); ctx.translate(0, -450); ctx.scale(as, as);
      ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(233,230,221,0.18)';
      ctx.strokeRect(-116, -116, 232, 232);
      ctx.strokeStyle = accent; ctx.lineCap = 'butt';
      const per = 232 * 4;
      ctx.setLineDash([per * E.inOut(seg(v, 0.3, 1.1)), per]);
      ctx.strokeRect(-116, -116, 232, 232); ctx.setLineDash([]);
      avatar(ctx, 0, 0, 100);
      ctx.restore();
    }
    // name
    const ne = E.out(seg(v, 0.65, 0.6));
    txt(ctx, rep.player, 0, -265 + 40 * (1 - ne), { size: 84, weight: 700, align: 'center', alpha: ne, maxW: 880 });
    const sub = [];
    if (data.user?.globalRank) sub.push(`#${fmt(data.user.globalRank)}`);
    if (data.user?.country) sub.push(data.user.country);
    if (data.user?.pp) sub.push(`${fmt(Math.round(data.user.pp))}pp`);
    txt(ctx, sub.length ? sub.join('  ·  ') : 'osu!standard', 0, -205 + 30 * (1 - ne), { size: 34, weight: 500, align: 'center', color: 'rgba(233,230,221,0.7)', alpha: ne });
    // mods
    if (modPills.length) {
      const mp = E.out(seg(v, 0.95, 0.5));
      ctx.font = `700 28px ${FONT}`;
      const widths = modPills.map((m) => ctx.measureText(m).width + 44);
      const tw = widths.reduce((a, b) => a + b, 0) + (modPills.length - 1) * 12;
      let x = -tw / 2;
      modPills.forEach((m, i) => { pill(ctx, x, -150 + 20 * (1 - mp), m, { bg: rgb([255, 255, 255], 0.16), alpha: mp }); x += widths[i] + 12; });
    }

    // map card
    const ce = E.out(seg(v, 1.15, 0.7));
    ctx.save(); ctx.translate(0, 90 * (1 - ce)); ctx.globalAlpha *= ce;
    ctx.fillStyle = 'rgba(0,0,0,0.55)'; rr(ctx, -450, -60, 900, 400, 36); ctx.fill();
    ctx.strokeStyle = 'rgba(233,230,221,0.1)'; ctx.lineWidth = 2; rr(ctx, -450, -60, 900, 400, 36); ctx.stroke();
    const m = bm.meta;
    txt(ctx, m.titleUnicode || m.title, 0, 30, { size: 60, weight: 700, align: 'center', maxW: 820 });
    txt(ctx, m.artistUnicode || m.artist, 0, 88, { size: 36, weight: 500, align: 'center', color: 'rgba(233,230,221,0.75)', maxW: 820 });
    const sr = data.stars * E.out(seg(v, 1.6, 1.0));
    const scol = starColor(data.stars);
    const starLabel = `\u2605 ${sr.toFixed(2)}`;
    ctx.font = `700 30px ${FONT}`;
    const vLabel = `[${m.version}]`;
    const vw2 = Math.min(560, ctx.measureText(vLabel).width + 52);
    const sw2 = ctx.measureText('\u2605 10.00').width + 52;
    const gx = -(vw2 + sw2 + 16) / 2;
    pill(ctx, gx, 118, vLabel, { size: 30, h: 56, padX: 26 });
    pill(ctx, gx + vw2 + 16, 118, starLabel, { size: 30, h: 56, padX: 26, bg: scol, color: starText(data.stars) });
    txt(ctx, `mapped by ${m.creator}`, 0, 232, { size: 30, weight: 500, align: 'center', color: 'rgba(233,230,221,0.6)' });
    ctx.restore();

    // stat bars (outside card, grid of 2x2)
    const bars2 = [['CS', bm.eff.cs], ['AR', bm.eff.ar], ['OD', bm.eff.od], ['HP', bm.eff.hp]];
    bars2.forEach(([k, val], i) => {
      const be = E.out(seg(v, 1.9 + i * 0.12, 0.6));
      const col = i % 2, row = (i / 2) | 0;
      const x = -450 + col * 465, y = 400 + row * 64 + 24 * (1 - be);
      ctx.save(); ctx.globalAlpha *= be;
      txt(ctx, k, x, y + 30, { size: 28, weight: 700, color: 'rgba(233,230,221,0.7)' });
      ctx.fillStyle = 'rgba(233,230,221,0.14)'; rr(ctx, x + 62, y + 10, 290, 14, 7); ctx.fill();
      ctx.fillStyle = accent; rr(ctx, x + 62, y + 10, Math.max(14, 290 * clamp(val / 10) * be), 14, 7); ctx.fill();
      txt(ctx, val.toFixed(1), x + 435, y + 30, { size: 28, weight: 700, align: 'right' });
      ctx.restore();
    });

    // result chips
    const chips = [
      ['PP', `${fmt(Math.round(finalPP * E.out(seg(v, 2.6, 1.0))))}`],
      ['ACC', `${(rep_acc * 100 * E.out(seg(v, 2.7, 1.0))).toFixed(2)}%`],
      ['COMBO', `${fmt(Math.round(rep.maxCombo * E.out(seg(v, 2.8, 1.0))))}x`],
    ];
    chips.forEach(([k, val], i) => {
      const ke = E.back(seg(v, 2.45 + i * 0.15, 0.55));
      ctx.save(); ctx.translate(-450 + 150 + i * 300, 585); ctx.scale(ke, ke);
      ctx.fillStyle = 'rgba(233,230,221,0.1)'; rr(ctx, -140, -62, 280, 124, 28); ctx.fill();
      txt(ctx, k, 0, -20, { size: 24, weight: 600, align: 'center', color: 'rgba(233,230,221,0.6)' });
      txt(ctx, val, 0, 38, { size: 54, weight: 700, align: 'center', color: i === 0 ? accent : '#E9E6DD', maxW: 250 });
      ctx.restore();
    });
    ctx.restore();
  }

  // a failed replay's header counts can disagree with what we show live, so the end screen uses the simulated counts
  const cutEv = cutT != null ? events[lastEv(cutT)] : null;
  const fin = cutT != null ? { ...rep, n300: cutEv?.n300 ?? 0, n100: cutEv?.n100 ?? 0, n50: cutEv?.n50 ?? 0, nMiss: cutEv?.nMiss ?? 0, maxCombo: cutEv?.maxCombo ?? 0 } : rep;
  const outroPP = cutT != null ? (cutEv?.pp ?? 0) : finalPP;
  const rep_acc = (300 * fin.n300 + 100 * fin.n100 + 50 * fin.n50) / (300 * Math.max(1, fin.n300 + fin.n100 + fin.n50 + fin.nMiss));

  // ---------------------------------------------------------------- GAMEPLAY
  // map colours win; otherwise the skin's combo colours; otherwise the defaults
  const BRAND = [[245, 114, 81], [2, 116, 189], [196, 173, 157], [233, 230, 221]];
  const palette = opts.brandCircles ? BRAND : !bm.customPalette && skinArt?.comboColors?.length ? skinArt.comboColors : bm.palette;
  const comboCol = (o) => palette[o.comboIdx % palette.length];

  function drawCircleBody(ctx, x, y, col, alpha, scale, o, showNum = true) {
    alpha *= CIRCLE_OPACITY;
    if (skinArt && skinArt.circle(ctx, x, y, col, alpha, scale, o.comboNum, showNum, o.kind === 'slider')) return;
    ctx.save();
    ctx.globalAlpha *= alpha;
    ctx.translate(x, y); ctx.scale(scale, scale);
    const g = ctx.createRadialGradient(0, 0, R * 0.1, 0, 0, R);
    g.addColorStop(0, rgb(col.map((c) => Math.round(c * 0.45 + 40)), 0.95));
    g.addColorStop(1, rgb(col.map((c) => Math.min(255, Math.round(c * 0.9 + 25))), 0.95));
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(0, 0, R - 2, 0, Math.PI * 2); ctx.fill();
    ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(233,230,221,0.95)'; ctx.stroke();
    if (showNum) txt(ctx, String(o.comboNum), 0, R * 0.3, { size: R * 0.86, weight: 700, align: 'center' });
    ctx.restore();
  }

  function drawApproach(ctx, x, y, col, o, m, alpha) {
    const p = clamp((m - (o.t - pre)) / pre);
    if (p >= 1) return;
    if (skinArt && skinArt.approach(ctx, x, y, col, p, alpha)) return;
    const s = 1 + 3 * (1 - p);
    ctx.save(); ctx.globalAlpha *= alpha * 0.9;
    ctx.strokeStyle = rgb(col.map((c) => Math.min(255, c + 60))); ctx.lineWidth = 3.5;
    ctx.beginPath(); ctx.arc(x, y, (R - 2) * s, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
  }

  function drawObject(ctx, o, m) {
    const f = info[o.i];
    const col = comboCol(o);
    const appear = o.t - pre;
    if (m < appear) return;
    let alpha = clamp((m - appear) / fadeIn);
    if (hd && o.kind === 'circle') alpha *= 1 - clamp((m - (appear + fadeIn)) / (pre * 0.35));
    if (o.kind === 'circle') {
      const resolveT = f.resolveT ?? o.t + w50;
      if (m > resolveT) {
        const k = clamp((m - resolveT) / 200);
        if (k >= 1) return;
        if (f.hit) drawCircleBody(ctx, o.x, o.y, col, alpha * (1 - k), 1 + 0.35 * E.out(k), o);
        else drawCircleBody(ctx, o.x, o.y, col, alpha * (1 - k), 1, o);
        return;
      }
      drawCircleBody(ctx, o.x, o.y, col, alpha, 1, o);
      if (!hd) drawApproach(ctx, o.x, o.y, col, o, m, alpha);
    } else if (o.kind === 'slider') {
      const sl = o.slider;
      const endV = f.resolveT ?? o.endT;
      const fadeOut = m > Math.max(o.endT, endV) ? clamp((m - Math.max(o.endT, endV)) / 220) : 0;
      if (fadeOut >= 1) return;
      const a = alpha * (1 - fadeOut);
      const pts = sl.geom.pts;
      ctx.save(); ctx.globalAlpha *= a * SLIDER_OPACITY;
      ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      ctx.lineWidth = (R - 2) * 2; ctx.strokeStyle = skinArt?.sliderBorder ? rgb(skinArt.sliderBorder, 0.95) : 'rgba(233,230,221,0.92)'; ctx.stroke();
      ctx.lineWidth = (R - 2) * 2 - 8; ctx.strokeStyle = skinArt?.sliderTrack ? rgb(skinArt.sliderTrack, 0.96) : rgb(col.map((c) => Math.round(c * 0.28 + 14)), 0.96); ctx.stroke();
      ctx.restore();
      // ticks
      const e = clamp(m - o.t, 0, sl.dur);
      const spanIdx = Math.min(sl.slides - 1, Math.floor(e / sl.spanDur));
      const local = (e - spanIdx * sl.spanDur) / sl.spanDur;
      ctx.save(); ctx.globalAlpha *= a * SLIDER_OPACITY * 0.9; ctx.fillStyle = 'rgba(233,230,221,0.9)';
      if (m < o.endT) for (const t of sl.ticks) {
        const passed = m >= o.t && (spanIdx % 2 === 0 ? t <= local : t >= 1 - local);
        if (passed) continue;
        const p = sliderPos(sl, t);
        if (skinArt && skinArt.tick(ctx, p[0], p[1])) continue;
        ctx.beginPath(); ctx.arc(p[0], p[1], 4.5, 0, Math.PI * 2); ctx.fill();
      }
      ctx.restore();
      // reverse arrows
      if (sl.slides > 1 && m < o.endT) {
        const endPt = sliderPos(sl, 1), prevPt = sliderPos(sl, 0.96);
        const ang = Math.atan2(prevPt[1] - endPt[1], prevPt[0] - endPt[0]);
        if (skinArt && skinArt.reverseArrow(ctx, endPt[0], endPt[1], ang, a * SLIDER_OPACITY)) { /* drawn from the skin */ } else {
        ctx.save(); ctx.globalAlpha *= a * SLIDER_OPACITY; ctx.translate(endPt[0], endPt[1]); ctx.rotate(ang);
        ctx.fillStyle = 'rgba(233,230,221,0.95)'; ctx.beginPath(); ctx.moveTo(14, 0); ctx.lineTo(-9, -11); ctx.lineTo(-9, 11); ctx.closePath(); ctx.fill();
        ctx.restore(); }
      }
      if (skinArt && m < o.endT) { const ep = sliderPos(sl, sl.slides % 2 ? 1 : 0); skinArt.sliderEnd(ctx, ep[0], ep[1], col, a * SLIDER_OPACITY); }
      // head
      const headDone = f.headT ?? f.headMissT;
      if (m < o.t || (headDone === undefined && m < o.t + 120) || (headDone !== undefined && m <= headDone + 0)) {
        drawCircleBody(ctx, o.x, o.y, col, a, 1, o);
        if (!hd) drawApproach(ctx, o.x, o.y, col, o, m, a);
      } else if (m < o.endT && o.t > 0) {
        // keep head visible as a dim marker only before the ball leaves
      }
      // ball + follow circle
      if (m >= o.t && m <= o.endT) {
        const b = sliderBallAt(o, m);
        if (!(skinArt && skinArt.sliderBall(ctx, b[0], b[1], col))) {
        ctx.save();
        ctx.globalAlpha *= 0.85; ctx.strokeStyle = 'rgba(233,230,221,0.9)'; ctx.lineWidth = 4;
        ctx.fillStyle = 'rgba(233,230,221,0.12)';
        ctx.beginPath(); ctx.arc(b[0], b[1], R * 2.0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.globalAlpha = 1; ctx.fillStyle = rgb(col.map((c) => Math.min(255, c + 70)));
        ctx.beginPath(); ctx.arc(b[0], b[1], R * 0.82, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
        }
      }
    } else if (o.kind === 'spinner') {
      if (m > o.endT + 150) return;
      const p = clamp((m - o.t) / Math.max(1, o.endT - o.t));
      ctx.save(); ctx.globalAlpha *= alpha;
      ctx.strokeStyle = 'rgba(233,230,221,0.85)'; ctx.lineWidth = 6;
      ctx.beginPath(); ctx.arc(256, 192, 150 * (1 - p * 0.85), 0, Math.PI * 2); ctx.stroke();
      ctx.strokeStyle = accent; ctx.lineWidth = 8;
      ctx.beginPath(); ctx.arc(256, 192, 160, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * p); ctx.stroke();
      txt(ctx, 'SPIN', 256, 204, { size: 40, weight: 700, align: 'center' });
      ctx.restore();
    }
  }

  function drawCursor(ctx, m) {
    for (let i = 14; i >= 1; i--) {
      const p = cursorAt(frames, m - i * 10);
      if (skinArt && skinArt.trail(ctx, p[0], p[1], (1 - i / 15) * 0.6)) continue;
      ctx.globalAlpha = (1 - i / 15) * 0.35;
      ctx.fillStyle = '#E9E6DD';
      ctx.beginPath(); ctx.arc(p[0], p[1], 9 * (1 - i / 22), 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalAlpha = 1;
    const p = cursorAt(frames, m);
    let lo = 0, hi = frames.length - 1, a = 0;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (frames[mid].t <= m) { a = mid; lo = mid + 1; } else hi = mid - 1; }
    const down = frames[a] && (frames[a].k & 15) !== 0;
    if (skinArt && skinArt.cursor(ctx, p[0], p[1], down)) return;
    ctx.save();
    ctx.shadowColor = down ? accent : 'rgba(233,230,221,0.8)'; ctx.shadowBlur = down ? 26 : 12;
    ctx.fillStyle = down ? '#E9E6DD' : 'rgba(233,230,221,0.9)';
    ctx.beginPath(); ctx.arc(p[0], p[1], down ? 11 : 9, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }

  function drawPopups(ctx, m) {
    const i1 = lastEv(m);
    for (let i = i1; i >= 0 && m - events[i].t < 600; i--) {
      const e = events[i];
      if (!(e.kind === 'circle' || e.kind === 'slider' || e.kind === 'spinner')) continue;
      if (e.j === 300) continue;
      const o = objs[e.obj];
      const age = (m - e.t) / 600;
      const pos = o.kind === 'slider' ? sliderPos(o.slider, o.slider.slides % 2 ? 1 : 0) : [o.x, o.y];
      if (skinArt && skinArt.popup(ctx, e.j, pos[0], pos[1] - 10 - 14 * E.out(age), 1 - E.in(age), m - e.t)) continue;
      const label = e.j === 0 ? '✕' : String(e.j);
      const colr = e.j === 0 ? '#F57251' : e.j === 100 ? '#E9E6DD' : '#C4AD9D';
      ctx.save(); ctx.globalAlpha = 1 - E.in(age);
      txt(ctx, label, pos[0], pos[1] - 26 - 16 * E.out(age) + 12, { size: e.j === 0 ? 44 : 30, weight: 700, color: colr, align: 'center' });
      ctx.restore();
    }
  }

  function playfield(ctx, m, alpha) {
    ctx.save();
    ctx.globalAlpha *= alpha;
    // panel
    ctx.fillStyle = 'rgba(0,0,0,0.5)'; ctx.fillRect(panel.x, panel.y, panel.w, panel.h);
    ctx.strokeStyle = 'rgba(233,230,221,0.16)'; ctx.lineWidth = 2; ctx.strokeRect(panel.x, panel.y, panel.w, panel.h);
    ctx.save();
    ctx.beginPath(); ctx.rect(panel.x, panel.y, panel.w, panel.h); ctx.clip();
    ctx.translate(L.pf.x, L.pf.y); ctx.scale(L.pf.s, L.pf.s);
    const hi = firstIdxAfter(m + pre);
    const lo = Math.max(0, firstIdxAfter(m - maxDur - 400) - 1);
    for (let k = Math.min(hi, objs.length - 1); k >= lo; k--) drawObject(ctx, objs[k], m);
    drawPopups(ctx, m);
    drawCursor(ctx, m);
    ctx.restore();
    ctx.restore();
  }

  function errorBar(ctx, m, cx, y, width, alpha) {
    // like the in-game bar: stacked hit windows as thin bands, thin vertical ticks, a centre marker
    ctx.save(); ctx.globalAlpha *= alpha;
    const half = width / 2;
    const bands = [[w.w50, 'rgba(196,173,157,0.75)', 14], [w.w100, 'rgba(233,230,221,0.8)', 10], [w.w300, '#0274BD', 6]];
    for (const [win, col, h] of bands) {
      const bw = (win / w.w50) * half;
      ctx.fillStyle = col; ctx.fillRect(cx - bw, y - h / 2, bw * 2, h);
    }
    const i1 = lastHe(m);
    for (let i = i1; i >= 0 && m - he[i].t < 5000; i--) {
      const age = (m - he[i].t) / 5000;
      const ae = Math.abs(he[i].err);
      ctx.globalAlpha = alpha * (1 - E.in(age));
      ctx.fillStyle = ae <= w.w300 ? '#4aa8e8' : ae <= w.w100 ? '#E9E6DD' : '#F57251';
      const x = cx + clamp(he[i].err / w.w50, -1.15, 1.15) * half;
      ctx.fillRect(x - 1.5, y - 22, 3, 44);
    }
    ctx.globalAlpha = alpha; ctx.fillStyle = '#E9E6DD'; ctx.fillRect(cx - 2, y - 30, 4, 60);
    ctx.restore();
  }

  function hud(ctx, m, v, alpha) {
    const ei = lastEv(m);
    const e = ei >= 0 ? events[ei] : null;
    const pe = ei > 0 ? events[ei - 1] : null;
    const smooth = e ? E.out(clamp((m - e.t) / 260)) : 1;
    const pp = e ? lerp(pe ? pe.pp : 0, e.pp, smooth) : 0;
    const acc = e ? lerp(pe ? pe.acc : 1, e.acc, smooth) : 1;
    const combo = e ? e.combo : 0;
    const popAge = e ? (m - e.t) / 1000 / (1 / 1) : 9;
    const pop = 1 + 0.16 * Math.max(0, 1 - popAge / 0.14);
    const nMiss = e ? e.nMiss : 0;
    const missFlash = e && (e.kind === 'sliderBreak' || (e.j === 0 && e.kind !== 'sliderTick')) ? clamp(1 - (m - e.t) / 450) : 0;
    const hi = lastHe(m);
    const ur = hi >= 0 ? urCum[hi] : 0;
    ctx.save(); ctx.globalAlpha *= alpha;

    const sq = format === 'square';
    // player card
    const ax = sq ? 88 : 120, ay = sq ? 100 : 130, ar = sq ? 48 : 62;
    ctx.save(); ctx.strokeStyle = accent; ctx.lineWidth = 4; ctx.strokeRect(ax - ar - 6, ay - ar - 6, (ar + 6) * 2, (ar + 6) * 2); ctx.restore();
    avatar(ctx, ax, ay, ar);
    txt(ctx, rep.player, ax + ar + 26, ay - 4, { size: sq ? 40 : 50, weight: 700, maxW: sq ? 330 : 560 });
    const subline = data.user?.globalRank ? `#${fmt(data.user.globalRank)}${data.user.country ? '  ·  ' + data.user.country : ''}` : 'osu!standard';
    txt(ctx, subline, ax + ar + 26, ay + (sq ? 34 : 42), { size: sq ? 26 : 30, weight: 500, color: 'rgba(233,230,221,0.65)' });
    // map line
    const mtitle = bm.meta.titleUnicode;
    const msub = `${bm.meta.artistUnicode}  \u00b7  [${bm.meta.version}]` + (modPills.length ? `  \u00b7  ${modPills.join('')}` : '');
    const starCol = starText(data.stars);
    if (!sq) {
      txt(ctx, mtitle, 60, 268, { size: 56, weight: 700, color: '#E9E6DD', maxW: 960 });
      txt(ctx, msub, 60, 316, { size: 32, weight: 500, color: 'rgba(233,230,221,0.7)', maxW: 960 });
      pill(ctx, W - 60, 104, `\u2605 ${data.stars.toFixed(2)}`, { size: 30, h: 56, align: 'right', bg: starColor(data.stars), color: starCol });
    } else {
      txt(ctx, mtitle, 60, 200, { size: 44, weight: 700, color: '#E9E6DD', maxW: 780 });
      txt(ctx, msub, 60, 238, { size: 26, weight: 500, color: 'rgba(233,230,221,0.7)', maxW: 780 });
      pill(ctx, W - 60, 168, `\u2605 ${data.stars.toFixed(2)}`, { size: 26, h: 46, align: 'right', bg: starColor(data.stars), color: starCol });
    }
    // pp counter
    const ppStr = fmt(Math.round(pp));
    const ppLabel = data.ppValueSource === 'osu! API' ? 'pp' : 'pp est.';
    if (!sq) {
      txt(ctx, ppStr, W / 2 - 30, 520, { size: 200, weight: 700, align: 'center', color: '#E9E6DD' });
      txt(ctx, ppLabel, W / 2 + ctx.measureText(ppStr).width / 2 - 10, 520, { size: ppLabel === 'pp' ? 56 : 38, weight: 600, align: 'left', color: accent });
      // stat row
      const row = (x, label, val, col = '#E9E6DD') => {
        txt(ctx, label, x, 590, { size: 22, weight: 600, align: 'center', color: 'rgba(233,230,221,0.55)', ls: 4 });
        txt(ctx, val, x, 646, { size: 52, weight: 700, align: 'center', color: col });
      };
      row(200, 'ACCURACY', `${(acc * 100).toFixed(2)}%`);
      row(540, 'UR', ur ? ur.toFixed(1) : '—');
      const mc = missFlash > 0 ? `rgb(${Math.round(233 + 12 * missFlash)},${Math.round(230 - 116 * missFlash)},${Math.round(221 - 140 * missFlash)})` : '#E9E6DD';
      row(880, 'MISSES', String(nMiss), nMiss > 0 ? '#F57251' : mc);
    } else {
      txt(ctx, ppStr, W - 150, 140, { size: 110, weight: 700, align: 'right' });
      txt(ctx, ppLabel, W - 140, 140, { size: ppLabel === 'pp' ? 40 : 28, weight: 600, align: 'left', color: accent });
    }

    // bottom area: just the hit error bar (judgement counts are not shown; misses are in the top stats)
    const by = sq ? 895 : panel.y + panel.h + 64;
    errorBar(ctx, m, W / 2, by, sq ? 700 : 800, 1);
    txt(ctx, 'HIT ERROR', W / 2, by + (sq ? 58 : 66), { size: sq ? 18 : 20, weight: 600, align: 'center', color: 'rgba(233,230,221,0.45)', ls: 4 });
    // combo: inside the playfield, bottom-left, like the game
    ctx.save();
    const cs = sq ? 92 : 132;
    ctx.translate(panel.x + 26, panel.y + panel.h - 26);
    ctx.scale(pop, pop);
    ctx.shadowColor = 'rgba(0,0,0,0.8)'; ctx.shadowBlur = 14;
    txt(ctx, `${fmt(combo)}x`, 0, 0, { size: cs, weight: 700, color: missFlash > 0 ? '#F57251' : '#E9E6DD' });
    ctx.restore();
    // key overlay (bottom-right of the playfield): one line per key that drops when pressed and springs back
    if (opts.keysOverlay) {
      let lo = 0, hi = frames.length - 1, fi = -1;
      while (lo <= hi) { const mid = (lo + hi) >> 1; if (frames[mid].t <= m) { fi = mid; lo = mid + 1; } else hi = mid - 1; }
      const shown = KEYS.map((_, j) => j).filter((j) => keysUsed[j]);
      const bw = sq ? 72 : 104, gap = sq ? 14 : 20, travel = sq ? 12 : 18, th = sq ? 6 : 8;
      const totalW = shown.length * bw + (shown.length - 1) * gap;
      const kx0 = panel.x + panel.w - 28 - totalW;
      const restY = panel.y + panel.h - 30 - travel - th;   // top of the line at rest
      ctx.save();
      shown.forEach((j, n) => {
        const fn = KEYS[j][1];
        const x = kx0 + n * (bw + gap);
        const down = fi >= 0 && !!fn(frames[fi].k | 0);
        // when did the key last change state? (looks back a short way only)
        let tt = null;
        for (let i = fi; i >= 0 && frames[i].t > m - 400; i--) {
          if (!!fn(frames[i].k | 0) !== down) { tt = frames[i + 1].t; break; }
        }
        const since = tt == null ? Infinity : m - tt;
        let depth = down ? 1 : 0;
        if (down && since < 50) depth = E.out(since / 50);                 // quick drop
        else if (!down && tt != null && since < 140) depth = 1 - E.out(since / 140); // softer return
        const cnt = fi >= 0 ? keyCounts[j][fi] : 0;
        // label + count above the line
        txt(ctx, KEYS[j][0], x + bw / 2, restY - (sq ? 30 : 44), { size: sq ? 18 : 24, weight: 700, align: 'center', color: down ? accent : 'rgba(233,230,221,0.6)', ls: 3 });
        txt(ctx, String(cnt), x + bw / 2, restY - (sq ? 8 : 12), { size: sq ? 22 : 30, weight: 700, align: 'center', color: '#E9E6DD' });
        // faint rail showing the travel, then the line itself
        ctx.fillStyle = 'rgba(233,230,221,0.16)'; ctx.fillRect(x, restY + travel + th, bw, 2);
        ctx.fillStyle = down ? accent : '#E9E6DD';
        ctx.globalAlpha = down ? 1 : 0.85;
        ctx.fillRect(x, restY + depth * travel, bw, th);
        ctx.globalAlpha = 1;
      });
      ctx.restore();
    }
    // progress bar
    const pr = clamp((m - startT) / (endT - startT));
    const pbY = sq ? H - 14 : H - 56;
    ctx.fillStyle = 'rgba(233,230,221,0.14)'; ctx.fillRect(60, pbY, W - 120, 4);
    ctx.fillStyle = accent; ctx.fillRect(60, pbY, Math.max(4, (W - 120) * pr), 4);
    ctx.restore();
  }

  // ---------------------------------------------------------------- OUTRO
  function drawOutro(ctx, v) {
    const t0 = INTRO + playDur;
    const a = E.out(seg(v, t0, 0.6));
    if (a <= 0) return;
    ctx.save();
    ctx.fillStyle = `rgba(0,0,0,${0.72 * a})`; ctx.fillRect(0, 0, W, H);
    ctx.translate(W / 2, H / 2); ctx.scale(L.introK, L.introK);
    const rk = failT != null && !clipped ? 'F' : rankOf({ ...fin, mods: rep.mods });
    const rs = E.back(seg(v, t0 + 0.15, 0.7));
    ctx.save(); ctx.translate(0, -420); ctx.scale(rs, rs);
    ctx.shadowColor = RANK_COLORS[rk]; ctx.shadowBlur = 60;
    txt(ctx, rk, 0, 90, { size: 300, weight: 700, align: 'center', color: RANK_COLORS[rk] });
    ctx.restore();
    const pe = E.out(seg(v, t0 + 0.5, 1.2));
    ctx.globalAlpha = a;
    txt(ctx, `${data.ppValueSource === 'osu! API' ? '' : '~'}${fmt(Math.round(outroPP * pe))}pp`, 0, -150, { size: 150, weight: 700, align: 'center' });
    txt(ctx, `${rep.player}  ·  ${bm.meta.title} [${bm.meta.version}]`, 0, -80, { size: 32, weight: 500, align: 'center', color: 'rgba(233,230,221,0.7)', maxW: 860 });
    const urFinal = (cutT != null ? urCum[lastHe(cutT)] : urCum.at(-1)) || 0;
    const stats = [
      ['ACCURACY', `${(rep_acc * 100).toFixed(2)}%`],
      ['COMBO', `${fmt(fin.maxCombo)}x / ${fmt(data.maxComboMap)}x`],
      ['UR', urFinal.toFixed(1)],
      ['SCORE', clipped ? '\u2014' : fmt(rep.score)],
    ];
    stats.forEach(([k, val], i) => {
      const se = E.out(seg(v, t0 + 0.8 + i * 0.12, 0.5));
      const col = i % 2, row = (i / 2) | 0;
      const x = -225 + col * 450, y = 10 + row * 130 + 20 * (1 - se);
      ctx.globalAlpha = a * se;
      txt(ctx, k, x, y, { size: 24, weight: 600, align: 'center', color: 'rgba(233,230,221,0.55)' });
      txt(ctx, val, x, y + 56, { size: 50, weight: 700, align: 'center', maxW: 420 });
    });
    const cs = [['300', fin.n300, '#0274BD'], ['100', fin.n100, '#E9E6DD'], ['50', fin.n50, '#C4AD9D'], ['✕', fin.nMiss, '#F57251']];
    cs.forEach(([k, n, c], i) => {
      const se = E.out(seg(v, t0 + 1.2 + i * 0.1, 0.5));
      ctx.globalAlpha = a * se;
      const x = -330 + i * 220;
      txt(ctx, k, x, 330, { size: 30, weight: 700, align: 'center', color: c });
      txt(ctx, fmt(n), x, 395, { size: 58, weight: 700, align: 'center' });
    });
    ctx.restore();
  }

  function draw(ctx, v, scale = 1) {
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, W, H);
    const m = mapTime(v);
    // background with slow zoom during intro
    const bgc = background();
    const z = 1 + 0.08 * (1 - clamp(v / Math.max(INTRO, 1)));
    ctx.save();
    ctx.translate(W / 2, H / 2); ctx.scale(z, z); ctx.translate(-W / 2, -H / 2);
    ctx.globalAlpha = INTRO > 0 ? E.out(seg(v, 0, 0.5)) : 1;
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bgc, 0, 0);
    ctx.restore();
    ctx.globalAlpha = 1;
    const inOutro = v >= INTRO + playDur;
    const playAlpha = INTRO > 0 ? E.out(seg(v, INTRO - 0.45, 0.45)) : 1;
    if (playAlpha > 0) {
      const oa = OUTRO > 0 ? seg(v, INTRO + playDur, 0.5) : 0;
      const pa = playAlpha * (1 - 0.9 * oa);
      const pop = INTRO > 0 ? 0.94 + 0.06 * E.out(seg(v, INTRO - 0.45, 0.6)) : 1;
      ctx.save();
      ctx.translate(W / 2, H / 2); ctx.scale(pop, pop); ctx.translate(-W / 2, -H / 2);
      playfield(ctx, m, pa);
      hud(ctx, m, v, pa);
      ctx.restore();
    }
    if (INTRO > 0 && v < INTRO) drawIntro(ctx, v);
    if (OUTRO > 0 && inOutro) drawOutro(ctx, v);
    // transition flash
    if (INTRO > 0 && v > INTRO - 0.2 && v < INTRO + 0.2) {
      ctx.globalAlpha = 0.25 * (1 - Math.abs(v - INTRO) / 0.2);
      ctx.fillStyle = '#E9E6DD'; ctx.fillRect(0, 0, W, H); ctx.globalAlpha = 1;
    }
  }

  return { W, H, INTRO, OUTRO, total, playDur, startT, endT, rate, draw, mapTime, bm };
}
