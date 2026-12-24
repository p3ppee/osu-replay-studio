// Skin library: skins found in the osu! Skins folder ("game") and skins imported into ./skins ("lib").
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import dns from 'node:dns/promises';
import net from 'node:net';
import AdmZip from 'adm-zip';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const LIB_DIR = process.env.OSU_SKINS_LIB || path.join(__dirname, '..', 'skins');
const IMG = /\.(png|jpe?g)$/i, SND = /\.(wav|ogg|mp3)$/i;
const ALLOWED = /\.(png|jpe?g|wav|ogg|mp3|ini)$/i;
const MAX_DOWNLOAD = 150 * 1024 * 1024;

export function findGameSkinsDir() {
  const home = os.homedir();
  const cands = [
    process.env.OSU_SKINS_DIR,
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'osu!', 'Skins'),
    path.join(home, 'AppData', 'Local', 'osu!', 'Skins'),
    path.join(home, '.local', 'share', 'osu-wine', 'osu!', 'Skins'),
    path.join(home, '.local', 'share', 'osu-wine', 'OSU', 'Skins'),
    path.join(home, 'Library', 'Application Support', 'osu!', 'Skins'),
  ].filter(Boolean);
  for (const c of cands) { try { if (fs.statSync(c).isDirectory()) return c; } catch { /* next */ } }
  return null;
}

const isSkinDir = (d) => { try { return fs.readdirSync(d).some((f) => /^skin\.ini$/i.test(f) || IMG.test(f)); } catch { return false; } };

export function listSkins(gameDir, { publicMode = false } = {}) {
  const out = [];
  const scan = (base, src, label) => {
    if (!base) return;
    let names = [];
    try { names = fs.readdirSync(base, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { return; }
    for (const n of names.sort((a, b) => a.localeCompare(b))) if (isSkinDir(path.join(base, n))) out.push({ id: `${src}~${n}`, name: n, source: label });
  };
  // a public server never lists or serves skins: visitors keep their skins in their own browser
  if (publicMode) return out;
  scan(LIB_DIR, 'lib', 'imported');
  scan(gameDir, 'game', 'osu! folder');
  return out;
}

/** Resolve a skin id to its directory, or null. Rejects anything that could escape the skin folders. */
export function skinDir(id, gameDir, { publicMode = false } = {}) {
  const i = String(id).indexOf('~');
  if (i < 0) return null;
  const src = id.slice(0, i), name = id.slice(i + 1);
  if (!name || /[\\/]/.test(name) || name === '.' || name === '..' || name.includes('\0')) return null;
  if (publicMode) return null;
  const base = src === 'lib' ? LIB_DIR : src === 'game' ? gameDir : null;
  if (!base) return null;
  const dir = path.join(base, name);
  if (path.resolve(path.dirname(dir)) !== path.resolve(base)) return null;
  try { return fs.statSync(dir).isDirectory() ? dir : null; } catch { return null; }
}

export function manifest(dir) {
  const files = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isFile() && ALLOWED.test(d.name)).map((d) => d.name);
  const iniName = files.find((f) => /^skin\.ini$/i.test(f));
  let ini = '';
  if (iniName) { try { ini = fs.readFileSync(path.join(dir, iniName)).toString('utf8').replace(/^\uFEFF/, ''); } catch { /* unreadable */ } }
  return { files: files.filter((f) => !/\.ini$/i.test(f)), sounds: files.filter((f) => SND.test(f)), ini };
}

export function skinFile(dir, name) {
  const base = path.basename(String(name));
  if (base !== name || !ALLOWED.test(base)) return null;
  const p = path.join(dir, base);
  try { return fs.statSync(p).isFile() ? p : null; } catch { return null; }
}

const slug = (s) => String(s || 'skin').replace(/\.osk$/i, '').replace(/[^\w .()+\-]/g, '_').replace(/^\.+/, '').trim().slice(0, 60) || 'skin';
function uniqueDir(name) {
  fs.mkdirSync(LIB_DIR, { recursive: true });
  let base = slug(name), n = base, i = 2;
  while (fs.existsSync(path.join(LIB_DIR, n))) n = `${base} (${i++})`;
  return n;
}
const flat = (n) => path.basename(String(n).replace(/\\/g, '/')).replace(/[^\w .()@+\-]/g, '_');

/** Import from a list of { name, data } (folder upload or zip entries). Names are flattened; only skin file types are kept. */
export function saveSkinFiles(name, files) {
  const keep = files.map((f) => ({ name: flat(f.name), data: f.data })).filter((f) => ALLOWED.test(f.name) && f.data?.length);
  if (!keep.length) throw new Error('No skin files (png/wav/ini) found');
  const folder = uniqueDir(name);
  const dir = path.join(LIB_DIR, folder);
  fs.mkdirSync(dir, { recursive: true });
  for (const f of keep) fs.writeFileSync(path.join(dir, f.name), f.data);
  return `lib~${folder}`;
}

export function saveSkinFromZip(buf, name) {
  if (!(buf?.length > 4 && buf[0] === 0x50 && buf[1] === 0x4b)) throw new Error('This is not an .osk/.zip file');
  const zip = new AdmZip(buf);
  const files = zip.getEntries().filter((e) => !e.isDirectory && e.header.size < 30e6).map((e) => ({ name: e.entryName, data: e.getData() }));
  // prefer top-level files if a name exists both flat and nested
  files.sort((a, b) => (a.name.split('/').length - b.name.split('/').length));
  const seen = new Set(), uniq = [];
  for (const f of files) { const k = flat(f.name).toLowerCase(); if (!seen.has(k)) { seen.add(k); uniq.push(f); } }
  return saveSkinFiles(name, uniq);
}

// ---- download from a link (blocks private/internal addresses, validates every redirect)
function isPrivate(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  const l = ip.toLowerCase();
  return l === '::1' || l === '::' || l.startsWith('fc') || l.startsWith('fd') || l.startsWith('fe80') || l.startsWith('::ffff:');
}
async function assertPublicUrl(u) {
  if (!/^https?:$/.test(u.protocol)) throw new Error('Only http(s) links are supported');
  if (process.env.OSU_TEST_ALLOW_LOCAL === '1') return; // used by the automated tests only
  const addrs = net.isIP(u.hostname) ? [{ address: u.hostname }] : await dns.lookup(u.hostname, { all: true });
  if (!addrs.length || addrs.some((a) => isPrivate(a.address))) throw new Error('That address is not allowed');
}

export async function downloadSkin(link) {
  let url;
  try { url = new URL(link); } catch { throw new Error('That is not a valid link'); }
  let res;
  for (let hop = 0; hop < 5; hop++) {
    await assertPublicUrl(url);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 120000);
    try { res = await fetch(url, { redirect: 'manual', signal: ctl.signal, headers: { 'User-Agent': 'osu-replay-studio/0.2' } }); }
    finally { clearTimeout(timer); }
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) { url = new URL(res.headers.get('location'), url); continue; }
    break;
  }
  if (!res?.ok) throw new Error(`Download failed (HTTP ${res?.status ?? 'error'})`);
  const type = res.headers.get('content-type') || '';
  if (/text\/html/i.test(type)) throw new Error('That link is a web page, not a file. Google Drive/Mega pages cannot be fetched: download the .osk yourself and use "Add .osk file".');
  const chunks = []; let size = 0;
  for await (const c of res.body) { size += c.length; if (size > MAX_DOWNLOAD) throw new Error('File is too large (limit 150 MB)'); chunks.push(c); }
  const buf = Buffer.concat(chunks);
  const fname = decodeURIComponent(path.basename(url.pathname)) || 'skin';
  return saveSkinFromZip(buf, fname);
}
