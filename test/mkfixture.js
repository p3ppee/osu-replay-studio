// writes a synthetic .osr and .osz to the given directory
import fs from 'node:fs';
import { makeSynthetic } from './synth.js';
const dir = process.argv[2];
const { osr, osz } = await makeSynthetic({});
fs.writeFileSync(`${dir}/test.osr`, osr);
fs.writeFileSync(`${dir}/test.osz`, osz);
console.log('fixtures written');
