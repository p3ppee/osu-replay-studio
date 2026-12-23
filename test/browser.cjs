// Drives the real UI in headless Chromium: analyze -> preview -> mix check -> full MP4 export.
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const dir = process.argv[2];
const PORT = 3222;
const log = (...a) => console.log(...a);
(async () => {
  const srv = spawn('node', ['server.js'], { env: { ...process.env, PORT }, stdio: 'inherit' });
  await new Promise((r) => setTimeout(r, 1500));
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 1300, height: 1000 } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => log('PAGE ERROR', e.message));
  page.on('console', (m) => { if (m.type() === 'error') log('console.error', m.text()); });
  try {
    await page.goto(`http://localhost:${PORT}/`);
    const caps = await page.evaluate(async () => {
      const r = { secure: isSecureContext, ve: typeof VideoEncoder, ae: typeof AudioEncoder };
      const v = async (codec) => { try { return (await VideoEncoder.isConfigSupported({ codec, width: 1080, height: 1920, bitrate: 1e7, framerate: 30 })).supported; } catch (e) { return 'err'; } };
      const a = async (codec) => { try { return (await AudioEncoder.isConfigSupported({ codec, sampleRate: 48000, numberOfChannels: 2, bitrate: 192000 })).supported; } catch (e) { return 'err'; } };
      if (r.ve === 'function') { r.avc = await v('avc1.640028'); r.vp9 = await v('vp09.00.40.08'); }
      if (r.ae === 'function') { r.aac = await a('mp4a.40.2'); r.opus = await a('opus'); }
      return r;
    });
    log('capabilities', JSON.stringify(caps));

    await page.setInputFiles('#osr', `${dir}/test.osr`);
    await page.setInputFiles('#osz', `${dir}/test.osz`);
    await page.click('#go');
    await page.waitForFunction(() => /Sounds:/.test(document.getElementById('status').textContent) || document.getElementById('status').classList.contains('err'), null, { timeout: 60000 });
    log('STATUS:', (await page.textContent('#status')).replace(/\n/g, ' | '));

    // ---- audio checks inside the page
    const audio = await page.evaluate(async () => {
      const { renderMix } = await import('/audio.js');
      const s = window.__osu.state();
      const r = s.renderer, sr = 48000;
      const rms = (buf, a, b) => { const d = buf.getChannelData(0); let e = 0, n = 0; for (let i = Math.floor(a * sr); i < Math.min(d.length, Math.floor(b * sr)); i++) { e += d[i] * d[i]; n++; } return Math.sqrt(e / Math.max(1, n)); };
      const out = { musicLoaded: !!s.audioBuf, musicDur: s.audioBuf?.duration, schedule: s.schedule.length, bankBeatmap: s.bank.counts.beatmap };
      const hitsOnly = await renderMix(r, null, { schedule: s.schedule, bank: s.bank }, { hitVol: 0.7 });
      const musicOnly = await renderMix(r, s.audioBuf, null, { musicVol: 0.8 });
      const both = await renderMix(r, s.audioBuf, { schedule: s.schedule, bank: s.bank }, { musicVol: 0.8, hitVol: 0.7 });
      const it = s.schedule.find((x) => x.kind === 'hitnormal');
      const vt = r.INTRO + (it.t - r.startT) / 1000 / r.rate;
      out.len = both.length / sr; out.total = r.total;
      out.introMusicRms = rms(musicOnly, 0.1, r.INTRO - 0.2);           // must be silent during the intro
      out.playMusicRms = rms(musicOnly, r.INTRO + 2, r.INTRO + 8);      // music audible
      out.hitsAtHit = rms(hitsOnly, vt, vt + 0.05);
      out.hitsBetween = rms(hitsOnly, 0.1, r.INTRO - 0.2);              // silent during intro
      out.bothRms = rms(both, r.INTRO + 2, r.INTRO + 8);
      let peak = 0; const d = both.getChannelData(0); for (let i = 0; i < d.length; i++) peak = Math.max(peak, Math.abs(d[i]));
      out.peak = peak;
      return out;
    });
    log('AUDIO', JSON.stringify(audio));
    if (!(audio.peak <= 0.98 && audio.peak > 0.2 && audio.introMusicRms === 0 && audio.playMusicRms > 0.01 && audio.hitsAtHit > 0.01)) throw new Error('audio mix checks failed');

    // ---- full-resolution background frame
    const png = await page.evaluate(async () => {
      const { createRenderer } = await import('/render.js');
      const s = window.__osu.state();
      const r = createRenderer(s.data, s.assets, { bgBlur: 0, bgDim: 0.35 });
      const c = document.createElement('canvas'); c.width = r.W; c.height = r.H;
      r.draw(c.getContext('2d'), r.INTRO + 6, 1);
      const r2 = createRenderer(s.data, s.assets, { bgBlur: 3, bgDim: 0.5 });
      const c2 = document.createElement('canvas'); c2.width = r2.W; c2.height = r2.H;
      r2.draw(c2.getContext('2d'), r2.INTRO + 6, 1);
      return [c.toDataURL('image/png'), c2.toDataURL('image/png')];
    });
    fs.writeFileSync(`${dir}/bg_sharp.png`, Buffer.from(png[0].split(',')[1], 'base64'));
    fs.writeFileSync(`${dir}/bg_blur3.png`, Buffer.from(png[1].split(',')[1], 'base64'));

    // ---- export (30 fps to keep the test quick)
    await page.selectOption('#fps', '30'); await page.selectOption('#br', '9');
    if (caps.avc !== true && caps.vp9 === true) { await page.evaluate(() => { window.__videoCodecs = [['vp09.00.40.08', 'vp9']]; }); log('NOTE: H.264 unavailable in this Chromium, testing the audio path with VP9 video'); }
    await page.click('#export');
    await page.waitForFunction(() => /^(Done|Export failed)/.test(document.getElementById('expstat').textContent), null, { timeout: 420000 });
    log('EXPORT STATUS:', await page.textContent('#expstat'));
    const links = await page.$$eval('#dl a', (as) => as.map((a) => a.textContent));
    log('LINKS', JSON.stringify(links));
    for (let i = 0; i < links.length; i++) {
      const [dl] = await Promise.all([page.waitForEvent('download'), page.click(`#dl a >> nth=${i}`)]);
      const p = `${dir}/dl_${i}_${dl.suggestedFilename()}`; await dl.saveAs(p); log('saved', p, fs.statSync(p).size);
    }
  } catch (e) { log('TEST FAILED', e.message); process.exitCode = 1; }
  await browser.close(); srv.kill();
})();
