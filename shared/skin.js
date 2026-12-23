// skin.ini parser (Node + browser). Only the keys the renderer uses.
const rgbOf = (v) => {
  const p = String(v).split(',').map((x) => parseInt(x, 10));
  return p.length >= 3 && p.slice(0, 3).every((n) => Number.isFinite(n)) ? p.slice(0, 3).map((n) => Math.max(0, Math.min(255, n))) : null;
};

export function parseSkinIni(text = '') {
  const out = { name: '', author: '', hitCirclePrefix: 'default', hitCircleOverlap: 0, sliderBorder: null, sliderTrack: null, combo: [], cursorRotate: true, cursorExpand: true };
  let section = '';
  const combo = [];
  for (let line of String(text).split(/\r?\n/)) {
    line = line.replace(/\/\/.*$/, '').trim();
    if (!line) continue;
    const sm = /^\[(.+)\]$/.exec(line);
    if (sm) { section = sm[1].toLowerCase(); continue; }
    const i = line.indexOf(':');
    if (i < 0) continue;
    const k = line.slice(0, i).trim().toLowerCase(), v = line.slice(i + 1).trim();
    if (section === 'general') {
      if (k === 'name') out.name = v;
      else if (k === 'author') out.author = v;
      else if (k === 'cursorrotate') out.cursorRotate = v !== '0';
      else if (k === 'cursorexpand') out.cursorExpand = v !== '0';
      else if (k === 'hitcircleoverlayabovenumber' || k === 'overlayabovenumber') out.hitCircleOverlayAboveNumber = v !== '0';
    } else if (section === 'colours' || section === 'colors') {
      const m = /^combo(\d+)$/.exec(k);
      if (m) { const c = rgbOf(v); if (c) combo[+m[1] - 1] = c; }
      else if (k === 'sliderborder') out.sliderBorder = rgbOf(v);
      else if (k === 'slidertrackoverride') out.sliderTrack = rgbOf(v);
    } else if (section === 'fonts') {
      if (k === 'hitcircleprefix') out.hitCirclePrefix = v.replace(/\\/g, '/').replace(/\/+$/, '') || 'default';
      else if (k === 'hitcircleoverlap') out.hitCircleOverlap = parseInt(v, 10) || 0;
    }
  }
  out.combo = combo.filter(Boolean);
  return out;
}
