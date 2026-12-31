// Summary page parser. Values are found next to their label words, never at fixed pixels
// (only the column crops of the second pass are placed from the header words).
import type { RawSummary } from '../scoreboardPages';
import { rosterHero, rosterMap, parseClock } from '../scoreboardPages';
import { HEROES_BY_ROLE, MAPS_BY_NAME } from '../roster';
import type { OcrItem, OcrRun } from './engine';
import { foldUp, snap, cy, toDigits } from './text';
import { type Parsed, ok, decline } from './types';

const HEROES = () => Object.values(HEROES_BY_ROLE).flat();
/** Maps that appear on screen but are not in the roster file yet (found in the stored readings, 2026-12-31). The roster still decides the mode check. */
export const EXTRA_MAPS = ['Grímsvötn'];
const MODES = ['CONTROL', 'HYBRID', 'ESCORT', 'PUSH', 'FLASHPOINT', 'CLASH'];

const lineRe = (re: RegExp, items: OcrItem[]) => { for (const i of items) { const m = foldUp(i.t).match(re); if (m) return { m, item: i }; } return null; };

/** First-pass anchor: the header words HEROES PLAYED and TOTAL PERFORMANCE. */
function findHeaders(items: OcrItem[]) {
  const hp = items.find(i => /HEROES\s*PLAYED/.test(foldUp(i.t)));
  const tp = items.find(i => /TOTAL\s*PERFORM/.test(foldUp(i.t)));
  return hp && tp ? { hp, tp } : null;
}

export async function parseSummary(run: OcrRun): Promise<Parsed<RawSummary>> {
  const first = await run();
  const hd = findHeaders(first.jobs[0].items);
  if (!hd) return decline('summary headers not found');
  const { hp, tp } = hd;
  const y0 = hp.y + 40, y1 = Math.min(1430, hp.y + 1150);
  // Second pass: three columns, upscaled.
  const second = await run([
    { x: hp.x + 140, y: y0, w: 620, h: y1 - y0, scale: 2.5 },
    { x: tp.x + 120, y: y0, w: 560, h: y1 - y0, scale: 2.5 },
    { x: tp.x + 760, y: hp.y - 30, w: 800, h: y1 - hp.y + 30, scale: 2.5 },
  ]);
  const [left, mid, right] = second.jobs.map(j => j.items);

  // ---- heroes: each card holds NAME, NN%, PERCENT PLAYED, mm:ss, PLAY TIME (top to bottom)
  const lefts = [...left].sort((a, b) => cy(a) - cy(b));
  const labels = lefts.filter(i => /PERCENT\s*PLAYED|PERCENT|PLAYED/.test(foldUp(i.t)) && !/PLAY TIME/.test(foldUp(i.t)));
  if (!labels.length) return decline('no hero card found');
  const heroes: RawSummary['heroes'] = [];
  for (const L of labels) {
    const above = lefts.filter(i => cy(i) < cy(L) - 5 && cy(i) > cy(L) - 190);
    const below = lefts.filter(i => cy(i) > cy(L) + 5 && cy(i) < cy(L) + 120);
    const pct = [...above].reverse().find(i => /^\d{1,3}\s*%$/.test(i.t.replace(/[^\d%]/g, '') ));
    const pctText = pct ? pct.t.replace(/[^\d%]/g, '') : '';
    const pm = pctText.match(/^(\d{1,3})%$/);
    const name = pct ? [...above].reverse().find(i => cy(i) < cy(pct) - 5 && cy(i) > cy(pct) - 110) : undefined;
    const time = below.find(i => /^\d{1,3}:[0-5]\d$/.test(i.t.trim()));
    if (!pm || !name || !time) return decline('hero card incomplete');
    const hero = snap(name.t, HEROES(), l => Math.max(2, Math.floor(l / 2)));
    if (!hero) return decline(`hero name not in the roster: "${name.t}"`);
    heroes.push({ hero: hero.toUpperCase(), percent: Number(pm[1]), play_time: time.t.trim() });
  }

  // ---- totals: the number sits just above its label, the AVG PER 10 MIN line just below it.
  // AVG = total x 600 / (summed hero play time), so the average proves the total (and the reverse).
  const mids = [...mid].sort((a, b) => cy(a) - cy(b));
  const LABELS = ['ELIMINATIONS', 'ASSISTS', 'DEATHS'] as const;
  const labelItem = (label: string) => mids.find(i => snap(i.t, [label], () => 3) === label && !/AVG/.test(foldUp(i.t)));
  const readNum = (items: OcrItem[], L: OcrItem) => items.filter(i => /^\d{1,4}$/.test(i.t.trim()) && cy(i) < cy(L) && cy(L) - cy(i) < 110).pop();
  const readAvg = (items: OcrItem[], L: OcrItem) => {
    const a = items.find(i => cy(i) > cy(L) && cy(i) - cy(L) < 75 && /AVG|PER|MIN/.test(foldUp(i.t)));
    const m = a ? a.t.match(/(\d+)\s*[.,]\s*(\d{2})\s*$/) : null;
    return m ? Number(`${m[1]}.${m[2]}`) : null;
  };
  const Ls = LABELS.map(l => labelItem(l));
  if (Ls.some(l => !l)) return decline('totals labels not found');
  let direct = Ls.map(L => { const n = readNum(mids, L!); return n ? Number(n.t.trim()) : null; });
  let avgs = Ls.map(L => readAvg(mids, L!));
  // Third pass for what is missing: tight crops, read big.
  const need: { k: number; kind: 'num' | 'avg' }[] = [];
  Ls.forEach((_, k) => { if (direct[k] == null) need.push({ k, kind: 'num' }); if (avgs[k] == null) need.push({ k, kind: 'avg' }); });
  const third = need.length ? await run(need.map(n => {
    const L = Ls[n.k]!;
    return n.kind === 'num' ? { x: L.x - 20, y: L.y - 100, w: 280, h: 95, scale: 4 } : { x: L.x - 20, y: L.y + 25, w: 460, h: 60, scale: 4 };
  })) : null;
  need.forEach((n, j) => {
    const items = third!.jobs[j].items;
    if (n.kind === 'num') { const v = items.find(i => /^\d{1,4}$/.test(i.t.trim())); if (v) direct[n.k] = Number(v.t.trim()); }
    else { const m = items.map(i => i.t.match(/(\d+)\s*[.,]\s*(\d{2})\s*$/)).find(Boolean); if (m) avgs[n.k] = Number(`${m[1]}.${m[2]}`); }
  });
  // ---- right panel
  const rights = [...right].sort((a, b) => cy(a) - cy(b));
  const all = [...first.jobs[0].items, ...rights];
  const titleRow = first.jobs[0].items.filter(i => Math.abs(cy(i) - cy(hp)) < 25 && i.x > tp.x + 500);
  const mapRaw = (titleRow.sort((a, b) => a.x - b.x)[0]?.t ?? '').trim();
  const mapNames = [...Object.keys(MAPS_BY_NAME), ...EXTRA_MAPS];
  const map = rosterMap(mapRaw) ?? snap(mapRaw, mapNames, l => Math.max(2, Math.floor(l / 3)));
  if (!map) return decline(`map not in the roster: "${mapRaw}"`);
  const resCands = [...first.jobs[0].items, ...rights].filter(i => cy(i) > hp.y + 400 && cy(i) < hp.y + 700 && i.x > tp.x + 700)
    .map(i => ({ i, w: snap(i.t, ['VICTORY', 'DEFEAT', 'DRAW'], () => 2) })).filter(r => r.w);
  const resWords = new Set(resCands.map(r => r.w));
  if (resWords.size !== 1) return decline(resWords.size ? 'result word readings disagree' : 'result word not read');
  const resItem = { w: resCands[0].w! };
  const sc = lineRe(/FINAL\s*SC\w*:?\s*([\dOIL|]+)\s*[VU][S5]\s*([\dOIL|]+)/, all);
  const dt = lineRe(/DATE:?\s*(\d{1,2})\/(\d{1,2})\/(\d{2,4})\s*[-–—]?\s*(\d{1,2}):(\d{2})/, all);
  const gm = rights.map(i => foldUp(i.t).match(/GAME\s*MODE:?\s*(.+)$/)).find(Boolean);
  const gl = lineRe(/GAME\s*LENGTH:?\s*(\d{1,3}:[0-5]\d)/, all);
  if (!sc || !dt || !gm || !gl) return decline('summary lines not read');
  const mode = snap(gm[1], MODES, () => 3);
  if (!mode) return decline(`game mode not read: "${gm[1]}"`);
  const date_text = `${dt.m[1].padStart(2, '0')}/${dt.m[2].padStart(2, '0')}/${dt.m[3]} - ${dt.m[4].padStart(2, '0')}:${dt.m[5]}`;
  const lenSec = parseClock(gl.m[1]);
  if (lenSec == null || lenSec < 30) return decline('game length not valid');

  // ---- arithmetic checks (a failed check declines: the read goes to the fallback)
  const rosterMode = MAPS_BY_NAME[map];
  if (rosterMode && foldUp(rosterMode) !== mode && !(foldUp(rosterMode) === 'CLASH' )) return decline(`mode ${mode} does not fit map ${map} (${rosterMode})`);
  const secs = heroes.map(h => parseClock(h.play_time) ?? 0);
  const sumS = secs.reduce((a, b) => a + b, 0), sumP = heroes.reduce((a, h) => a + h.percent, 0);
  if (sumS > lenSec + 30) return decline('hero play times exceed the game length');
  if (sumP >= 97 && sumP <= 103) {
    // all heroes are shown: each percent must equal its share of the play time
    for (let i = 0; i < heroes.length; i++) if (Math.abs(100 * secs[i] / sumS - heroes[i].percent) > 1.6) return decline('hero percent does not fit play time');
  } else if (sumP > 103) return decline('hero percents above 100');

  // totals: reconcile the direct read with the average.
  // The shown hero times are whole seconds and short heroes may be hidden, so the true base is
  // the summed time plus 0 to 4 s. The shown average is rounded to 0.01.
  const interval = (av: number): [number, number] => [av * (sumS - 1.5) / 600 - 0.005 * sumS / 600, av * (sumS + 4.5) / 600 + 0.005 * sumS / 600];
  const totals: number[] = [];
  for (let k = 0; k < 3; k++) {
    const dv = direct[k], av = avgs[k];
    if (av != null && sumS > 0) {
      const [lo, hi] = interval(av);
      const ints: number[] = []; for (let v = Math.ceil(lo - 1e-9); v <= hi + 1e-9; v++) ints.push(v);
      if (dv != null && ints.includes(dv)) { totals.push(dv); continue; }
      if (dv == null && ints.length === 1) { totals.push(ints[0]); continue; }
      return decline(`${LABELS[k]} ${dv} does not fit AVG PER 10 MIN ${av} (hero time ${sumS}s)`);
    }
    // No AVG PER 10 MIN line read, or no hero time to check it with: nothing proves the total, so the plan reader reads the page.
    return decline(`${LABELS[k]}: AVG PER 10 MIN line not read, total not proven`);
  }
  const [elims, assists, deaths] = totals;

  // the score and the result word must agree (a victory has more points for us)
  const su = Number(toDigits(sc.m[1])), st = Number(toDigits(sc.m[2]));
  const scoreSays = su > st ? 'VICTORY' : su < st ? 'DEFEAT' : 'DRAW';
  if (scoreSays !== resItem.w) return decline(`score ${su}-${st} does not fit the result ${resItem.w}`);

  return ok({
    map: map.toUpperCase(), result: resItem.w.toLowerCase(), score_us: su, score_them: st,
    game_mode: mode, date_text, game_length: gl.m[1], heroes, elims, assists, deaths,
  });
}
