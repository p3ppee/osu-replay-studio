// writes a test skin as a folder (like osu!/Skins/<name>) and as an .osk
import fs from 'node:fs';
import path from 'node:path';
import { skinFiles, makeOsk } from './mkskin.js';
const [, , gameDir, osk] = process.argv;
const d = path.join(gameDir, 'Test Skin'); fs.mkdirSync(d, { recursive: true });
for (const f of skinFiles()) fs.writeFileSync(path.join(d, f.name), f.data);
fs.writeFileSync(osk, makeOsk());
console.log('skin written');
