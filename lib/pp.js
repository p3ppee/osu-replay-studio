import * as rosu from 'rosu-pp-js';

/**
 * Compute star rating and a pp value after each object of the simulated play.
 * `results` is judgeReplay().results (index-aligned with map objects),
 * `events` supplies the running max combo per object.
 */
export function computePP(osuText, mods, results, events, official = null, { lazer = true } = {}) {
  const map = new rosu.Beatmap(osuText);
  const diff = new rosu.Difficulty({ mods, lazer });
  const attrs = diff.calculate(map);
  const stars = attrs.stars;
  const maxComboMap = attrs.maxCombo;

  // running max combo at each object's final event
  const comboAtObj = new Array(results.length).fill(0);
  for (const e of events) if (e.obj >= 0) comboAtObj[e.obj] = Math.max(comboAtObj[e.obj], e.maxCombo);
  for (let i = 1; i < comboAtObj.length; i++) comboAtObj[i] = Math.max(comboAtObj[i], comboAtObj[i - 1]);

  const gradual = new rosu.GradualPerformance(new rosu.Difficulty({ mods, lazer }), map);
  const pp = [];
  let n300 = 0, n100 = 0, n50 = 0, misses = 0;
  for (let i = 0; i < results.length; i++) {
    const j = results[i].j;
    if (j === 300) n300++; else if (j === 100) n100++; else if (j === 50) n50++; else misses++;
    const out = gradual.next({ maxCombo: comboAtObj[i], n300, n100, n50, misses });
    pp.push(out ? out.pp : (pp[i - 1] ?? 0));
  }
  gradual.free(); map.free();

  // full-map SS pp for reference
  const map2 = new rosu.Beatmap(osuText);
  const ss = new rosu.Performance({ mods, lazer }).calculate(map2).pp;
  map2.free();

  // pp for the replay's real final stats (from the .osr header), used to calibrate the live counter
  let officialPP = null;
  if (official) {
    const map3 = new rosu.Beatmap(osuText);
    officialPP = new rosu.Performance({
      mods, lazer, n300: official.n300, n100: official.n100, n50: official.n50,
      misses: official.nMiss, combo: official.maxCombo,
    }).calculate(map3).pp;
    map3.free();
  }

  return { stars, maxComboMap, pp, ssPP: ss, officialPP };
}
