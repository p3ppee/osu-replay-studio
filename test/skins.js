// Skin library: ini parsing, import, path safety, download (redirects, HTML pages, blocked addresses).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import AdmZip from 'adm-zip';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'osu-skin-test-'));
process.env.OSU_SKINS_LIB = path.join(tmp, 'lib');
const game = path.join(tmp, 'game');
fs.mkdirSync(path.join(game, 'My Game Skin'), { recursive: true });
fs.writeFileSync(path.join(game, 'My Game Skin', 'skin.ini'), '[General]\nName: Mine\n');
fs.mkdirSync(path.join(game, 'not a skin'), { recursive: true });

const { parseSkinIni } = await import('../shared/skin.js');
const L = await import('../lib/skins.js');
const { makeOsk, skinFiles } = await import('./mkskin.js');

// ---- skin.ini
const ini = parseSkinIni('\uFEFF[General]\r\nName: Cool\r\nCursorRotate: 0\r\n[Colours]\r\nCombo1: 1,2,3\r\nCombo3: 7,8,9\r\nSliderBorder: 255,0,0\r\n[Fonts]\r\nHitCirclePrefix: Numbers/default\r\nHitCircleOverlap: 5\r\n');
assert.equal(ini.name, 'Cool'); assert.equal(ini.cursorRotate, false);
assert.deepEqual(ini.combo, [[1, 2, 3], [7, 8, 9]]); assert.deepEqual(ini.sliderBorder, [255, 0, 0]);
assert.equal(ini.hitCirclePrefix, 'Numbers/default'); assert.equal(ini.hitCircleOverlap, 5);
assert.deepEqual(parseSkinIni('').combo, []);

// ---- listing the osu! folder
const list = L.listSkins(game);
assert.deepEqual(list.map((s) => s.id), ['game~My Game Skin']);
assert.equal(L.listSkins(game, { publicMode: true }).length, 0, 'public mode hides the game folder');

// ---- path safety
for (const bad of ['lib~..', 'lib~../x', 'game~a/b', 'lib~a\\b', 'game~..', 'nope', 'lib~', 'x~y']) assert.equal(L.skinDir(bad, game), null, bad);
assert.ok(L.skinDir('game~My Game Skin', game));
assert.equal(L.skinDir('game~My Game Skin', game, { publicMode: true }), null);
const gdir = L.skinDir('game~My Game Skin', game);
assert.equal(L.skinFile(gdir, '../skin.ini'), null); assert.equal(L.skinFile(gdir, 'evil.exe'), null);

// ---- import .osk (nested folder, zip-slip entry, junk file)
const z = new AdmZip();
for (const f of skinFiles()) z.addFile(`Nested Skin/${f.name}`, f.data);
z.addFile('../../evil.png', Buffer.from('x'));
z.addFile('run.exe', Buffer.from('x'));
const id = L.saveSkinFromZip(z.toBuffer(), 'weird <name>.osk');
assert.ok(id.startsWith('lib~'));
const dir = L.skinDir(id, game);
const files = fs.readdirSync(dir);
assert.ok(files.includes('hitcircle@2x.png') && files.includes('skin.ini') && files.includes('normal-hitnormal.wav'));
assert.ok(!files.includes('run.exe'));
assert.ok(!fs.existsSync(path.join(tmp, 'evil.png')) && !fs.existsSync(path.join(tmp, '..', 'evil.png')), 'zip-slip entry stays inside');
const man = L.manifest(dir);
assert.ok(man.ini.includes('Test Skin') && man.sounds.includes('normal-hitnormal.wav') && man.files.includes('default-5@2x.png') && !man.files.includes('skin.ini'));
assert.throws(() => L.saveSkinFromZip(Buffer.from('not a zip at all'), 'x'), /not an .osk/);
const id2 = L.saveSkinFromZip(makeOsk(), 'weird <name>.osk');
assert.notEqual(id, id2, 'name clash gets a new folder');
assert.equal(L.saveSkinFiles('folderskin', [{ name: 'a/b/skin.ini', data: Buffer.from('x') }, { name: 'bad.exe', data: Buffer.from('x') }]).startsWith('lib~'), true);
assert.throws(() => L.saveSkinFiles('empty', [{ name: 'x.exe', data: Buffer.from('x') }]));

// ---- download: blocked addresses, redirect, html page, success
await assert.rejects(L.downloadSkin('http://127.0.0.1:9/x.osk'), /not allowed/);
await assert.rejects(L.downloadSkin('http://localhost/x.osk'), /not allowed/);
await assert.rejects(L.downloadSkin('http://169.254.169.254/latest'), /not allowed/);
await assert.rejects(L.downloadSkin('ftp://example.com/x.osk'), /Only http/);
await assert.rejects(L.downloadSkin('nonsense'), /valid link/);
process.env.OSU_TEST_ALLOW_LOCAL = '1'; // lets the test talk to its own local server; never set in normal use
const osk = makeOsk();
const srv = http.createServer((req, res) => {
  if (req.url === '/r') { res.writeHead(302, { Location: '/skins/Cool%20Skin.osk' }); return res.end(); }
  if (req.url === '/page') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<html>drive</html>'); }
  if (req.url === '/missing') { res.writeHead(404); return res.end(); }
  if (req.url.startsWith('/skins/')) { res.writeHead(200, { 'Content-Type': 'application/octet-stream' }); return res.end(osk); }
  res.writeHead(500); res.end();
}).listen(0);
await new Promise((r) => srv.once('listening', r));
const base = `http://127.0.0.1:${srv.address().port}`;
const got = await L.downloadSkin(`${base}/r`);
assert.ok(got.startsWith('lib~Cool Skin'), got);
await assert.rejects(L.downloadSkin(`${base}/page`), /web page/);
await assert.rejects(L.downloadSkin(`${base}/missing`), /HTTP 404/);
srv.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log('SKINS OK');
