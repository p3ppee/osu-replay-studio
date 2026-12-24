import express from 'express';
import multer from 'multer';
import AdmZip from 'adm-zip';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseOsr } from './lib/osr.js';
import { computePP } from './lib/pp.js';
import { findGameSkinsDir, listSkins, skinDir, manifest as skinManifest, skinFile, saveSkinFiles, saveSkinFromZip, downloadSkin } from './lib/skins.js';
import { parseBeatmap, applyMods, modsToString, clockRate } from './shared/beatmap.js';
import { parseReplayFrames, judgeReplay } from './shared/judge.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Read local credentials from .env without requiring another dependency.
const envFile = path.join(__dirname, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || process.env[m[1]] !== undefined) continue;
    const value = m[2].replace(/^(['"])(.*)\1$/, '$2').replace(/\s+#.*$/, '');
    process.env[m[1]] = value;
  }
}
const PORT = process.env.PORT || 3000;
const app = express();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 250 * 1024 * 1024 } });

// in-memory session store for audio / background / avatar assets
const sessions = new Map();
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of sessions) if (now - v.created > 3 * 3600 * 1000) sessions.delete(k);
}, 600000).unref();

app.use('/shared', express.static(path.join(__dirname, 'shared')));
app.use(express.static(path.join(__dirname, 'public')));

const md5 = (buf) => crypto.createHash('md5').update(buf).digest('hex');

async function fetchWithTimeout(url, opts = {}, ms = 60000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try { return await fetch(url, { ...opts, signal: ctl.signal, headers: { 'User-Agent': 'osu-replay-studio/0.1', ...(opts.headers || {}) } }); }
  finally { clearTimeout(t); }
}

const MD5_LOOKUPS = [
  (h) => `https://catboy.best/api/v2/md5/${h}`,
  (h) => `https://osu.direct/api/v2/md5/${h}`,
];
const OSZ_DOWNLOADS = [
  (id) => `https://catboy.best/d/${id}`,
  (id) => `https://osu.direct/api/d/${id}`,
  (id) => `https://api.nerinyan.moe/d/${id}`,
];

async function lookupSetId(hash) {
  for (const mk of MD5_LOOKUPS) {
    try {
      const r = await fetchWithTimeout(mk(hash), {}, 15000);
      if (!r.ok) continue;
      const j = await r.json();
      const id = j.beatmapset_id ?? j.beatmapset?.id ?? j.set_id;
      if (id) return id;
    } catch { /* try next mirror */ }
  }
  return null;
}

async function downloadOsz(setId) {
  for (const mk of OSZ_DOWNLOADS) {
    try {
      const r = await fetchWithTimeout(mk(setId), { redirect: 'follow' }, 90000);
      if (!r.ok) continue;
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > 1000 && buf[0] === 0x50 && buf[1] === 0x4b) return buf;
    } catch { /* try next mirror */ }
  }
  return null;
}

// optional osu! API v2 (set OSU_CLIENT_ID / OSU_CLIENT_SECRET) for avatar, country and global rank
let tokenCache = { token: null, exp: 0 };
async function osuToken() {
  const id = process.env.OSU_CLIENT_ID, secret = process.env.OSU_CLIENT_SECRET;
  if (!id || !secret) return null;
  if (tokenCache.token && Date.now() < tokenCache.exp) return tokenCache.token;
  const r = await fetchWithTimeout('https://osu.ppy.sh/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ client_id: +id, client_secret: secret, grant_type: 'client_credentials', scope: 'public' }),
  }, 15000);
  if (!r.ok) return null;
  const j = await r.json();
  tokenCache = { token: j.access_token, exp: Date.now() + (j.expires_in - 60) * 1000 };
  return tokenCache.token;
}

async function lookupUser(username, userId) {
  try {
    const tok = await osuToken();
    if (!tok) return userId ? { id: +userId } : null;
    const key = userId ? `${userId}` : encodeURIComponent(username);
    const r = await fetchWithTimeout(`https://osu.ppy.sh/api/v2/users/${key}/osu${userId ? '' : '?key=username'}`, {
      headers: { Authorization: `Bearer ${tok}`, Accept: 'application/json' },
    }, 15000);
    if (!r.ok) return userId ? { id: +userId } : null;
    const j = await r.json();
    return {
      id: j.id, username: j.username, country: j.country_code,
      globalRank: j.statistics?.global_rank ?? null, countryRank: j.statistics?.country_rank ?? null,
      pp: j.statistics?.pp ?? null,
    };
  } catch { return userId ? { id: +userId } : null; }
}

// Replays only store legacy mod bits. Use the public score endpoint to recover
// lazer-only mods such as Classic (CL) when the replay has a score ID.
async function lookupScoreMods(scoreId) {
  if (!Number.isSafeInteger(scoreId) || scoreId <= 0) return null;
  try {
    const tok = await osuToken();
    if (!tok) return null;
    const r = await fetchWithTimeout(`https://osu.ppy.sh/api/v2/scores/${scoreId}`, {
      headers: {
        Authorization: `Bearer ${tok}`,
        Accept: 'application/json',
        'x-api-version': '20250101',
      },
    }, 15000);
    if (!r.ok) return null;
    const j = await r.json();
    const raw = j.mods ?? j.score?.mods;
    if (!Array.isArray(raw)) return null;
    const mods = raw.map((mod) => typeof mod === 'string' ? mod : mod?.acronym).filter(Boolean);
    const pp = Number.isFinite(j.pp) ? j.pp : Number.isFinite(j.score?.pp) ? j.score.pp : null;
    return { mods, pp };
  } catch { return null; }
}

// ---- optional ffmpeg (used only to add the AAC audio track when the browser cannot encode AAC itself)
async function findFfmpeg() {
  try { const m = await import('ffmpeg-static'); if (m.default && fs.existsSync(m.default)) return m.default; } catch { /* optional dependency */ }
  try { if (spawnSync('ffmpeg', ['-version']).status === 0) return 'ffmpeg'; } catch { /* not on PATH */ }
  return null;
}
const ffmpegPath = await findFfmpeg();
console.log(ffmpegPath ? `ffmpeg: ${ffmpegPath}` : 'ffmpeg: not found (video export still works if your browser can encode AAC)');
app.get('/api/capabilities', (req, res) => res.json({ mux: !!ffmpegPath }));

const tmpDir = path.join(os.tmpdir(), 'osu-replay-studio');
fs.mkdirSync(tmpDir, { recursive: true });
const diskUpload = multer({ dest: tmpDir, limits: { fileSize: 2e9 } });
app.post('/api/mux', diskUpload.fields([{ name: 'video', maxCount: 1 }, { name: 'audio', maxCount: 1 }]), (req, res) => {
  const v = req.files?.video?.[0], a = req.files?.audio?.[0];
  const cleanup = (...f) => f.forEach((x) => x && fs.rm(x, { force: true }, () => {}));
  if (!ffmpegPath) { cleanup(v?.path, a?.path); return res.status(501).json({ error: 'ffmpeg is not available on the server' }); }
  if (!v || !a) { cleanup(v?.path, a?.path); return res.status(400).json({ error: 'video and audio are required' }); }
  const out = path.join(tmpDir, `${crypto.randomUUID()}.mp4`);
  const args = ['-y', '-loglevel', 'error', '-i', v.path, '-i', a.path, '-map', '0:v:0', '-map', '1:a:0',
    '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-shortest', out];
  const ff = spawn(ffmpegPath, args);
  let err = '';
  ff.stderr.on('data', (d) => { err += d; });
  ff.on('error', (e) => { cleanup(v.path, a.path, out); res.status(500).json({ error: String(e.message) }); });
  ff.on('close', (code) => {
    cleanup(v.path, a.path);
    if (code !== 0) { cleanup(out); return res.status(500).json({ error: `ffmpeg failed: ${err.slice(-400)}` }); }
    res.type('video/mp4');
    const rs = fs.createReadStream(out);
    rs.pipe(res);
    res.on('close', () => cleanup(out));
  });
});

// ---- skins: your osu! Skins folder + skins imported into ./skins
const PUBLIC_MODE = !!process.env.PUBLIC_MODE; // set when hosting publicly: hides the game folder and disables link downloads
const gameSkinsDir = PUBLIC_MODE ? null : findGameSkinsDir();
console.log(PUBLIC_MODE ? 'skins: public mode (imported skins only)' : gameSkinsDir ? `skins: reading your osu! skins from ${gameSkinsDir}` : 'skins: osu! Skins folder not found (set OSU_SKINS_DIR, or import .osk files in the UI)');
const skinUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 100 * 1024 * 1024, files: 3000 } });
const skinOpts = { publicMode: PUBLIC_MODE };

app.get('/api/skins', (req, res) => res.json({ gameDir: gameSkinsDir, canDownload: !PUBLIC_MODE, skins: listSkins(gameSkinsDir, skinOpts) }));
app.get('/api/skin/:id/manifest', (req, res) => {
  const dir = skinDir(req.params.id, gameSkinsDir, skinOpts);
  if (!dir) return res.status(404).json({ error: 'Skin not found' });
  res.json(skinManifest(dir));
});
app.get('/api/skin/:id/file/:name', (req, res) => {
  const dir = skinDir(req.params.id, gameSkinsDir, skinOpts);
  const file = dir && skinFile(dir, req.params.name);
  if (!file) return res.sendStatus(404);
  res.set('Cache-Control', 'private, max-age=600').sendFile(file);
});
app.post('/api/skin/upload', (req, res, next) => (PUBLIC_MODE ? res.status(403).json({ error: 'Skins are kept in your browser on this server' }) : next()), skinUpload.fields([{ name: 'osk', maxCount: 1 }, { name: 'files', maxCount: 3000 }]), (req, res) => {
  try {
    const osk = req.files?.osk?.[0], files = req.files?.files;
    let id;
    if (osk) id = saveSkinFromZip(osk.buffer, req.body?.name || osk.originalname);
    else if (files?.length) id = saveSkinFiles(req.body?.name || 'skin', files.map((f) => ({ name: f.originalname, data: f.buffer })));
    else return res.status(400).json({ error: 'Send an .osk file or a skin folder' });
    res.json({ id });
  } catch (e) { res.status(400).json({ error: String(e.message || e) }); }
});
app.post('/api/skin/download', express.json(), async (req, res) => {
  if (PUBLIC_MODE) return res.status(403).json({ error: 'Downloading from links is disabled on this server' });
  try { res.json({ id: await downloadSkin(String(req.body?.url || '')) }); }
  catch (e) { res.status(400).json({ error: String(e.message || e) }); }
});

app.post('/api/analyze', upload.fields([{ name: 'replay', maxCount: 1 }, { name: 'osz', maxCount: 1 }]), async (req, res) => {
  try {
    const rfile = req.files?.replay?.[0];
    if (!rfile) return res.status(400).json({ error: 'Missing .osr file' });
    const osr = await parseOsr(rfile.buffer);
    // Some osu! replay downloads keep -1 in the .osr score-id field but include
    // the real score ID in the download filename (e.g. ..._8142489798.osr).
    const nameScoreId = Number(/(?:^|[_-])(\d+)(?:\.osr)?$/i.exec(path.basename(rfile.originalname || ''))?.[1]);
    const scoreId = osr.scoreId > 0 ? osr.scoreId : Number.isSafeInteger(nameScoreId) && nameScoreId > 0 ? nameScoreId : 0;
    if (osr.mode !== 0) return res.status(400).json({ error: 'Only osu!standard replays are supported for now' });

    // --- get the beatmap package
    let osz = req.files?.osz?.[0]?.buffer || null;
    let source = osz ? 'upload' : 'mirror';
    if (!osz) {
      const setId = await lookupSetId(osr.beatmapMd5);
      if (setId) osz = await downloadOsz(setId);
    }
    if (!osz) {
      return res.status(502).json({
        error: 'Could not download the beatmap automatically (mirrors unreachable or map not found). Drop the .osz of the map in the optional field and try again.',
        needsOsz: true,
      });
    }

    const zip = new AdmZip(osz);
    const entries = zip.getEntries();
    let osuEntry = null;
    for (const e of entries) {
      if (e.entryName.toLowerCase().endsWith('.osu') && md5(e.getData()) === osr.beatmapMd5) { osuEntry = e; break; }
    }
    if (!osuEntry) {
      return res.status(422).json({
        error: 'The beatmap package does not contain the exact difficulty this replay was played on (md5 mismatch; the map may have been updated).',
        needsOsz: source === 'mirror',
      });
    }
    const osuText = osuEntry.getData().toString('utf8');
    const bm0 = parseBeatmap(osuText);
    const find = (name) => name && entries.find((e) => e.entryName.toLowerCase() === name.toLowerCase());
    const audioEntry = find(bm0.audio);
    const bgEntry = find(bm0.bg);
    // beatmap's own hitsound samples (skip the song itself and anything huge)
    const samples = new Map();
    for (const e of entries) {
      const base = path.basename(e.entryName).toLowerCase();
      if (!/\.(wav|ogg|mp3)$/.test(base) || e === audioEntry || e.header.size > 4e6) continue;
      if (/^(.*-)?(hit|slider|spinner)|^(normal|soft|drum)-/.test(base) || /\.wav$/.test(base)) samples.set(base, e.getData());
    }

    // --- simulate + pp
    const bm = applyMods(bm0, osr.mods);
    const frames = parseReplayFrames(osr.replayText);
    const sim = judgeReplay(bm, frames);
    const scoreData = await lookupScoreMods(scoreId);
    const ppLazer = !scoreData?.mods.includes('CL');
    const ppMode = ppLazer ? 'lazer' : 'stable';
    const ppModeSource = scoreData ? 'osu! API' : 'fallback (API score mods unavailable)';
    const apiScorePP = scoreData?.pp;
    const ppRes = computePP(osuText, osr.mods, sim.results, sim.events, { n300: osr.n300, n100: osr.n100, n50: osr.n50, nMiss: osr.nMiss, maxCombo: osr.maxCombo }, { lazer: ppLazer });
    let lastPP = 0;
    for (const e of sim.events) {
      if (['circle', 'slider', 'spinner'].includes(e.kind)) lastPP = ppRes.pp[e.obj] ?? lastPP;
      e.pp = lastPP;
    }

    // Failed play: the replay stops before the map does. Cut everything after that moment.
    const lastObjT = bm.objects.reduce((a, o) => Math.max(a, o.endT), 0);
    const lastFrameT = frames.reduce((a, f) => (Number.isFinite(f.t) ? Math.max(a, f.t) : a), -Infinity);
    let failTime = null;
    if (Number.isFinite(lastFrameT) && lastFrameT < lastObjT - 1500 && bm.objects.some((o) => o.t > lastFrameT + 600)) {
      failTime = Math.round(lastFrameT);
      sim.events = sim.events.filter((e) => e.t <= failTime + 150);
      sim.hitErrors = sim.hitErrors.filter((h) => h.t <= failTime + 150);
      const le = sim.events.at(-1);
      if (le) sim.final = { n300: le.n300, n100: le.n100, n50: le.n50, nMiss: le.nMiss, maxCombo: le.maxCombo };
    }

    const user = await lookupUser(osr.player, req.body?.userId);

    const id = crypto.randomUUID();
    sessions.set(id, {
      created: Date.now(),
      audio: audioEntry ? { data: audioEntry.getData(), name: audioEntry.entryName } : null,
      bg: bgEntry ? { data: bgEntry.getData(), name: bgEntry.entryName } : null,
      samples,
      userId: user?.id || null,
    });

    res.json({
      id,
      replay: {
        version: osr.version, player: osr.player, mods: osr.mods, modsList: modsToString(osr.mods), rate: clockRate(osr.mods),
        n300: osr.n300, n100: osr.n100, n50: osr.n50, nMiss: osr.nMiss, score: osr.score,
        maxCombo: osr.maxCombo, playedAt: osr.playedAt, scoreId,
      },
      user,
      ppMode, ppModeSource, ppValueSource: apiScorePP != null ? 'osu! API' : 'local calculation',
      osuText,
      hasAudio: !!audioEntry, hasBg: !!bgEntry, samples: [...samples.keys()],
      stars: ppRes.stars, maxComboMap: ppRes.maxComboMap, ssPP: ppRes.ssPP,
      failTime,
      finalPP: failTime != null ? (sim.events.at(-1)?.pp ?? 0) : (ppRes.pp.at(-1) ?? 0),
      finalPPOfficial: failTime != null ? null : apiScorePP ?? ppRes.officialPP,
      frames: frames.map((f) => [Math.round(f.t), +f.x.toFixed(1), +f.y.toFixed(1), f.k]),
      events: sim.events.map((e) => ({ ...e, pp: +e.pp.toFixed(2), acc: +e.acc.toFixed(5) })),
      hitErrors: sim.hitErrors, windows: sim.windows,
      sim: sim.final,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: String(err?.message || err) });
  }
});

app.get('/api/asset/:id/:kind', (req, res) => {
  const s = sessions.get(req.params.id);
  const a = s && s[req.params.kind];
  if (!a) return res.sendStatus(404);
  const ext = path.extname(a.name).toLowerCase();
  const types = { '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png' };
  res.type(types[ext] || 'application/octet-stream').send(a.data);
});

app.get('/api/sample/:id/:name', (req, res) => {
  const d = sessions.get(req.params.id)?.samples?.get(req.params.name.toLowerCase());
  if (!d) return res.sendStatus(404);
  res.type('application/octet-stream').send(d);
});

// avatar proxy (keeps the canvas untainted so MP4 export works)
app.get('/api/avatar/:userId', async (req, res) => {
  try {
    const r = await fetchWithTimeout(`https://a.ppy.sh/${encodeURIComponent(req.params.userId)}`, {}, 15000);
    if (!r.ok) return res.sendStatus(404);
    res.type(r.headers.get('content-type') || 'image/png').send(Buffer.from(await r.arrayBuffer()));
  } catch { res.sendStatus(404); }
});

app.listen(PORT, () => console.log(`osu replay studio on http://localhost:${PORT}`));
