// Draws gameplay elements from a loaded skin. Every method returns false when the skin has no usable image,
// so the renderer falls back to its built-in look for that element. Images of 1x1 px mean "hidden" in osu! skins.
// All sizes are in playfield units (the canvas is already scaled by the playfield factor).

export function createSkinArt(skin, R, pfS, createCanvas) {
  const im = skin.images;
  const ini = skin.ini;
  const px = 0.83 / pfS; // 1x skin pixels -> playfield units (matches osu! at roughly 1080p)
  const tints = new Map();

  const tinted = (key, e, col) => {
    const k = `${key}|${col}`;
    let c = tints.get(k);
    if (!c) {
      c = createCanvas(e.img.naturalWidth, e.img.naturalHeight);
      const g = c.getContext('2d');
      g.drawImage(e.img, 0, 0);
      g.globalCompositeOperation = 'multiply';
      g.fillStyle = `rgb(${col[0]},${col[1]},${col[2]})`;
      g.fillRect(0, 0, c.width, c.height);
      g.globalCompositeOperation = 'destination-in';
      g.drawImage(e.img, 0, 0);
      tints.set(k, c);
    }
    return c;
  };
  const centered = (ctx, src, x, y, w, h = w) => ctx.drawImage(src, x - w / 2, y - h / 2, w, h);
  const D = R * 2;
  const K = D / 128; // like the game: every gameplay sprite is drawn at its own 1x size times the circle scale
  const sz = (e, m = 1) => [e.w * K * m, e.h * K * m];

  const digitsOk = skin.digits.every((d) => d && !d.blank);
  const digitH = digitsOk ? Math.max(...skin.digits.map((d) => d.h)) : 0;

  return {
    hasCircle: !!im.hitcircle,
    sliderBorder: ini.sliderBorder,
    sliderTrack: ini.sliderTrack,
    comboColors: ini.combo,

    circle(ctx, x, y, col, alpha, scale, comboNum, showNum = true, isSlider = false) {
      // slider heads use the skin's slider start circle images when it ships them
      const base = (isSlider && im.sliderstartcircle) || im.hitcircle;
      const over = isSlider && (im.sliderstartcircleoverlay || im.sliderstartcircle) ? im.sliderstartcircleoverlay : im.hitcircleoverlay;
      if (!base && !over) return false;
      const hc = base;
      ctx.save();
      ctx.globalAlpha *= alpha;
      ctx.translate(x, y); ctx.scale(scale, scale);
      const above = ini.hitCircleOverlayAboveNumber !== false;
      const ov0 = over && !over.blank;
      if (hc && !hc.blank) centered(ctx, tinted(hc === im.hitcircle ? 'hc' : 'shc', hc, col), 0, 0, ...sz(hc));
      if (ov0 && !above) centered(ctx, over.img, 0, 0, ...sz(over));
      if (showNum && digitsOk) {
        const str = String(comboNum);
        const k = K * 0.8; // the game draws hit circle numbers at 80%
        const ov = ini.hitCircleOverlap;
        const ws = [...str].map((c) => skin.digits[+c].w * k);
        const total = ws.reduce((a, b) => a + b, 0) - ov * k * (str.length - 1);
        let cx = -total / 2;
        [...str].forEach((c, i) => {
          const d = skin.digits[+c];
          ctx.drawImage(d.img, cx, -d.h * k / 2, ws[i], d.h * k);
          cx += ws[i] - ov * k;
        });
      }
      if (ov0 && above) centered(ctx, over.img, 0, 0, ...sz(over));
      ctx.restore();
      return true;
    },

    // slider end circle: only drawn when the skin provides one (like the game)
    sliderEnd(ctx, x, y, col, alpha) {
      const e = im.sliderendcircle;
      if (!e) return false;
      ctx.save(); ctx.globalAlpha *= alpha;
      if (!e.blank) centered(ctx, tinted('ec', e, col), x, y, ...sz(e));
      const o = im.sliderendcircleoverlay;
      if (o && !o.blank) centered(ctx, o.img, x, y, ...sz(o));
      ctx.restore();
      return true;
    },

    approach(ctx, x, y, col, p, alpha) {
      if (!im.approachcircle) return false;
      if (im.approachcircle.blank) return true;
      const s = 1 + 3 * (1 - p);
      ctx.save(); ctx.globalAlpha *= alpha * 0.9;
      centered(ctx, tinted('ac', im.approachcircle, col), x, y, ...sz(im.approachcircle, s));
      ctx.restore();
      return true;
    },

    sliderBall(ctx, x, y, col, tracking = true) {
      let drew = false;
      if (im.sliderfollowcircle && !im.sliderfollowcircle.blank) { ctx.save(); ctx.globalAlpha *= 0.9; centered(ctx, im.sliderfollowcircle.img, x, y, ...sz(im.sliderfollowcircle)); ctx.restore(); drew = true; }
      if (im.sliderb && !im.sliderb.blank) { centered(ctx, im.sliderb.img, x, y, ...sz(im.sliderb)); drew = true; }
      return drew || !!im.sliderb || !!im.sliderfollowcircle;
    },

    reverseArrow(ctx, x, y, ang, alpha) {
      if (!im.reversearrow) return false;
      if (im.reversearrow.blank) return true;
      ctx.save(); ctx.globalAlpha *= alpha; ctx.translate(x, y); ctx.rotate(ang);
      centered(ctx, im.reversearrow.img, 0, 0, ...sz(im.reversearrow));
      ctx.restore();
      return true;
    },

    tick(ctx, x, y) {
      const e = im.sliderscorepoint;
      if (!e) return false;
      if (!e.blank) centered(ctx, e.img, x, y, e.w * px, e.h * px);
      return true;
    },

    trail(ctx, x, y, a) {
      const e = im.cursortrail;
      if (!e) return false;
      if (e.blank) return true;
      ctx.save(); ctx.globalAlpha *= a; centered(ctx, e.img, x, y, e.w * px, e.h * px); ctx.restore();
      return true;
    },

    cursor(ctx, x, y, down) {
      const e = im.cursor;
      if (!e) return false;
      if (e.blank) return true;
      const k = down && ini.cursorExpand ? 1.15 : 1;
      centered(ctx, e.img, x, y, e.w * px * k, e.h * px * k);
      return true;
    },

    popup(ctx, j, x, y, alpha, ms = 0) {
      const key = j === 0 ? 'hit0' : j === 50 ? 'hit50' : j === 100 ? 'hit100' : 'hit300';
      const fr = skin.anims?.[key];
      const e = fr?.length ? fr[Math.min(fr.length - 1, Math.max(0, Math.floor(ms * 0.06)))] : im[key];
      if (!e) return false;
      if (e.blank) return true;
      ctx.save(); ctx.globalAlpha *= alpha; centered(ctx, e.img, x, y, ...sz(e)); ctx.restore();
      return true;
    },
  };
}
