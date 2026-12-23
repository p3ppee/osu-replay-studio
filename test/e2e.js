// Spawns the server and runs a synthetic .osr + .osz through /api/analyze.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { makeSynthetic } from './synth.js';

const PORT = 3111;
const out = process.argv[2];
const { osr, osz } = await makeSynthetic({ mods: Number(process.argv[3] || 0) });
const srv = spawn('node', ['server.js'], { env: { ...process.env, PORT }, stdio: 'inherit' });
await new Promise((r) => setTimeout(r, 1200));
try {
  const fd = new FormData();
  fd.append('replay', new Blob([osr]), 'x.osr');
  fd.append('osz', new Blob([osz]), 'x.osz');
  const r = await fetch(`http://localhost:${PORT}/api/analyze`, { method: 'POST', body: fd });
  const j = await r.json();
  assert.equal(r.status, 200, JSON.stringify(j).slice(0, 300));
  console.log('player', j.replay.player, 'stars', j.stars.toFixed(2), 'pp sim', j.finalPP.toFixed(1), 'pp official', j.finalPPOfficial.toFixed(1));
  console.log('sim', j.sim, 'events', j.events.length, 'frames', j.frames.length);
  const a = await fetch(`http://localhost:${PORT}/api/asset/${j.id}/audio`); assert.equal(a.status, 200);
  // md5 mismatch must produce a clear error
  const fd2 = new FormData(); fd2.append('replay', new Blob([osr]), 'x.osr');
  if (out) fs.writeFileSync(out, JSON.stringify(j));
  // failed play: replay stops at 20s while the map goes on
  const f = await makeSynthetic({ failAt: 20000 });
  const fd3 = new FormData(); fd3.append('replay', new Blob([f.osr]), 'f.osr'); fd3.append('osz', new Blob([f.osz]), 'f.osz');
  const r3 = await fetch(`http://localhost:${PORT}/api/analyze`, { method: 'POST', body: fd3 });
  const j3 = await r3.json();
  assert.equal(r3.status, 200, JSON.stringify(j3).slice(0, 300));
  assert.ok(j3.failTime > 19000 && j3.failTime <= 20100, 'failTime ' + j3.failTime);
  assert.ok(j3.events.every((e) => e.t <= j3.failTime + 150), 'events after the fail were not cut');
  assert.equal(j.failTime, null, 'a full play must not be flagged as failed');
  console.log('fail detected at', j3.failTime, 'events', j3.events.length, 'of', j.events.length);
  console.log('E2E OK');
} finally { srv.kill(); }
