// Skins the visitor adds live in their own browser (IndexedDB), never on the server.
import { unzipSync } from '/vendor/fflate.mjs';

const ALLOWED = /\.(png|jpe?g|wav|ogg|mp3|ini)$/i;
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', wav: 'audio/wav', ogg: 'audio/ogg', mp3: 'audio/mpeg' };
const MAX_FILE = 30e6, MAX_TOTAL = 300e6, MAX_FILES = 3000;
const mem = new Map(); // fallback when IndexedDB is unavailable (private window, blocked storage)

const flat = (n) => String(n).replace(/\\/g, '/').split('/').pop().replace(/[^\w .()@+\-]/g, '_');
const open = () => new Promise((res, rej) => {
  if (!globalThis.indexedDB) return rej(new Error('no indexedDB'));
  const rq = indexedDB.open('osu-replay-studio', 1);
  rq.onupgradeneeded = () => rq.result.createObjectStore('skins', { keyPath: 'name' });
  rq.onsuccess = () => res(rq.result);
  rq.onerror = () => rej(rq.error);
});
const tx = async (mode, fn) => {
  const db = await open();
  return new Promise((res, rej) => { const t = db.transaction('skins', mode); const r = fn(t.objectStore('skins')); t.oncomplete = () => res(r?.result); t.onerror = () => rej(t.error); });
};

/** files: Map(name -> ArrayBuffer | Uint8Array). Keeps only skin file types. */
export async function saveSkin(name, files) {
  const clean = {}; let total = 0, n = 0;
  // Skins often carry alternative elements in subfolders: the top-level file must win.
  // The exception is the folder skin.ini names for the hit circle numbers.
  const entries = [...files].map(([k, v]) => [String(k).replace(/\\/g, '/'), v]);
  const depth = (k) => k.split('/').length;
  const ini = entries.filter(([k]) => /(^|\/)skin\.ini$/i.test(k)).sort((a, b) => depth(a[0]) - depth(b[0]))[0];
  let fontDir = '';
  if (ini) {
    const m = /^\s*HitCirclePrefix\s*:\s*(.+?)\s*$/im.exec(new TextDecoder().decode(ini[1]));
    const p = m ? m[1].replace(/\\/g, '/').toLowerCase() : '';
    if (p.includes('/')) fontDir = `${depth(ini[0]) > 1 ? ini[0].slice(0, ini[0].lastIndexOf('/') + 1).toLowerCase() : ''}${p}-`;
  }
  const rank = (k) => (fontDir && k.toLowerCase().startsWith(fontDir) ? 0 : depth(k));
  entries.sort((a, b) => rank(a[0]) - rank(b[0]));
  const seen = new Set();
  for (const [k, v] of entries) {
    const f = flat(k);
    if (!ALLOWED.test(f) || seen.has(f.toLowerCase())) continue;
    seen.add(f.toLowerCase());
    const buf = v instanceof Uint8Array ? v.slice().buffer : v;
    if (buf.byteLength > MAX_FILE) continue;
    total += buf.byteLength; if (total > MAX_TOTAL || ++n > MAX_FILES) throw new Error('This skin is too large');
    clean[f] = buf;
  }
  if (!Object.keys(clean).some((f) => /\.(png|jpe?g)$/i.test(f) || /^skin\.ini$/i.test(f))) throw new Error('That does not look like an osu! skin (no images or skin.ini)');
  const nm = flat(name).replace(/\.(osk|zip)$/i, '') || 'skin';
  const rec = { name: nm, files: clean };
  try { await tx('readwrite', (s) => s.put(rec)); } catch { mem.set(nm, rec); }
  return nm;
}
export async function listSkins() {
  let names = [];
  try { names = await tx('readonly', (s) => s.getAllKeys()); } catch { /* fall back to memory */ }
  return [...new Set([...names, ...mem.keys()])].sort((a, b) => a.localeCompare(b));
}
export async function getSkin(name) {
  if (mem.has(name)) return mem.get(name);
  return tx('readonly', (s) => s.get(name));
}
export async function deleteSkin(name) { mem.delete(name); try { await tx('readwrite', (s) => s.delete(name)); } catch { /* nothing stored */ } }

/** Unzip an .osk / .zip in the browser into a Map(name -> Uint8Array). */
export function unzipOsk(buf) {
  let total = 0, n = 0;
  const out = unzipSync(new Uint8Array(buf), {
    filter: (f) => {
      if (/(^|\/)__MACOSX\//.test(f.name) || !ALLOWED.test(f.name)) return false;
      if (f.originalSize > MAX_FILE) return false;
      total += f.originalSize; if (total > MAX_TOTAL || ++n > MAX_FILES) throw new Error('This skin is too large');
      return true;
    },
  });
  return new Map(Object.entries(out));
}

export const mimeFor = (name) => MIME[name.split('.').pop().toLowerCase()] || 'application/octet-stream';
