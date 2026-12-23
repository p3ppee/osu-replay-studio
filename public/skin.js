import { parseSkinIni } from '/shared/skin.js';

const enc = encodeURIComponent;

function loadImage(url) {
  return new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = url; });
}

/** Load a skin from the server: images used by the renderer + parsed skin.ini + the list of its sound files. */
export async function loadSkin(id) {
  const r = await fetch(`/api/skin/${enc(id)}/manifest`);
  if (!r.ok) throw new Error('Could not load that skin');
  const m = await r.json();
  const ini = parseSkinIni(m.ini);
  const have = new Map(m.files.map((f) => [f.toLowerCase(), f]));
  const url = (f) => `/api/skin/${enc(id)}/file/${enc(f)}`;

  const find = (base) => {
    for (const [suffix, s] of [['@2x', 2], ['', 1]]) {
      for (const ext of ['png', 'jpg', 'jpeg']) {
        const f = have.get(`${base}${suffix}.${ext}`.toLowerCase());
        if (f) return { f, s };
      }
    }
    return null;
  };
  const load = async (...bases) => {
    for (const base of bases) {
      const hit = find(base);
      if (!hit) continue;
      const img = await loadImage(url(hit.f));
      if (img) return { img, s: hit.s, w: img.naturalWidth / hit.s, h: img.naturalHeight / hit.s, blank: img.naturalWidth <= 2 && img.naturalHeight <= 2 };
    }
    return null;
  };

  const prefix = (ini.hitCirclePrefix || 'default').split('/').pop();
  const names = {
    hitcircle: ['hitcircle'], hitcircleoverlay: ['hitcircleoverlay', 'hitcircleoverlay-0'],
    sliderstartcircle: ['sliderstartcircle'], sliderstartcircleoverlay: ['sliderstartcircleoverlay', 'sliderstartcircleoverlay-0'],
    sliderendcircle: ['sliderendcircle'], sliderendcircleoverlay: ['sliderendcircleoverlay', 'sliderendcircleoverlay-0'], approachcircle: ['approachcircle'],
    sliderfollowcircle: ['sliderfollowcircle'], sliderb: ['sliderb0', 'sliderb'],
    cursor: ['cursor'], cursortrail: ['cursortrail'], reversearrow: ['reversearrow'], sliderscorepoint: ['sliderscorepoint'],
    hit0: ['hit0', 'hit0-0'], hit50: ['hit50', 'hit50-0'], hit100: ['hit100', 'hit100-0', 'hit100k', 'hit100k-0'], hit300: ['hit300', 'hit300-0', 'hit300g', 'hit300k'],
  };
  const images = {};
  const digits = new Array(10).fill(null);
  await Promise.all([
    ...Object.entries(names).map(async ([k, bases]) => { images[k] = await load(...bases); }),
    ...digits.map(async (_, d) => { digits[d] = await load(`${prefix}-${d}`); }),
  ]);
  const report = { files: m.files.filter((f) => /hit(0|50|100|300)|circle|slider|default-|cursor|approach/i.test(f)), images: Object.fromEntries(Object.entries(images).map(([k, e]) => [k, e ? `${e.w}x${e.h}${e.blank ? ' (hidden)' : ''}` : 'missing'])), digitsOk: digits.every(Boolean) };
  return { id, report, name: ini.name || id.split('~').slice(1).join('~'), ini, images, digits, sounds: m.sounds };
}
