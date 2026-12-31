// Tests of the Rank page parser on synthetic OCR JSON. A crop job returns the items of the base page that lie inside the crop,
// so every parser pass sees a consistent page without a Vision call.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import type { OcrEngine, OcrItem, OcrJob, OcrResult, Rect, Glyph } from './engine';
import { bindRun } from './engine';
import { parseRank, srBlobProblem } from './rank';
import { normRank } from '../scoreboardPages';

const it = (t: string, x: number, y: number, w = 100, h = 30): OcrItem => ({ t, c: 1, x, y, w, h });
const panel = { x: 0, y: 100, w: 2560, h: 1440 };
const inside = (i: OcrItem, j: Rect) => i.x + i.w / 2 >= j.x && i.x + i.w / 2 < j.x + j.w && i.y + i.h / 2 >= j.y && i.y + i.h / 2 < j.y + j.h;
const blob = (x: number, y: number, w: number, h: number, bits: number[] = new Array(96).fill(255)): Glyph => ({ x, y, w, h, bits });
/** An arrow bitmap: wide on top (a "v", a loss) or wide at the bottom (a "^", a gain). */
const arrowBits = (up: boolean): number[] => { const b = new Array(96).fill(0); for (let y = 0; y < 12; y++) for (let x = 0; x < 8; x++) { const w = up ? 1 + Math.floor(y * 7 / 11) : 8 - Math.floor(y * 7 / 11); const lo = Math.floor((8 - w) / 2); if (x >= lo && x < lo + w) b[y * 8 + x] = 255; } return b; };

interface Page { items: OcrItem[]; tints: number[][]; glyphs: Record<string, Glyph[]> }
/** An October-layout victory page with two heroes: one with a gain, one with no change shown. */
function page(over: { chips?: string[]; change?: string; result?: string; tag?: string | null; tint?: number[]; arrowUp?: boolean; srBlobs?: number; srIcon?: boolean; srDim?: boolean; srValue?: number } = {}): Page {
  const chips = over.chips ?? ['VARIANCE', 'VICTORY'];
  const items = [
    it('COMPETITIVE', 80, 160, 600, 120), it(over.result ?? 'VICTORY!', 86, 238, 275, 89),
    ...(over.tag === null ? [] : [it(over.tag ?? 'VICTORY: +10', 2065, 238, 149, 26)]),
    it('2605', 2321, 211, 172, 76), it('V 100', 2399, 317, 81, 30), it('3/30 PROGRESS', 1987, 361, 167, 22),
    it('SOLDIER: 76 SR', 2154, 621, 156, 23), it('• 1421', 2199, 655, 108, 33), it('~ 96', 2250, 690, 60, 23),
    it('ASHE SR', 2221, 807, 90, 23), it('• 1000', 2199, 841, 108, 33),
    it('PLATINUM 3', 1164, 852, 244, 77), it('RANK PROGRESS: 25%', 726, 1064, 316, 34), it('HIGHER RANKED THAN 50% OF PLAYERS', 1492, 1079, 409, 22),
    ...(over.change === '' ? [] : [it(over.change ?? '+44% »>>', 871, 1127, 119, 34)]),
    ...chips.map((c, k) => it(`• ${c}`, 600 + 200 * k, 1190, 150, 30)),
    it('REQUEUE', 1064, 1295, 134, 34),
  ];
  const sr = over.srBlobs ?? 4;
  const digits = (x1: number, n: number, icon = false) => [...(icon ? [blob(x1 - 76, 0, 15, 24)] : []), ...Array.from({ length: n }, (_, k) => blob(x1 - 5 - 16 * (n - k), 0, 7, 21))];
  return {
    items,
    tints: [over.tint ?? [220, 0, 6500], [0, 0, 6500]],
    glyphs: { delta0: [blob(2262, 0, 12, 6, arrowBits(over.arrowUp ?? true)), blob(2280, 0, 12, 16), blob(2297, 0, 12, 16)], delta1: [], sr0: over.srDim ? [] : digits(2310, sr, over.srIcon), sr0low: over.srDim ? digits(2310, sr, over.srIcon) : [], sr1: digits(2310, 4), sr1low: [] },
  };
}

function engineOf(p: Page, tamper?: (jobs: OcrJob[], out: OcrResult) => void): OcrEngine {
  return async (_img, jobs, _colors, glyphs = [], tints = []) => {
    const out: OcrResult = {
      panel, colors: [],
      jobs: (jobs.length ? jobs : [{ x: 0, y: 0, w: 2560, h: 1440, scale: 1 }]).map(j => ({ rect: [], items: p.items.filter(i => inside(i, j)) })),
      glyphs: glyphs.map((_, k) => (k === 0 ? p.glyphs.delta0 : k === 1 ? p.glyphs.delta1 : k === 2 ? p.glyphs.sr0 : k === 3 ? p.glyphs.sr1 : k === 4 ? p.glyphs.sr0low : p.glyphs.sr1low)),
      tints: tints.map((_, k) => p.tints[k] ?? [0, 0, 6500]),
    };
    tamper?.(jobs, out);
    return out;
  };
}
const read = (p: Page, tamper?: (jobs: OcrJob[], out: OcrResult) => void) => parseRank(bindRun('x.png', engineOf(p, tamper)));

describe('Rank parser', () => {
  test('reads a victory page with a gain and a hero with no change', async () => {
    const r = await read(page());
    assert.ok(r.ok, r.ok ? '' : r.reason);
    if (!r.ok) return;
    assert.deepEqual({ res: r.value.result, rank: r.value.rank_text, prog: r.value.progress_text, ch: r.value.change_text, pct: r.value.percentile_text, tot: r.value.points_total, tag: r.value.points_change, rw: r.value.reward_progress },
      { res: 'VICTORY', rank: 'Platinum 3', prog: '25%', ch: '+44%', pct: '50%', tot: '2605', tag: '+10', rw: '3/30' });
    assert.deepEqual([...r.value.modifiers].sort(), ['VARIANCE', 'VICTORY']);
    assert.deepEqual(r.value.heroes, [{ name: 'SOLDIER: 76', sr: '1421', change: '+96' }, { name: 'ASHE', sr: '1000', change: '' }]);
    const n = normRank(r.value);
    assert.equal(n.rankInt, 18, 'Platinum 3 is rung 18 (Bronze 5 = 1)');
    assert.equal(n.deltaPct, 44);
  });
  test('a defeat page has no points tag: points_change stays empty', async () => {
    const r = await read(page({ result: 'DEFEAT', chips: ['DEFEAT', 'VARIANCE'], change: '«-31%', tag: null, tint: [0, 220, 6500], arrowUp: false }));
    assert.ok(r.ok, r.ok ? '' : r.reason);
    if (r.ok) { assert.equal(r.value.points_change, ''); assert.equal(r.value.change_text, '-31%'); assert.equal(r.value.heroes[0].change, '-96'); }
  });
  test('a page with no change chip gives an empty change', async () => {
    const r = await read(page({ change: '' }));
    assert.ok(r.ok && r.value.change_text === '');
  });
  test('a tag with another cause (NEW MAP) is read as the points change', async () => {
    const r = await read(page({ tag: 'NEW MAP: +10' }));
    assert.ok(r.ok && r.value.points_change === '+10');
  });
  test('an unknown chip text declines', async () => {
    const r = await read(page({ chips: ['VICTORY', 'SURPRISE BONUS'] }));
    assert.ok(!r.ok, 'must decline');
  });
  test('a gain on a lost match declines', async () => {
    const r = await read(page({ result: 'DEFEAT', chips: ['DEFEAT'] }));
    assert.ok(!r.ok && /sign does not fit/.test(r.reason), r.ok ? 'read' : r.reason);
  });
  test('a rank name that the two reads give differently declines', async () => {
    const r = await read(page(), (jobs, out) => jobs.forEach((j, n) => { if (j.x === 1100 && j.y === 840) out.jobs[n].items = [it('PLATINUM 5', 1164, 852, 244, 77)]; }));
    assert.ok(!r.ok && /rank name reads disagree/.test(r.reason));
  });
  test('an SR value whose digit count differs from the blobs declines', async () => {
    const r = await read(page({ srBlobs: 2 }));
    assert.ok(!r.ok && /SR digit blobs/.test(r.reason), r.ok ? 'read' : r.reason);
  });
  test('the rank icon is accepted as the one extra blob only when it sits left of the digits with the icon size', async () => {
    assert.ok((await read(page({ srBlobs: 4, srIcon: true }))).ok, 'icon + 4 digits');
  });
  test('1133 read as 133 by both reads, four digit blobs: declines', async () => {
    const r = await read(page({ srBlobs: 4 }), (jobs, out) => jobs.forEach((j, n) => { if (j.mode === 3) out.jobs[n].items = out.jobs[n].items.map(i => (/1421/.test(i.t) ? { ...i, t: '• 421' } : i)); }));
    assert.ok(!r.ok && /SR digit blobs/.test(r.reason), r.ok ? 'read' : r.reason);
  });
  test('a grey (dim) hero: the lower cut-off blobs get the same check', async () => {
    assert.ok((await read(page({ srBlobs: 4, srDim: true }))).ok, 'dim, 4 blobs, 4 digits');
    const r = await read(page({ srBlobs: 5, srDim: true }));
    assert.ok(!r.ok && /SR digit blobs/.test(r.reason), r.ok ? 'read' : r.reason);
  });
  test('an arrow whose shape disagrees with the colour declines', async () => {
    const r = await read(page({ arrowUp: false }));
    assert.ok(!r.ok && /arrow shape and colour disagree/.test(r.reason), r.ok ? 'read' : r.reason);
  });
  test('a screen with no RANK PROGRESS line is an unknown layout', async () => {
    const p = page(); p.items = p.items.filter(i => !/RANK PROGRESS/.test(i.t));
    const r = await read(p);
    assert.ok(!r.ok && /unknown layout/.test(r.reason));
  });
  test('a hero label whose name is not a hero declines', async () => {
    const p = page(); p.items.push(it('ZZZZZZZZ SR', 2154, 990, 156, 23));
    const r = await read(p);
    assert.ok(!r.ok);
  });
});

describe('SR blob check (srBlobProblem): shapes measured on the stored boards', () => {
  const L = 2234; // the crop's left edge
  const g = (dx: number, w: number, h: number) => ({ x: L + dx, y: 0, w, h, bits: [] as number[] });
  const icon = g(0, 15, 24), greyIcon = g(0, 16, 24);
  const d3 = [g(20, 14, 21), g(38, 14, 21), g(56, 14, 21)]; // a 3-digit value
  test('a normal 3-digit SR passes with or without the icon, white or grey', () => {
    assert.equal(srBlobProblem(d3, 3, L), null);
    assert.equal(srBlobProblem([icon, ...d3], 3, L), null);
    assert.equal(srBlobProblem([greyIcon, ...d3], 3, L, true), null);
  });
  test('2461 read as 461: the leading "2" (16x22 at 3 px) is not the icon, so four blobs for three digits decline', () => {
    assert.ok(srBlobProblem([g(3, 16, 22), ...d3], 3, L));
    assert.ok(srBlobProblem([g(5, 14, 22), ...d3], 3, L), 'a "2" at 5 px');
  });
  test('1133 read as 133: the leading "1" (7x21 at 6 px) declines', () => {
    assert.ok(srBlobProblem([g(6, 7, 21), ...d3], 3, L));
  });
  test('3xxx, 4xxx and 5xxx: no such 4-digit value is on a stored board, so the same position rule is shown with a wide digit at 3 px', () => {
    for (const w of [14, 15, 16]) assert.ok(srBlobProblem([g(3, w, 23), ...d3], 3, L), `w ${w}`);
  });
  test('an icon-sized blob that is not at the left edge, or not tall enough, is not the icon', () => {
    assert.ok(srBlobProblem([g(3, 15, 24), ...d3], 3, L));
    assert.ok(srBlobProblem([g(0, 15, 22), ...d3], 3, L));
  });
});
