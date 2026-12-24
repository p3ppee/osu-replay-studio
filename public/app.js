import { createRenderer } from '/render.js';
import { exportMp4 } from '/exporter.js';
import { buildSchedule, introCues } from '/shared/hitsounds.js';
import * as skinstore from '/skinstore.js';
import { loadSkin } from '/skin.js';
import { SampleBank, createPreview, renderMix, encodeWav, musicPlan, musicEnvelope, applyEnvelope } from '/audio.js';

const $ = (id) => document.getElementById(id);
const cv = $('cv'), ctx = cv.getContext('2d');
let PREVIEW_SCALE = 0.5;
const isFull = () => document.fullscreenElement === document.querySelector('.stage');
// preview resolution: small in the page, sharp (up to the real video size) when full screen
function previewScale() {
  if (!renderer) return 0.5;
  if (!isFull()) return 0.5;
  return Math.min(1, ((window.innerHeight - 90) * (window.devicePixelRatio || 1)) / renderer.H, (window.innerWidth * (window.devicePixelRatio || 1)) / renderer.W);
}

let data = null, assets = null, renderer = null, audioBuf = null;
let actx = null, srcNode = null, musicGain = null, hitGain = null, preview = null;
let bank = null, schedule = [];
let currentSkin = null;
let v = 0, playing = false, t0 = 0, v0 = 0;
let exportAbort = null;
let caps = { mux: false };
fetch('/api/capabilities').then((r) => r.json()).then((c) => { caps = c; }).catch(() => {});

const setStatus = (msg, cls = '') => { const s = $('status'); s.textContent = msg; s.className = 'status ' + cls; };
const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const musicVol = () => $('mvol').value / 100;
const hitVol = () => $('hvol').value / 100;

// "1:23", "83", "1:23.5" -> milliseconds of map time, or null when empty/invalid
function parseClip(str) {
  const t = String(str || '').trim(); if (!t) return null;
  const m = t.match(/^(?:(\d+):)?(\d+(?:[.,]\d+)?)$/); if (!m) return NaN;
  return Math.round(((+(m[1] || 0)) * 60 + parseFloat(m[2].replace(',', '.'))) * 1000);
}
const fmtClip = (ms) => { const s = Math.max(0, ms) / 1000; return `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`; };
function opts() {
  const cs = parseClip($('clipS').value), ce = parseClip($('clipE').value);
  return {
    keysOverlay: $('keys').checked,
    brandCircles: $('brand').checked && !currentSkin,
    clipStart: Number.isNaN(cs) ? null : cs, clipEnd: Number.isNaN(ce) ? null : ce,
    format: $('fmt').value, accent: $('acc').value, intro: $('intro').checked, outro: $('outro').checked,
    calibratePP: $('calib').checked, bgBlur: +$('bgblur').value, bgDim: $('bgdim').value / 100,
  };
}

function loadImage(url) {
  return new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = url; });
}

function ensureAudio() {
  if (actx) return;
  actx = new AudioContext();
  musicGain = actx.createGain(); hitGain = actx.createGain();
  musicGain.connect(actx.destination); hitGain.connect(actx.destination);
  musicGain.gain.value = musicVol(); hitGain.gain.value = hitVol();
  bank = new SampleBank(actx);
}

// everything that makes a sound besides the song: hitsounds + the intro cues
function soundItems(r) {
  if (hitVol() <= 0) return [];
  const inClip = schedule.filter((it) => it.t >= r.startT && it.t <= r.endT);
  return [...inClip, ...($('introsnd').checked ? introCues(r.INTRO) : [])];
}

function rebuild() {
  if (!data) return;
  pause();
  renderer = createRenderer(data, assets, opts());
  PREVIEW_SCALE = previewScale();
  cv.width = Math.round(renderer.W * PREVIEW_SCALE);
  cv.height = Math.round(renderer.H * PREVIEW_SCALE);
  v = Math.min(v, renderer.total);
  paint();
  const bad = ['clipS', 'clipE'].some((k) => Number.isNaN(parseClip($(k).value)));
  const cs = renderer.startT, ce = renderer.endT;
  $('clipstat').textContent = bad ? 'Use m:ss, for example 1:05 or 65.' : `Playing ${fmtClip(cs)} to ${fmtClip(ce)} of the map.`;
  const tooLong = renderer.total > 90;
  $('expstat').textContent = `Video length ${mmss(renderer.total)}${tooLong ? '  (Instagram Reels over 90s may be trimmed on some surfaces)' : ''}`;
}

// jump the preview to a moment where circles are on screen, so a skin change is actually visible
function seekToNotes() {
  if (!renderer) return;
  const o = renderer.bm.objects[Math.min(2, renderer.bm.objects.length - 1)];
  if (!o) return;
  v = Math.min(renderer.total, renderer.INTRO + Math.max(0, (o.t - renderer.startT) / 1000 / renderer.rate - 0.12));
  paint();
}

function paint() {
  if (!renderer) return;
  renderer.draw(ctx, v, PREVIEW_SCALE);
  $('scrub').value = String(Math.round((v / renderer.total) * 1000));
  $('time').textContent = `${mmss(v)} / ${mmss(renderer.total)}`;
}

function stopAudio() {
  try { srcNode?.stop(); } catch { /* already stopped */ }
  srcNode = null;
  preview?.stop();
}

function startAudio() {
  stopAudio();
  if (!renderer || !actx) return;
  actx.resume();
  if (audioBuf) {
    const src = actx.createBufferSource();
    src.buffer = audioBuf; src.playbackRate.value = renderer.rate;
    const env = actx.createGain();
    const o = { introFade: $('introfade').checked, fadeOut: $('fadeout').checked };
    applyEnvelope(env.gain, musicEnvelope(renderer, o), v, actx.currentTime);
    src.connect(env).connect(musicGain);
    const plan = musicPlan(renderer, o.introFade);
    if (v < plan.vt0) src.start(actx.currentTime + (plan.vt0 - v), plan.off);
    else if (plan.off + (v - plan.vt0) * renderer.rate < audioBuf.duration) src.start(0, plan.off + (v - plan.vt0) * renderer.rate);
    srcNode = src;
  }
  const items = soundItems(renderer);
  if (items.length) {
    preview = createPreview(actx, hitGain, items, bank, renderer);
    preview.start(v);
  }
}

function tick() {
  if (!playing) return;
  v = v0 + (performance.now() - t0) / 1000;
  if (v >= renderer.total) { v = renderer.total; paint(); pause(); return; }
  paint();
  requestAnimationFrame(tick);
}
function play() {
  if (!renderer) return;
  if (v >= renderer.total - 0.05) v = 0;
  playing = true; t0 = performance.now(); v0 = v;
  $('play').textContent = 'Pause';
  startAudio();
  requestAnimationFrame(tick);
}
function pause() { playing = false; stopAudio(); $('play').textContent = 'Play'; }

$('play').onclick = () => (playing ? pause() : play());
$('scrub').oninput = (e) => {
  if (!renderer) return;
  v = (e.target.value / 1000) * renderer.total;
  if (playing) { t0 = performance.now(); v0 = v; startAudio(); }
  paint();
};
for (const id of ['fmt', 'acc', 'intro', 'outro', 'calib', 'bgblur', 'bgdim', 'clipS', 'clipE', 'brand', 'keys']) $(id).addEventListener('change', rebuild);
// the preview position, expressed as the map time it is showing (clamped to the playable part)
const hereMs = () => { if (!renderer) return null; return Math.round(renderer.mapTime(Math.max(v, renderer.INTRO))); };
$('setS').onclick = () => { const m = hereMs(); if (m == null) return; $('clipS').value = fmtClip(m); rebuild(); };
$('setE').onclick = () => { const m = hereMs(); if (m == null) return; $('clipE').value = fmtClip(m); rebuild(); };
$('introsnd').addEventListener('change', () => { if (playing) startAudio(); });
$('mvol').addEventListener('input', () => { if (musicGain) musicGain.gain.value = musicVol(); });
$('hvol').addEventListener('input', () => { if (hitGain) hitGain.gain.value = hitVol(); });

async function readFiles(fileList) {
  return Promise.all([...fileList].map(async (f) => ({ name: f.name, data: await f.arrayBuffer() })));
}

// ---------------------------------------------------------------- skins
const skinMsg = (m, cls = '') => { $('skinstat').textContent = m; $('skinstat').className = 'sub ' + cls; };
const saveSkinChoice = (id) => { try { localStorage.setItem('osu-skin', id); } catch { /* storage unavailable */ } };
const savedSkinChoice = () => { try { return localStorage.getItem('osu-skin') || ''; } catch { return ''; } };

async function refreshSkins(select) {
  let info = { skins: [], gameDir: null, canDownload: true };
  try { info = await (await fetch('/api/skins')).json(); } catch { /* server unreachable */ }
  let mine = [];
  try { mine = await skinstore.listSkins(); } catch { /* storage unavailable */ }
  info.skins = [...info.skins, ...mine.map((n) => ({ id: `local~${n}`, name: n, source: 'mine' }))];
  const sel = $('skinsel');
  sel.innerHTML = '<option value="">Default (built-in look and sounds)</option>';
  for (const [label, src] of [['Your osu! skins', 'osu! folder'], ['Imported skins', 'imported'], ['My skins (saved in this browser)', 'mine']]) {
    const list = info.skins.filter((s) => s.source === src);
    if (!list.length) continue;
    const g = document.createElement('optgroup'); g.label = label;
    for (const s of list) { const o = document.createElement('option'); o.value = s.id; o.textContent = s.name; g.appendChild(o); }
    sel.appendChild(g);
  }
  $('skinurlbox').classList.toggle('hide', !info.canDownload);
  if (!info.skins.length) skinMsg(info.gameDir ? 'No skins found in your osu! Skins folder yet. Add one below.' : 'No skins yet. Add an .osk file or a skin folder below. It stays in your browser.');
  else if (!select) skinMsg(`${info.skins.length} skin${info.skins.length === 1 ? '' : 's'} available${info.gameDir ? ` (osu! folder: ${info.gameDir})` : ''}`);
  $('skinrm').classList.toggle('hide', !sel.value.startsWith('local~'));
  if (select && info.skins.some((s) => s.id === select)) { sel.value = select; await applySkin(select); }
}

async function applySkin(id) {
  if (!id) {
    currentSkin = null; bank?.skin.clear();
    if (assets) assets.skin = null;
    skinMsg('Using the built-in look and sounds.'); saveSkinChoice(''); rebuild(); seekToNotes(); return;
  }
  skinMsg('Loading skin…');
  try {
    const sk = await loadSkin(id);
    ensureAudio();
    bank.skin.clear(); bank.failed = [];
    const files = await Promise.all(sk.sounds.map(async (n) => ({ name: n, data: await sk.readFile(n) })));
    await bank.add('skin', files);
    currentSkin = sk;
    if (assets) assets.skin = sk;
    const have = Object.values(sk.images).filter(Boolean).length;
    $('skinrep').textContent = `Skin: ${sk.name}\nImages: ${Object.entries(sk.report.images).map(([k, v]) => `${k}=${v}`).join(', ')}\nNumber sprites: ${sk.report.digitsOk ? 'ok' : 'incomplete'}\nRelated files: ${sk.report.files.join(', ')}`;
    skinMsg(`${sk.name}: ${have} images and ${bank.counts.skin} sounds loaded${sk.digits.every(Boolean) ? '' : ' (no number sprites, using the built-in numbers)'}.`, 'ok');
    saveSkinChoice(id); rebuild(); seekToNotes();
    if (playing) startAudio();
  } catch (e) { skinMsg(String(e.message || e), 'err'); }
}

async function importLocal(name, filesMap) {
  skinMsg('Importing skin…');
  const saved = await skinstore.saveSkin(name, filesMap);
  await refreshSkins(`local~${saved}`);
}
$('skinsel').addEventListener('change', () => { $('skinrm').classList.toggle('hide', !$('skinsel').value.startsWith('local~')); applySkin($('skinsel').value); });
$('skinfile').addEventListener('change', async () => {
  const f = $('skinfile').files[0]; if (!f) return;
  try { await importLocal(f.name, skinstore.unzipOsk(await f.arrayBuffer())); } catch (e) { skinMsg(String(e.message || e), 'err'); }
  $('skinfile').value = '';
});
$('skindir').addEventListener('change', async () => {
  const list = [...$('skindir').files]; if (!list.length) return;
  const folder = (list[0].webkitRelativePath || '').split('/')[0] || 'skin';
  try {
    const m = new Map();
    for (const f of list) if (/\.(png|jpe?g|wav|ogg|mp3|ini)$/i.test(f.name) && f.size < 30e6) m.set(f.webkitRelativePath.split('/').slice(1).join('/') || f.name, await f.arrayBuffer());
    await importLocal(folder, m);
  } catch (e) { skinMsg(String(e.message || e), 'err'); }
  $('skindir').value = '';
});
$('skinrm').addEventListener('click', async () => {
  const id = $('skinsel').value; if (!id.startsWith('local~')) return;
  await skinstore.deleteSkin(id.slice(6));
  $('skinsel').value = ''; await refreshSkins(); await applySkin('');
});
$('skinget').addEventListener('click', async () => {
  const url = $('skinurl').value.trim(); if (!url) return;
  $('skinget').disabled = true; skinMsg('Downloading skin…');
  try {
    const r = await fetch('/api/skin/download', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || 'Download failed');
    $('skinurl').value = ''; await refreshSkins(j.id);
  } catch (e) { skinMsg(String(e.message || e), 'err'); }
  $('skinget').disabled = false;
});
refreshSkins(savedSkinChoice());

async function loadSounds(j) {
  ensureAudio();
  audioBuf = null; bank.beatmap.clear();
  const notes = [];
  if (j.hasAudio) {
    try { audioBuf = await actx.decodeAudioData(await (await fetch(`/api/asset/${j.id}/audio`)).arrayBuffer()); }
    catch (e) { notes.push(`Song could not be decoded (${e.message || 'unsupported format'}), the video would have no music.`); }
  } else notes.push('This beatmap package has no song file, the video would have no music.');
  if (j.samples?.length) {
    const files = await Promise.all(j.samples.map(async (n) => ({ name: n, data: await (await fetch(`/api/sample/${j.id}/${encodeURIComponent(n)}`)).arrayBuffer() })));
    await bank.add('beatmap', files);
  }
  return notes;
}

$('go').onclick = async () => {
  const f = $('osr').files[0];
  if (!f) return setStatus('Choose a .osr replay first.', 'err');
  $('go').disabled = true; $('osz').classList.remove('hl');
  setStatus('Parsing replay, fetching the beatmap and simulating the play…');
  try {
    const fd = new FormData();
    fd.append('replay', f);
    if ($('osz').files[0]) fd.append('osz', $('osz').files[0]);
    if ($('uid').value.trim()) fd.append('userId', $('uid').value.trim());
    const r = await fetch('/api/analyze', { method: 'POST', body: fd });
    const j = await r.json();
    if (!r.ok) { if (j.needsOsz) $('osz').classList.add('hl'); throw new Error(j.error || 'Analysis failed'); }
    data = j;
    setStatus('Loading assets and sounds…');
    await document.fonts.load('700 40px Poppins').catch(() => {});
    const bg = j.hasBg ? await loadImage(`/api/asset/${j.id}/bg`) : null;
    const avatar = j.user?.id ? await loadImage(`/api/avatar/${j.user.id}`) : null;
    assets = { bg, avatar, skin: currentSkin, createCanvas: (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h }) };
    const soundNotes = await loadSounds(j);
    v = 0; rebuild();
    schedule = buildSchedule(renderer.bm, j.events);
    $('ctrl').classList.remove('hide'); $('expwrap').classList.remove('hide');
    const s = j.sim, rp = j.replay;
    const diff = [['300', rp.n300, s.n300], ['100', rp.n100, s.n100], ['50', rp.n50, s.n50], ['miss', rp.nMiss, s.nMiss]]
      .filter(([, a, b]) => !j.failTime && a !== b).map(([k, a, b]) => `${k}: replay ${a} vs sim ${b}`);
    const warn = diff.length ? `\nHit simulation differs slightly from the replay (${diff.join(', ')}). Spinners and some slider edge cases are approximated; the final pp is calibrated to the real result.` : '';
    const sounds = `\nSounds: ${audioBuf ? 'song ok' : 'no song'}, ${schedule.length} hitsounds (${bank.counts.beatmap} from the map, rest from your skin or built-in)`;
    const ppMode = j.ppMode === 'stable' ? 'Stable PP (CL)' : 'Lazer PP';
    const ppModeNote = j.ppModeSource === 'osu! API' ? '' : '\nosu! API unavailable: assuming no CL and showing estimated PP.';
    const ppValueNote = j.ppValueSource === 'osu! API' ? ' · API final' : ' · estimated';
    setStatus(`${rp.player} · ${rp.modsList.join('') || 'NM'} · ${j.stars.toFixed(2)}★ · ${Math.round(j.finalPPOfficial ?? j.finalPP)}pp · ${ppMode}${ppValueNote}${sounds}${soundNotes.length ? '\n' + soundNotes.join('\n') : ''}${warn}${ppModeNote}`,
      soundNotes.length || diff.length || ppModeNote ? 'warn' : 'ok');
  } catch (e) {
    setStatus(String(e.message || e), 'err');
  } finally { $('go').disabled = false; }
};

function offerDownload(blob, name, label) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.className = 'dl'; a.href = url; a.download = name; a.textContent = `${label} ${name} (${(blob.size / 1e6).toFixed(1)} MB)`;
  const d = document.createElement('div'); d.appendChild(a);
  $('dl').appendChild(d);
}

async function muxOnServer(video, wav) {
  const fd = new FormData();
  fd.append('video', video, 'video.mp4');
  fd.append('audio', wav, 'audio.wav');
  const r = await fetch('/api/mux', { method: 'POST', body: fd });
  if (!r.ok) { let m = `HTTP ${r.status}`; try { m = (await r.json()).error || m; } catch { /* not json */ } throw new Error(m); }
  return r.blob();
}

$('export').onclick = async () => {
  if (exportAbort) { exportAbort.abort(); return; }
  if (!data) return;
  pause();
  exportAbort = new AbortController();
  $('export').textContent = 'Cancel export';
  $('prog').classList.remove('hide'); $('dl').innerHTML = '';
  const say = (m, cls = '') => { $('expstat').textContent = m; $('expstat').className = 'status ' + cls; };
  try {
    ensureAudio();
    const r = createRenderer(data, assets, opts());
    const items = soundItems(r);
    const useHits = items.length > 0;
    let mixed = null;
    if ((audioBuf && musicVol() > 0) || useHits) {
      say('Mixing audio (music + hitsounds)…');
      mixed = await renderMix(r, audioBuf && musicVol() > 0 ? audioBuf : null, useHits ? { schedule: items, bank } : null, { musicVol: musicVol(), hitVol: hitVol(), introFade: $('introfade').checked, fadeOut: $('fadeout').checked });
    }
    const res = await exportMp4(r, mixed, {
      fps: +$('fps').value, blur: $('blur').value, bitrate: Math.max(+$('br').value, +$('fps').value > 60 ? 20 : 0) * 1_000_000, signal: exportAbort.signal, videoCodecs: window.__videoCodecs,
      onProgress: (p, label) => { $('prog').value = p; say(`${label} ${Math.round(p * 100)}%`); },
    });
    const base = `${data.replay.player}-${r.bm.meta.title}`.replace(/[^\w\-]+/g, '_').slice(0, 80);
    let final = res.blob, audioNote;
    if (res.audioMode === 'aac') audioNote = 'Audio: music + hitsounds included.';
    else if (res.audioMode === 'none') audioNote = 'No audio (music and hitsounds are both off or missing).';
    else {
      const wav = encodeWav(mixed);
      if (caps.mux) {
        say(`This browser cannot encode AAC (${res.audioReason}). Adding the audio with ffmpeg on your computer…`);
        try { final = await muxOnServer(res.blob, wav); audioNote = 'Audio: music + hitsounds added with ffmpeg.'; }
        catch (e) { audioNote = `Audio could not be added automatically (${e.message}). Download the silent video and the audio file separately and combine them in any editor.`; offerDownload(wav, `${base}.wav`, 'Download audio'); }
      } else {
        audioNote = `This browser cannot encode AAC (${res.audioReason}) and ffmpeg is not available on the server, so the video is silent. Download the audio below and combine it in any editor, or run "npm install" again so ffmpeg-static is installed.`;
        offerDownload(wav, `${base}.wav`, 'Download audio');
      }
    }
    offerDownload(final, `${base}.mp4`, 'Download');
    say(`Done. ${audioNote}`, audioNote.startsWith('Audio: ') || audioNote.startsWith('No audio') ? 'ok' : 'warn');
  } catch (e) {
    say(e.name === 'AbortError' ? 'Export cancelled.' : `Export failed: ${e.message || e}`, 'err');
  } finally {
    exportAbort = null; $('export').textContent = 'Export MP4'; $('prog').classList.add('hide');
  }
};

// small hook used by the automated browser test (test/browser.cjs); harmless in normal use
window.__osu = { state: () => ({ data, assets, renderer, schedule, bank, audioBuf }) };

// ---- full screen preview
function sizeCanvas() {
  if (!renderer) return;
  PREVIEW_SCALE = previewScale();
  cv.width = Math.round(renderer.W * PREVIEW_SCALE);
  cv.height = Math.round(renderer.H * PREVIEW_SCALE);
  paint();
}
function toggleFull() {
  const st = document.querySelector('.stage');
  if (!renderer) return;
  if (isFull()) document.exitFullscreen();
  else st.requestFullscreen?.().catch(() => { $('status').textContent = 'Full screen is not available in this browser.'; });
}
$('full').onclick = toggleFull;
cv.addEventListener('dblclick', toggleFull);
document.addEventListener('fullscreenchange', sizeCanvas);
window.addEventListener('resize', () => { if (isFull()) sizeCanvas(); });
document.addEventListener('keydown', (e) => {
  if (!renderer || /INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName || '') && document.activeElement.type !== 'range') return;
  if (e.key === 'f' || e.key === 'F') { e.preventDefault(); toggleFull(); }
  else if (e.key === ' ' && isFull()) { e.preventDefault(); playing ? pause() : play(); }
});
