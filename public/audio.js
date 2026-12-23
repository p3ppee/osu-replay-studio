import { synthSample, synthIntro, sampleNames, isLoopKind } from '/shared/hitsounds.js';

const norm = (name) => name.toLowerCase().replace(/^.*[\\/]/, '').replace(/\.(wav|ogg|mp3)$/i, '');

/** Sample lookup: beatmap samples -> user's skin files -> built-in synthesized ones. */
export class SampleBank {
  constructor(actx) {
    this.actx = actx;
    this.beatmap = new Map();
    this.skin = new Map();
    this.synth = new Map();
    this.failed = [];
  }

  async add(layer, files) {
    const target = layer === 'skin' ? this.skin : this.beatmap;
    await Promise.all(files.map(async ({ name, data }) => {
      try { target.set(norm(name), await this.actx.decodeAudioData(data.slice(0))); } catch { this.failed.push(name); }
    }));
  }

  get(item) {
    if (item.kind.startsWith('intro')) {
      const key = `${item.kind}-${item.freq || 0}`;
      let b = this.synth.get(key);
      if (!b) {
        const sr = this.actx.sampleRate, arr = synthIntro(item.kind, item.freq || 660, sr);
        b = this.actx.createBuffer(1, arr.length, sr); b.copyToChannel(arr, 0); this.synth.set(key, b);
      }
      return b;
    }
    const names = sampleNames(item);
    for (const layer of [this.beatmap, this.skin]) for (const n of names) { const b = layer.get(n); if (b) return b; }
    const key = `${item.set}-${item.kind}`;
    let b = this.synth.get(key);
    if (!b) {
      const sr = this.actx.sampleRate;
      const arr = synthSample(item.kind, item.set, sr);
      b = this.actx.createBuffer(1, arr.length, sr);
      b.copyToChannel(arr, 0);
      this.synth.set(key, b);
    }
    return b;
  }

  /** How many distinct samples come from the beatmap / skin (for the status line). */
  get counts() { return { beatmap: this.beatmap.size, skin: this.skin.size }; }
}

/** video time (s) of a map time (ms) */
export const videoTime = (r, tMs) => r.INTRO + (tMs - r.startT) / 1000 / r.rate;
/** video time of a schedule item: intro cues carry it directly, hitsounds are in map time */
const itemVT = (r, it) => it.vt ?? videoTime(r, it.t);

function playItem(ctx, dest, bank, item, when, end) {
  const buf = bank.get(item);
  if (!buf) return null;
  const src = ctx.createBufferSource();
  src.buffer = buf;
  const g = ctx.createGain();
  g.gain.value = Math.min(1, item.vol);
  src.connect(g).connect(dest);
  if (isLoopKind(item.kind)) { src.loop = true; src.start(when); if (end != null) src.stop(end); } else src.start(when);
  return src;
}

/** Schedule every hitsound into an (offline) context. */
export function mixHitsounds(ctx, dest, schedule, bank, renderer) {
  for (const it of schedule) {
    const when = itemVT(renderer, it);
    if (when < 0 || when > renderer.total) continue;
    const end = it.loopEnd != null ? Math.min(renderer.total, videoTime(renderer, it.loopEnd) + 0.02) : null;
    playItem(ctx, dest, bank, it, when, end);
  }
}

/** Real-time hitsound player for the preview (lookahead scheduler). */
export function createPreview(actx, dest, schedule, bank, renderer) {
  const items = schedule.map((it) => ({ it, vt: itemVT(renderer, it) })).sort((a, b) => a.vt - b.vt);
  let timer = null, ptr = 0, anchor = null;
  const live = new Set();
  const pump = () => {
    const now = anchor.v0 + (actx.currentTime - anchor.c0);
    const horizon = now + 0.4;
    while (ptr < items.length && items[ptr].vt < horizon) {
      const { it, vt } = items[ptr++];
      if (vt < now - 0.05) continue;
      const when = anchor.c0 + (vt - anchor.v0);
      const end = it.loopEnd != null ? anchor.c0 + (videoTime(renderer, it.loopEnd) - anchor.v0) : null;
      const src = playItem(actx, dest, bank, it, Math.max(when, actx.currentTime), end);
      if (src) { live.add(src); src.onended = () => live.delete(src); }
    }
  };
  return {
    start(v) {
      this.stop();
      anchor = { v0: v, c0: actx.currentTime };
      ptr = items.findIndex((x) => x.vt >= v - 0.05);
      if (ptr < 0) ptr = items.length;
      pump();
      timer = setInterval(pump, 80);
    },
    stop() {
      clearInterval(timer); timer = null;
      for (const s of live) { try { s.stop(); } catch { /* already ended */ } }
      live.clear();
    },
  };
}

/**
 * Where the song sits on the video timeline. With `introMusic` the song is already playing during the intro,
 * continuing seamlessly into gameplay (it starts later in the intro if the map has no lead-in to fill it).
 * Returns { vt0: video time the song starts, off: seconds into the song at that moment }.
 */
export function musicPlan(r, introMusic) {
  if (!introMusic) return { vt0: r.INTRO, off: r.startT / 1000 };
  const lead = r.INTRO * r.rate;                // song seconds that fit in the intro
  const startSong = r.startT / 1000 - lead;
  return startSong >= 0 ? { vt0: 0, off: startSong } : { vt0: -startSong / r.rate, off: 0 };
}

/** Music volume envelope (0..1) as [videoTime, gain] points, linear between them. */
export function musicEnvelope(r, { introFade = true, fadeOut = true } = {}) {
  const plan = musicPlan(r, introFade);
  const pts = [[0, 0]];
  if (introFade) {
    const t1 = r.INTRO, t0 = Math.min(plan.vt0, t1 - 0.5);
    pts.push([t0, 0]);
    for (let i = 1; i <= 12; i++) { const x = i / 12; pts.push([t0 + (t1 - t0) * x, x * x]); }  // slow start, full volume as gameplay begins
  } else {
    pts.push([r.INTRO, 0], [r.INTRO + 0.35, 1]);
  }
  const end = r.total, playEnd = r.INTRO + r.playDur;
  if (fadeOut) {
    const f0 = Math.max(r.INTRO + 1, end - Math.min(5, Math.max(2.5, end - playEnd + 1.5)));
    pts.push([f0, 1]);
    for (let i = 1; i <= 12; i++) { const x = i / 12; pts.push([f0 + (end - f0) * x, Math.pow(1 - x, 1.6)]); }
  } else {
    pts.push([Math.max(r.INTRO + 0.4, playEnd - 0.3), 1], [Math.min(end, playEnd + 1.6), 0]);
  }
  return pts.sort((p, q) => p[0] - q[0]);
}

/** Apply an envelope to an AudioParam: `vNow` is the video time that happens at audio-context time `tNow`. */
export function applyEnvelope(param, pts, vNow, tNow, scale = 1) {
  let g = 0;
  for (let i = 0; i < pts.length; i++) {
    if (pts[i][0] <= vNow) g = pts[i][1];
    if (pts[i][0] > vNow) {
      const [pt, pg] = pts[i - 1] || [vNow, 0];
      g = pt === pts[i][0] ? pg : pg + (pts[i][1] - pg) * ((vNow - pt) / (pts[i][0] - pt));
      break;
    }
  }
  param.cancelScheduledValues(tNow);
  param.setValueAtTime(g * scale, tNow);
  for (const [pt, pg] of pts) if (pt > vNow) param.linearRampToValueAtTime(pg * scale, tNow + (pt - vNow));
}

/** Mix music + hitsounds into one stereo AudioBuffer covering the whole video. */
export async function renderMix(renderer, music, hs, { sampleRate = 48000, musicVol = 0.8, hitVol = 0.7, introFade = true, fadeOut = true } = {}) {
  const ctx = new OfflineAudioContext(2, Math.ceil(renderer.total * sampleRate), sampleRate);
  // master bus: gentle compressor so music + stacked hitsounds never clip, then a final safety scale below
  const master = ctx.createGain();
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -8; comp.knee.value = 6; comp.ratio.value = 10; comp.attack.value = 0.003; comp.release.value = 0.15;
  master.connect(comp).connect(ctx.destination);
  if (music) {
    const plan = musicPlan(renderer, introFade);
    const src = ctx.createBufferSource();
    src.buffer = music;
    src.playbackRate.value = renderer.rate;
    const g = ctx.createGain();
    applyEnvelope(g.gain, musicEnvelope(renderer, { introFade, fadeOut }), 0, 0, musicVol);
    src.connect(g).connect(master);
    src.start(plan.vt0, plan.off);
  }
  if (hs?.schedule?.length) {  // hitsounds + (optionally) intro cues
    const hg = ctx.createGain();
    hg.gain.value = hitVol;
    hg.connect(master);
    mixHitsounds(ctx, hg, hs.schedule, hs.bank, renderer);
  }
  const out = await ctx.startRendering();
  let peak = 0;
  for (let c = 0; c < out.numberOfChannels; c++) { const d = out.getChannelData(c); for (let i = 0; i < d.length; i++) { const a = Math.abs(d[i]); if (a > peak) peak = a; } }
  if (peak > 0.97) { const k = 0.97 / peak; for (let c = 0; c < out.numberOfChannels; c++) { const d = out.getChannelData(c); for (let i = 0; i < d.length; i++) d[i] *= k; } }
  return out;
}

/** 16-bit PCM WAV from an AudioBuffer. */
export function encodeWav(buf) {
  const ch = buf.numberOfChannels, n = buf.length, sr = buf.sampleRate;
  const out = new DataView(new ArrayBuffer(44 + n * ch * 2));
  const w = (o, s) => { for (let i = 0; i < s.length; i++) out.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); out.setUint32(4, 36 + n * ch * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, ch, true);
  out.setUint32(24, sr, true); out.setUint32(28, sr * ch * 2, true); out.setUint16(32, ch * 2, true); out.setUint16(34, 16, true);
  w(36, 'data'); out.setUint32(40, n * ch * 2, true);
  const data = [...Array(ch).keys()].map((c) => buf.getChannelData(c));
  let o = 44;
  for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) { const v = Math.max(-1, Math.min(1, data[c][i])); out.setInt16(o, v < 0 ? v * 0x8000 : v * 0x7fff, true); o += 2; }
  return new Blob([out.buffer], { type: 'audio/wav' });
}
