const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const dir = process.argv[2];
const log = (...a) => console.log(...a);
(async () => {
  const srv = spawn('node', ['server.js'], { env: { ...process.env, PORT: 3224, OSU_SKINS_DIR: `${dir}/gameskins`, OSU_SKINS_LIB: `${dir}/libskins` }, stdio: 'inherit' });
  await new Promise((r) => setTimeout(r, 1500));
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const page = await (await browser.newContext({ viewport: { width: 1300, height: 1200 } })).newPage();
  page.on('pageerror', (e) => log('PAGE ERROR', e.message));
  try {
    await page.goto('http://localhost:3224/');
    await page.waitForFunction(() => document.querySelectorAll('#skinsel option').length > 1);
    log('SKIN OPTIONS', JSON.stringify(await page.$$eval('#skinsel option', (o) => o.map((x) => `${x.value}|${x.textContent}`))));
    await page.selectOption('#skinsel', 'game~Test Skin');
    await page.waitForFunction(() => /loaded/.test(document.getElementById('skinstat').textContent), null, { timeout: 20000 });
    log('SKIN STATUS:', await page.textContent('#skinstat'));
    // import the .osk too
    await page.setInputFiles('#skinfile', `${dir}/test.osk`);
    await page.waitForFunction(() => [...document.querySelectorAll('#skinsel option')].some((o) => o.value.startsWith('lib~')), null, { timeout: 20000 });
    log('AFTER IMPORT', JSON.stringify(await page.$$eval('#skinsel option', (o) => o.map((x) => x.value))), 'selected', await page.$eval('#skinsel', (s) => s.value));
    await page.waitForFunction(() => /loaded/.test(document.getElementById('skinstat').textContent));

    await page.setInputFiles('#osr', `${dir}/test.osr`); await page.setInputFiles('#osz', `${dir}/test.osz`);
    await page.click('#go');
    await page.waitForFunction(() => /Sounds:/.test(document.getElementById('status').textContent), null, { timeout: 60000 });

    const out = await page.evaluate(async () => {
      const { createRenderer } = await import('/render.js');
      const { renderMix } = await import('/audio.js');
      const { introCues } = await import('/shared/hitsounds.js');
      const s = window.__osu.state();
      const frame = (assetsX, t) => { const r = createRenderer(s.data, assetsX, { bgBlur: 3 }); const c = document.createElement('canvas'); c.width = r.W; c.height = r.H; r.draw(c.getContext('2d'), r.INTRO + t, 1); return c.toDataURL('image/png'); };
      const withSkin = [frame(s.assets, 6.0), frame(s.assets, 14.5)];
      const noSkin = frame({ ...s.assets, skin: null }, 6.0);
      const r = s.renderer, sr = 48000;
      const rms = (b, a, z) => { const d = b.getChannelData(0); let e = 0, n = 0; for (let i = Math.floor(a * sr); i < Math.min(d.length, Math.floor(z * sr)); i++) { e += d[i] * d[i]; n++; } return Math.sqrt(e / Math.max(1, n)); };
      const cues = introCues(r.INTRO);
      const introOnly = await renderMix(r, null, { schedule: cues, bank: s.bank }, { hitVol: 0.7 });
      const nonIntro = await renderMix(r, null, { schedule: [], bank: s.bank }, { hitVol: 0.7 });
      return {
        withSkin, noSkin, skinSounds: s.bank.counts.skin, skinName: s.assets.skin?.name,
        introRmsEarly: rms(introOnly, 0.1, 1.2), introRmsEnd: rms(introOnly, r.INTRO - 0.2, r.INTRO + 0.5), afterIntro: rms(introOnly, r.INTRO + 2, r.INTRO + 6), none: rms(nonIntro, 0, 3),
        skinHitUsed: s.bank.get({ set: 'normal', kind: 'hitnormal', idx: 0, file: '' }) === s.bank.skin.get('normal-hitnormal'),
      };
    });
    fs.writeFileSync(`${dir}/sk_play.png`, Buffer.from(out.withSkin[0].split(',')[1], 'base64'));
    fs.writeFileSync(`${dir}/sk_play2.png`, Buffer.from(out.withSkin[1].split(',')[1], 'base64'));
    fs.writeFileSync(`${dir}/sk_none.png`, Buffer.from(out.noSkin.split(',')[1], 'base64'));
    const { withSkin, noSkin, ...rest } = out; log('RESULT', JSON.stringify(rest));
    await page.screenshot({ path: `${dir}/sk_ui.png` });
  } catch (e) { log('TEST FAILED', e.message); process.exitCode = 1; }
  await browser.close(); srv.kill();
})();
