// Which files make up a skin (browser + Node). Used for skins imported in the browser and on the server.

export const ALLOWED = /\.(png|jpe?g|wav|ogg|mp3|ini)$/i;
export const MAX_FILE = 30e6;
export const MAX_TOTAL = 200e6;
export const MAX_FILES = 3000;

/** File name without folders, restricted to safe characters. */
export const flat = (n) => String(n).replace(/\\/g, '/').split('/').pop().replace(/[^\w .()@+\-]/g, '_');

export const skinName = (s) => String(s || 'skin').replace(/\.(osk|zip)$/i, '').trim().slice(0, 60) || 'skin';

/**
 * From [{ path, size, ... }] keep the skin files, flattened to their base name. When a name exists more
 * than once the least nested copy wins. Throws when nothing is left or the skin is too big.
 */
export function pickSkinFiles(list) {
  const depth = (f) => f.path.split(/[\\/]/).length;
  const seen = new Set(), out = [];
  let total = 0;
  for (const f of [...list].sort((a, b) => depth(a) - depth(b))) {
    const name = flat(f.path), key = name.toLowerCase();
    if (!ALLOWED.test(name) || !f.size || f.size >= MAX_FILE || seen.has(key)) continue;
    seen.add(key);
    total += f.size;
    out.push({ ...f, name });
  }
  if (!out.length) throw new Error('No skin files (png/wav/ini) found');
  if (total > MAX_TOTAL || out.length > MAX_FILES) throw new Error('That skin is too large (limit 200 MB)');
  return out;
}
