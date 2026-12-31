// Rank page parser (the screen after a competitive match: rank emblem, RANK PROGRESS bar, modifier chips, hero SR list).
// Two game layouts exist and both are read: October (RANK PROGRESS bar, modifier chips) and December (adds DRIVE SCORE and a
// n/30 PROGRESS line). Both keep the same fields at the same panel positions; only the hero list moves, and it is found by its labels.
// This page feeds the rank history (player_rank), so every value is read twice or checked against a second source, and any
// disagreement is a decline (the Claude plan reader then reads the page). A silent wrong value is worse than a decline.
import type { RawRank } from '../scoreboardPages';
import { RANK_TIERS } from '../scoreboardPages';
import { HEROES_BY_ROLE } from '../roster';
import type { Glyph, OcrItem, OcrRun } from './engine';
import { foldUp, snap, cy, cx } from './text';
import { type Parsed, ok, decline } from './types';
import { isDigitBlob, classifyGlyph, loadTemplates } from './digits';
import { existsSync } from 'fs';
import path from 'path';

/** The modifier chips the game shows (all seen on stored boards). A chip text that snaps to none of these is an unknown layout: decline. */
export const KNOWN_CHIPS: readonly string[] = [
  'VICTORY', 'DEFEAT', 'DRAW', 'VARIANCE', 'UPHILL BATTLE', 'EXPECTED', 'REVERSAL', 'CONSOLATION', 'DEMOTION PROTECTION', 'DEMOTION', 'PROMOTION',
  'CALIBRATION UP', 'CALIBRATION DOWN', 'NEW MAP', 'LEAVER COMPENSATION',
];
const HEROES = () => Object.values(HEROES_BY_ROLE).flat();

/** A bar-band text that is not a chip but a label drawn on the bar or the banner (role queue). */
const BANNER = /^(DAMAGE|SUPPORT|TANK)$/;


/** The chips named in one text (a text can hold several chips side by side). Whatever is left over must have no word in it, else the text is unknown. */
function chipsIn(t: string): { found: string[]; rest: string } {
  let u = ' ' + foldUp(t).replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ') + ' ';
  const found: string[] = [];
  for (const c of [...KNOWN_CHIPS].sort((a, b) => b.length - a.length)) {
    if (u.includes(' ' + c + ' ')) { found.push(c); u = u.replace(' ' + c + ' ', '  '); }
  }
  if (!found.length) { const c = snap(t.replace(/^\S{1,2}\s+/, ''), KNOWN_CHIPS, l => Math.floor(l / 5)) ?? snap(t, KNOWN_CHIPS, l => Math.floor(l / 5)); if (c) return { found: [c], rest: '' }; }
  return { found, rest: u.replace(/\b[A-Z]{1,2}\b/g, ' ').trim() };
}

/** The signed change value at the end of the bar text, with any icon junk before it ("«-31%", "88-27%", "+33% ›>>"). */
const CHANGE_TAIL = /[+\-−–]\s*\d{1,3}\s*%[\s›>»]*$/;
const pctOf = (t: string): number | null => { const m = t.match(/(\d{1,3})\s*%/); return m ? Number(m[1]) : null; };
const digitsOnly = (t: string) => t.replace(/[Oo]/g, '0').replace(/[Il|]/g, '1').replace(/[^0-9]/g, '');

interface HeroAnchor { name: string; x1: number; y: number }

/** Hero labels ("SOLDIER: 76 SR") of the right-hand list in one read. */
function heroLabels(items: OcrItem[]): HeroAnchor[] | null {
  const out: HeroAnchor[] = [];
  for (const i of items) {
    if (i.x < 2050 || i.x > 2400 || i.y < 480 || i.y > 1160) continue;
    const m = i.t.trim().match(/^(.*?)\s*\bSR\b.{0,3}$/i);
    if (!m) continue;
    const hero = snap(m[1], HEROES(), l => Math.max(1, Math.floor(l / 4)));
    if (!hero) return null; // an "SR" label whose hero is unknown: decline rather than skip a hero
    out.push({ name: hero, x1: i.x + i.w, y: i.y });
  }
  return out.sort((a, b) => a.y - b.y);
}

const num = (s: string): number | null => { const d = digitsOnly(s); return d && d.length <= 5 ? Number(d) : null; };

export const RANK_TEMPLATE_FILE = 'rankDigitTemplates.json';
/** The change number of a hero (its green or red digits and arrow) sits under the SR value. */
export const deltaRect = (l: { x1: number; y: number }) => ({ x: l.x1 - 95, y: l.y + 58, w: 125, h: 52 });
export const deltaGlyphRect = (l: { x1: number; y: number }) => ({ ...deltaRect(l), tint: true });

export interface HeroLabel { y: number; x1: number; name: string; seen: number; xs: number[] }
/** The hero labels of the right-hand list, each seen by at least two of three reads. */
export async function findHeroLabels(run: OcrRun, first: OcrItem[]): Promise<Parsed<HeroLabel[]>> {
  // Hero list. The labels ("SOJOURN SR") are read in three passes (the whole panel and two crops of the column); a hero counts
  // only when at least two passes saw it, and an SR-like number with no label beside it is a decline (a missed hero must not vanish).
  const strip2 = await run([{ x: 2080, y: 470, w: 380, h: 700, scale: 2 }, { x: 2120, y: 470, w: 260, h: 700, scale: 3 }]);
  const passes = [first, strip2.jobs[0].items, strip2.jobs[1].items].map(heroLabels);
  if (passes.some(p => p == null)) return decline('a hero label is not a known hero');
  const clusters: { y: number; x1: number; name: string; seen: number; xs: number[] }[] = [];
  for (const p of passes as HeroAnchor[][]) for (const l of p) {
    const c = clusters.find(k => Math.abs(k.y - l.y) < 40);
    if (!c) clusters.push({ y: l.y, x1: l.x1, name: l.name, seen: 1, xs: [l.x1] });
    else if (c.name !== l.name) return decline('hero label reads disagree');
    else { c.seen++; c.xs.push(l.x1); }
  }
  for (const c of clusters) { c.xs.sort((a, b) => a - b); c.x1 = c.xs[0]; }
  clusters.sort((a, b) => a.y - b.y);
  if (clusters.some(c => c.seen < 2)) return decline('hero list reads disagree');
  for (let k = 1; k < clusters.length; k++) { const gap = clusters[k].y - clusters[k - 1].y; if (gap < 150 || gap > 240) return decline('hero list spacing unusual (a hero may be missed)'); }
  // a big number (an SR value) that no label explains
  for (const i of [...first, ...strip2.jobs[0].items]) {
    if (i.x < 2190 || i.x > 2300 || i.y < 470 || i.y > 1180 || i.h < 28 || !/\d{3,4}\s*$/.test(i.t)) continue;
    if (!clusters.some(c => i.y - c.y > 15 && i.y - c.y < 60) && !clusters.some(c => i.y - c.y >= 60 && i.y - c.y < 110)) return decline('an SR number has no hero label');
  }
  return ok(clusters);
}

/**
 * The SR digits seen as blobs (left to right): as many as the digits read, or one more that is the rank icon. The icon is the LEFTMOST blob, about 15x24, at the
 * left edge of the crop (`left` = the crop's x; icon at 0 px, a first digit at 3 px or more); any other extra blob (for example a digit that both reads dropped: 1133 read as 133) is a problem.
 * `fewerOk`: blobs of a low cut-off (grey heroes) can merge two digits, so fewer blobs than digits is not a problem there; more still is.
 * Returns a reason, or null when the count fits or there is no blob to count.
 */
export function srBlobProblem(blobs: Glyph[], len: number, left: number, fewerOk = false): string | null {
  if (!blobs.length || blobs.length === len || (fewerOk && blobs.length < len)) return null;
  if (blobs.length === len + 1 && isIconLike(blobs[0], left)) return null;
  return `${blobs.length} blobs for ${len} digits: ${blobs.map(g => g.w + 'x' + g.h).join(' ')}`;
}
// Measured on all 166 read boards (white and grey heroes): the icon is always at 0 px (h 23 to 24, w 13 to 16); the first digit of a 4-digit value is at 3 to 9 px
// (a "2" at 3 to 5 px, 16x22; a "1" at 5 to 9 px, 7x21), and of a 3-digit value at 20 px or more. The narrowest gap between the two groups is 3 px, so a blob counts as the icon only at 2 px or less.
const isIconLike = (g: Glyph, left: number) => g.w >= 13 && g.w <= 18 && g.h >= 23 && g.h <= 25 && g.x - left <= 2;

export async function parseRank(run: OcrRun): Promise<Parsed<RawRank>> {
  const first = (await run()).jobs[0].items;
  const words = first.map(i => foldUp(i.t));
  if (!words.some(w => /RANK PROGRESS/.test(w))) return decline('no RANK PROGRESS line (unknown layout)');
  if (!words.some(w => /HIGHER RANKED THAN/.test(w))) return decline('no HIGHER RANKED THAN line (unknown layout)');

  // ---- every value below is read twice: in the whole-panel read and in a larger crop of its own. Two reads must give the same text.
  const crops = await run([
    { x: 1100, y: 840, w: 420, h: 150, scale: 3 },   // rank name under the emblem
    { x: 700, y: 1050, w: 420, h: 60, scale: 3 },    // RANK PROGRESS: n%
    { x: 1470, y: 1065, w: 460, h: 50, scale: 3 },   // HIGHER RANKED THAN n% OF PLAYERS
    { x: 1900, y: 335, w: 640, h: 70, scale: 3 },    // n/30 PROGRESS
    { x: 1195, y: 700, w: 170, h: 170, scale: 3 },   // the division digit in the emblem
  ]);
  const [cName, cProg, cHigher, cReward, cEmblem] = crops.jobs.map(j => j.items);

  // ---- rank name: TIER + division under the emblem
  const tiers = RANK_TIERS.map(t => t.toUpperCase());
  const rankOf = (items: OcrItem[], x0: number, x1: number, y0: number, y1: number) => {
    const found = items.filter(i => i.x > x0 && i.x < x1 && i.y > y0 && i.y < y1).map(i => ({ m: foldUp(i.t).match(/^(\w+)\s*([1-5])$/) })).filter(r => r.m)
      .map(r => ({ tier: snap(r.m![1], tiers, () => 1), div: Number(r.m![2]) })).filter(r => r.tier);
    return found.length === 1 ? `${found[0].tier!.charAt(0)}${found[0].tier!.slice(1).toLowerCase()} ${found[0].div}` : null;
  };
  const rankText = rankOf(first, 1000, 1700, 820, 1010), rank2 = rankOf(cName, 1000, 1700, 820, 1010);
  if (!rankText || rankText !== rank2) return decline(`rank name reads disagree [${rankText}|${rank2}]`);
  // the big digit in the emblem is a third read of the division (when it is read, it must agree)
  const emb = cEmblem.map(i => i.t.replace(/\s/g, '')).filter(t => /^[1-5]$/.test(t));
  if (emb.length > 1 || (emb.length === 1 && emb[0] !== rankText.slice(-1))) return decline('rank emblem digit disagrees with the rank name');

  // ---- progress, percentile, reward
  const progOf = (items: OcrItem[]) => { const p = items.find(i => /RANK PROGRESS/.test(foldUp(i.t))); return p ? (p.t.match(/(-?\s*\d{1,3}\s*%)/)?.[1] ?? '').replace(/\s/g, '') : ''; };
  const progressText = progOf(first);
  if (!/^-?\d{1,3}%$/.test(progressText) || progOf(cProg) !== progressText) return decline('progress value reads disagree or unclear');
  const pctOf2 = (items: OcrItem[]) => { const h = items.find(i => /HIGHER RANKED THAN/.test(foldUp(i.t))); return h ? (h.t.match(/(\d{1,3})\s*%/)?.[0] ?? '').replace(/\s/g, '') : ''; };
  const percentileText = pctOf2(first);
  if (percentileText !== pctOf2(cHigher)) return decline(`percentile reads disagree [${percentileText}|${pctOf2(cHigher)}]`);
  const rewardOf = (items: OcrItem[], minY: number) => { const r = items.find(i => i.x > 1850 && i.y > minY && /PROGRESS/.test(foldUp(i.t))); return r ? (r.t.match(/(\d{1,2})\s*\/\s*(\d{1,3})/)?.[0] ?? '').replace(/\s/g, '') : ''; };
  const rewardText = rewardOf(first.filter(i => i.y > 330 && i.y < 390), 0);
  if (rewardText !== rewardOf(cReward, 0)) return decline(`reward progress reads disagree [${rewardText}|${rewardOf(cReward, 0)}]`);

  // ---- result: the title word (when read) and the VICTORY/DEFEAT/DRAW chip must agree
  const titleItem = first.find(i => i.x < 420 && i.y > 200 && i.y < 340 && i.w > 120 && !/COMPET/.test(foldUp(i.t)));
  const title = titleItem ? snap(titleItem.t.replace(/[!]/g, ''), ['VICTORY', 'DEFEAT', 'DRAW'], l => Math.floor(l / 4)) : null;

  const barRead = await run([{ x: 600, y: 1100, w: 1350, h: 75, scale: 3 }]);
  // ---- chips: the band under the bar. Read twice (whole panel and a 2x crop of the band) and compare.
  // Three reads (the whole panel, the band at 2x and at 3x). A chip counts when two of four reads saw it (the bar crop is the fourth); a chip only one read saw is a decline.
  const band = await run([{ x: 560, y: 1095, w: 1440, h: 165, scale: 2 }, { x: 560, y: 1095, w: 1440, h: 165, scale: 3 }]);
  const chipsOf = (items: OcrItem[]) => {
    const found = new Set<string>(), unknown: string[] = [];
    for (const i of items) {
      if (i.x < 560 || i.x > 2000 || i.y < 1095 || i.y > 1260) continue;
      const t = i.t.trim();
      if (/RANK PROGRESS|HIGHER RANKED|REQUEUE|CONTINUE/.test(foldUp(t)) || CHANGE_TAIL.test(t) || !/[A-Za-z]{3}/.test(t)) continue;
      if (i.h < 20) continue;
      const c = chipsIn(t);
      if (c.rest || !c.found.length) unknown.push(t); else c.found.forEach(x => found.add(x));
    }
    return { found, unknown };
  };
  const reads = [chipsOf(first), chipsOf(band.jobs[0].items), chipsOf(band.jobs[1].items), chipsOf(barRead.jobs[0].items)];
  // unknown text that is only a clipped piece of a chip in one read is not trusted either way; unknown text in two reads is an unknown layout
  const unk = reads.flatMap(r => r.unknown);
  if (unk.length >= 2) return decline(`unknown chip text "${unk[0]}"`);
  const votes = new Map<string, number>();
  for (const r of reads) for (const c of r.found) votes.set(c, (votes.get(c) ?? 0) + 1);
  // the big title word (VICTORY! / DEFEAT) is one more read of the result chip
  if (title && votes.has(title)) votes.set(title, votes.get(title)! + 1);
  const single = [...votes].filter(([, n]) => n === 1).map(([c]) => c);
  if (single.length) return decline(`chip seen in one read only [${single.join(',')}]`);
  const c1 = { found: new Set([...votes].filter(([, n]) => n >= 2).map(([c]) => c)) };
  const chips = [...c1.found];
  const resChips = chips.filter(c => c === 'VICTORY' || c === 'DEFEAT' || c === 'DRAW');
  if (resChips.length !== 1) return decline('result chip not found');
  const result = resChips[0];
  if (title && title !== result) return decline('title and result chip disagree');

  // ---- change chip on the bar: "+33%" / "-31%". Read twice; both reads must give the same value, or both none (some pages show no chip).
  const changeOf = (items: OcrItem[]): string[] | null => {
    const out: string[] = [];
    for (const i of items) {
      if (i.y < 1100 || i.y > 1170 || i.x < 600 || i.x > 1950 || !/\d\s*%/.test(i.t) || /RANK PROGRESS/.test(foldUp(i.t))) continue;
      const m = i.t.replace(/[−–—]/g, '-').match(/([+-])\s*(\d{1,3})\s*%[\s›>»]*$/);
      if (!m) return null;
      out.push(`${m[1]}${m[2]}%`);
    }
    return out;
  };
  const ch1 = changeOf(first), ch2 = changeOf(barRead.jobs[0].items);
  if (!ch1 || !ch2 || ch1.length > 1 || ch1.join() !== ch2.join()) return decline(`bar change reads disagree [${ch1}|${ch2}]`);
  const changeText = ch1[0] ?? '';
  // a gain on a lost match, or a loss on a won one, is a misread
  if (changeText && result !== 'DRAW' && (changeText[0] === '+') !== (result === 'VICTORY')) return decline('change sign does not fit the result');

  // ---- points: the big total top right, and the tag beside it ("VICTORY: +10"), which only a win shows (the small "100" under it is a fixed number).
  const pts = await run([{ x: 2270, y: 195, w: 270, h: 110, scale: 2 }, { x: 1500, y: 222, w: 780, h: 60, scale: 3 }]);
  const totalOf = (items: OcrItem[]) => items.map(i => i.t.match(/(\d{3,5})\s*$/)?.[1]).filter(Boolean) as string[];
  const t1 = totalOf(first.filter(i => i.x > 2250 && i.y > 195 && i.y < 300 && i.h > 55)), t2 = totalOf(pts.jobs[0].items.filter(i => i.h > 40));
  if (t1.length !== 1 || t2.length !== 1 || t1[0] !== t2[0]) return decline(`points total reads disagree [${t1}|${t2}]`);
  const pointsTotal = t1[0];
  // The tag names its cause: "VICTORY: +10", "NEW MAP: +10", "PROGRESS COMPLETION: +100". Any text in the tag zone must parse as such a tag, else decline.
  let tagBad = false;
  const tagOf = (items: OcrItem[]) => items.filter(i => i.x > 1500 && i.x < 2300 && i.y > 215 && i.y < 285 && /[A-Za-z]{3}/.test(i.t)).map(i => {
    const m = i.t.replace(/[−–—]/g, '-').match(/^[A-Za-z ]+:\s*([+\-]\d+)\s*$/);
    if (!m) tagBad = true;
    return m ? m[1] : '';
  });
  const g1 = tagOf(first), g2 = tagOf(pts.jobs[1].items);
  if (tagBad) return decline('text in the points tag zone is not a signed tag');
  if (g1.length !== g2.length || g1.length > 1 || (g1.length && g1[0] !== g2[0])) return decline(`points tag reads disagree [${g1}|${g2}]`);
  const pointsChange = g1[0] ?? '';

  const found = await findHeroLabels(run, first);
  if (!found.ok) return decline(found.reason);
  const labels = found.value;
  const heroes: RawRank['heroes'] = [];
  if (labels.length) {
    const jobs = labels.flatMap(l => [
      { x: l.x1 - 76, y: l.y + 26, w: 88, h: 52, scale: 3, mode: 3 },
      { x: l.x1 - 76, y: l.y + 26, w: 88, h: 52, scale: 2, mode: 3 },
      { ...deltaRect(l), scale: 3, mode: 2 },
      { ...deltaRect(l), scale: 2, mode: 2 },
    ]);
    const tints = labels.map(deltaRect);
    const srRect = (l: { x1: number; y: number }) => ({ x: l.x1 - 76, y: l.y + 26, w: 88, h: 52 });
    const r = await run(jobs, [], [...labels.map(deltaGlyphRect), ...labels.map(srRect), ...labels.map(l => ({ ...srRect(l), low: 110 }))], tints);
    const tpl = existsSync(path.join(__dirname, RANK_TEMPLATE_FILE)) ? loadTemplates(RANK_TEMPLATE_FILE) : null;
    for (let k = 0; k < labels.length; k++) {
      const read = (j: number) => { const items = r.jobs[k * 4 + j].items; return items.length ? items.map(i => i.t).join(' ') : ''; };
      const sr1 = num(read(0)), sr2 = num(read(1));
      if (sr1 == null || sr1 !== sr2 || sr1 < 100 || sr1 > 5000) return decline(`hero ${k}: SR reads disagree or unclear [${read(0)}|${read(1)}] x1=${Math.round(labels[k].x1)} y=${Math.round(labels[k].y)}`);
      // The SR digits are also counted as blobs: the count must equal the digits read, and a blob too wide or too tall (a glare over the number) is a decline.
      // The rank icon beside the number (about 15x24, at the left end of the crop) can be one more blob, and only a blob with the icon's size and place is
      // accepted as that extra one: a dropped digit read the same way by both reads (1133 read as 133) leaves a narrow digit blob in that place and declines.
      // Heroes not played are grey and dim: the near-white blobs are empty, so a lower cut-off (the last glyph rectangles) gives the blobs.
      const srBlobs = r.glyphs![labels.length + k], srLow = r.glyphs![2 * labels.length + k];
      if (srBlobs.some(g => g.w > 30 || g.h > 40)) return decline(`hero ${k}: something bright covers the SR number`);
      const digitBlobsOf = (bl: Glyph[]) => bl.filter(g => g.h >= 18 && g.h <= 24 && g.w >= 4).sort((a, b) => a.x - b.x);
      const bright = digitBlobsOf(srBlobs);
      const cropLeft = labels[k].x1 - 76;
      const srBad = bright.length ? srBlobProblem(bright, String(sr1).length, cropLeft) : srBlobProblem(digitBlobsOf(srLow), String(sr1).length, cropLeft, true);
      if (srBad) return decline(`hero ${k}: SR digit blobs (${srBad}) against the value ${sr1}`);
      const [green, red] = r.tints![k];
      const marked = green + red;
      let change = '';
      if (marked >= 40) {
        if (green > 0 && red > 0 && Math.min(green, red) * 4 > Math.max(green, red)) return decline(`hero ${k}: change colour unclear`);
        // The change number: read by the digit shapes, and by Vision twice. A Vision read that disagrees with the shapes is a decline;
        // a lone digit that Vision drops is read by shape alone.
        const blobs = r.glyphs![k].filter(isDigitBlob);
        const shape = tpl && blobs.length >= 1 && blobs.length <= 3 ? blobs.map(g => classifyGlyph(g, tpl)) : null;
        const shapeNum = shape && shape.every(d => d != null) ? Number(shape.join('')) : null;
        const v = [num(read(2)), num(read(3))].filter(x => x != null) as number[];
        let d1: number | null = null;
        if (shapeNum != null) { const agree = v.filter(x => x === shapeNum).length; if (!v.length || (agree >= 1 && agree >= v.length - agree)) d1 = shapeNum; }
        else if (v.length === 2 && v[0] === v[1]) d1 = v[0];
        if (d1 == null || d1 < 1 || d1 > 999) return decline(`hero ${k}: change reads disagree or unclear [${read(2)}|${read(3)}] shape=${shape?.join('') ?? 'none'} g${green} r${red}`);
        // The sign comes from the colour (green gain, red loss) and is checked against the arrow shape: a gain arrow points up, a loss arrow down.
        const arrow = r.glyphs![k].filter(g => !isDigitBlob(g) && g.w >= 8 && g.h >= 3 && g.h <= 11).sort((a, b) => a.x - b.x)[0];
        if (!arrow) return decline(`hero ${k}: change arrow not found`);
        // extent (leftmost to rightmost lit cell) of the first and the last three rows of the arrow blob: a "v" is wide on top, a "^" wide at the bottom
        const extent = (from: number, to: number) => { let lo = 8, hi = -1; for (let y = from; y < to; y++) for (let x = 0; x < 8; x++) if (arrow.bits[y * 8 + x] > 100) { lo = Math.min(lo, x); hi = Math.max(hi, x); } return hi < lo ? 0 : hi - lo + 1; };
        const top = extent(0, 3), bottom = extent(9, 12);
        const arrowUp = bottom > top;
        if (top === bottom || arrowUp !== (green > red)) return decline(`hero ${k}: arrow shape and colour disagree top=${top} bottom=${bottom} green=${green} red=${red}`);
        change = `${green > red ? '+' : '-'}${d1}`;
      } else if (marked > 8) return decline(`hero ${k}: change mark unclear`);
      heroes.push({ name: labels[k].name.toUpperCase(), sr: String(sr1), change });
    }
  }

  return ok({
    result, rank_text: rankText, progress_text: progressText, change_text: changeText, percentile_text: percentileText,
    modifiers: chips, points_total: pointsTotal, points_change: pointsChange, reward_progress: rewardText, heroes,
  });
}
void cy; void cx; void BANNER; void pctOf;
