// Frame-accurate offline export: WebCodecs H.264 (+ AAC when the browser can encode it) -> MP4 via mp4-muxer.
// `mixed` is the finished stereo mix (music + hitsounds) from audio.js renderMix(), or null for a silent video.
// audioMode in the result:
//   'aac'  audio is inside the MP4
//   'mux'  this browser cannot encode AAC: the MP4 is video-only and the caller must add `mixed` (server ffmpeg)
//   'none' no audio requested
import { Muxer, ArrayBufferTarget } from '/vendor/mp4-muxer.mjs';

const AUDIO_SR = 48000;

// Motion blur presets: temporal supersampling. `samples` sub-frames spread over `shutter` of the frame interval.
export const BLUR_PRESETS = { off: { samples: 1, shutter: 0 }, light: { samples: 3, shutter: 0.5 }, medium: { samples: 5, shutter: 0.75 }, strong: { samples: 8, shutter: 1 } };

// Draws output frame i into `ctx`. With samples > 1 the sub-frames are averaged via `scratch` (same size canvas).
export function renderBlurredFrame(renderer, ctx, scratch, i, fps, samples = 1, shutter = 0) {
  if (samples <= 1) { renderer.draw(ctx, i / fps, 1); return; }
  const sctx = scratch.getContext('2d');
  ctx.save(); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
  for (let k = 0; k < samples; k++) {
    const v = Math.max(0, (i + shutter * ((k + 0.5) / samples - 0.5)) / fps);
    renderer.draw(sctx, v, 1);
    if (k === 0) { ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height); ctx.drawImage(scratch, 0, 0); }
    else { ctx.globalAlpha = 1 / (k + 1); ctx.drawImage(scratch, 0, 0); }
  }
  ctx.restore();
}

export async function exportMp4(renderer, mixed, { fps = 60, bitrate = 14_000_000, blur = 'off', onProgress = () => {}, signal, videoCodecs } = {}) {
  if (typeof VideoEncoder === 'undefined') throw new Error('This browser has no WebCodecs (or the page is not on https/localhost). Use Chrome or Edge.');
  const { W, H, total } = renderer;
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  const bp = BLUR_PRESETS[blur] || BLUR_PRESETS.off;
  const scratch = bp.samples > 1 ? Object.assign(document.createElement('canvas'), { width: W, height: H }) : null;

  let vcfg = null, vmux = 'avc';
  const candidates = videoCodecs || [...(fps > 60 ? [['avc1.640034', 'avc'], ['avc1.640033', 'avc']] : []), ['avc1.64002A', 'avc'], ['avc1.640028', 'avc'], ['avc1.4D0028', 'avc'], ['avc1.42E01F', 'avc']];
  for (const [codec, mux] of candidates) {
    const c = { codec, width: W, height: H, bitrate, framerate: fps };
    try { if ((await VideoEncoder.isConfigSupported(c)).supported) { vcfg = c; vmux = mux; break; } } catch { /* next */ }
  }
  if (!vcfg) throw new Error('H.264 encoding is not supported by this browser/GPU.');

  let audioMode = mixed ? 'mux' : 'none', audioReason = '';
  const acfg = { codec: 'mp4a.40.2', sampleRate: AUDIO_SR, numberOfChannels: 2, bitrate: 192000 };
  if (mixed) {
    if (typeof AudioEncoder === 'undefined') audioReason = 'this browser has no AudioEncoder';
    else {
      try { if ((await AudioEncoder.isConfigSupported(acfg)).supported) audioMode = 'aac'; else audioReason = 'this browser cannot encode AAC'; } catch (e) { audioReason = `AAC check failed: ${e.message}`; }
    }
  }

  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: { codec: vmux, width: W, height: H },
    ...(audioMode === 'aac' ? { audio: { codec: 'aac', numberOfChannels: 2, sampleRate: AUDIO_SR } } : {}),
    fastStart: 'in-memory',
    firstTimestampBehavior: 'offset',
  });

  let fatal = null;
  const venc = new VideoEncoder({ output: (c, m) => muxer.addVideoChunk(c, m), error: (e) => { fatal = e; } });
  venc.configure(vcfg);

  const N = Math.ceil(total * fps);
  const t0 = performance.now();
  const share = audioMode === 'aac' ? 0.93 : 1;
  for (let i = 0; i < N; i++) {
    if (signal?.aborted) { venc.close(); throw new DOMException('Export cancelled', 'AbortError'); }
    if (fatal) throw fatal;
    renderBlurredFrame(renderer, ctx, scratch, i, fps, bp.samples, bp.shutter);
    const frame = new VideoFrame(canvas, { timestamp: Math.round((i * 1e6) / fps), duration: Math.round(1e6 / fps) });
    venc.encode(frame, { keyFrame: i % (fps * 2) === 0 });
    frame.close();
    while (venc.encodeQueueSize > 6) await new Promise((r) => venc.addEventListener('dequeue', r, { once: true }));
    if (i % 6 === 0) { { const el = (performance.now() - t0) / 1000, left = i > 12 ? Math.round(el / (i / N) * (1 - i / N)) : 0; onProgress((i / N) * share, 'Rendering frames' + (left ? ` (~${left >= 60 ? Math.ceil(left / 60) + ' min' : left + ' s'} left)` : '')); } await new Promise((r) => setTimeout(r)); }
  }
  await venc.flush();
  venc.close();

  if (audioMode === 'aac') {
    onProgress(0.94, 'Encoding audio');
    const aenc = new AudioEncoder({ output: (c, m) => muxer.addAudioChunk(c, m), error: (e) => { fatal = e; } });
    aenc.configure(acfg);
    const ch0 = mixed.getChannelData(0), ch1 = mixed.numberOfChannels > 1 ? mixed.getChannelData(1) : ch0;
    const CH = 4096;
    for (let off = 0; off < ch0.length; off += CH) {
      const n = Math.min(CH, ch0.length - off);
      const planar = new Float32Array(n * 2);
      planar.set(ch0.subarray(off, off + n), 0);
      planar.set(ch1.subarray(off, off + n), n);
      const ad = new AudioData({ format: 'f32-planar', sampleRate: AUDIO_SR, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round((off / AUDIO_SR) * 1e6), data: planar });
      aenc.encode(ad); ad.close();
      while (aenc.encodeQueueSize > 20) await new Promise((r) => aenc.addEventListener('dequeue', r, { once: true }));
    }
    await aenc.flush(); aenc.close();
  }
  if (fatal) throw fatal;
  muxer.finalize();
  onProgress(1, 'Done');
  return { blob: new Blob([target.buffer], { type: 'video/mp4' }), audioMode, audioReason };
}
