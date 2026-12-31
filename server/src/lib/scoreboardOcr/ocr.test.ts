// Unit tests for the OCR parsers and the reader choice. All OCR input is synthetic JSON: no Vision call, so the suite runs anywhere.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import type { OcrEngine, OcrItem, OcrResult, OcrJob, Rect } from './engine';
import { bindRun } from './engine';
import { parseSummary } from './summary';
import { parsePersonal } from './personal';
import { detectPage, litTab } from './detect';
import { makeOcrReader } from './reader';
import { snap, unLookalike, foldUp } from './text';
import type { ParsedScoreboard } from '../scoreboard';

const it = (t: string, x: number, y: number, w = 100, h = 30): OcrItem => ({ t, c: 1, x, y, w, h });
const panel = { x: 0, y: 100, w: 2560, h: 1440 };
const res = (jobs: OcrItem[][], colors: number[][] = []): OcrResult => ({ panel, jobs: jobs.map(items => ({ rect: [], items })), colors });

/** A Summary page: two heroes (06:00 and 04:00, so 60% and 40%), 10 min 0 s of play time = 600 s. */
function summaryEngine(over: { elims?: string | null; result?: string; mode?: string } = {}): OcrEngine {
  const first = [it('HEROES PLAYED', 115, 250), it('TOTAL PERFORMANCE', 925, 250), it('NEPAL', 1730, 250)];
  const left = [
    it('SOJOURN', 350, 370), it('60%', 350, 430), it('PERCENT PLAYED', 350, 470), it('06:00', 350, 525), it('PLAY TIME', 350, 560),
    it('ASHE', 350, 690), it('40%', 350, 750), it('PERCENT PLAYED', 350, 790), it('04:00', 350, 845), it('PLAY TIME', 350, 880),
  ];
  const mid = [
    ...(over.elims === null ? [] : [it(over.elims ?? '20', 1183, 420)]), it('ELIMINATIONS', 1180, 484), it('AVG PER 10 MIN: 20.00', 1183, 521),
    it('3', 1183, 740), it('ASSISTS', 1180, 780), it('AVG PER 10 MIN: 3.00', 1183, 815),
    it('10', 1183, 1060), it('DEATHS', 1180, 1120), it('AVG PER 10 MIN: 10.00', 1183, 1160),
  ];
  const right = [
    it(over.result ?? 'VICTORY', 1778, 818), it('• FINAL SCORE: 2 VS 1', 1775, 897), it('• DATE: 12/03/26 - 14:44', 1775, 938),
    it(`• GAME MODE: ${over.mode ?? 'CONTROL'}`, 1775, 975), it('• GAME LENGTH: 11:00', 1775, 1012),
  ];
  return async (_img, jobs: OcrJob[]) => jobs.length === 0 ? res([first]) : jobs.length === 3 ? res([left, mid, right]) : res(jobs.map(() => []));
}

describe('Summary parser', () => {
  test('reads every field and proves the totals with the averages', async () => {
    const r = await parseSummary(bindRun('x.png', summaryEngine()));
    assert.ok(r.ok);
    if (!r.ok) return;
    assert.deepEqual({ map: r.value.map, result: r.value.result, s: [r.value.score_us, r.value.score_them], mode: r.value.game_mode, t: [r.value.elims, r.value.assists, r.value.deaths] },
      { map: 'NEPAL', result: 'victory', s: [2, 1], mode: 'CONTROL', t: [20, 3, 10] });
    assert.deepEqual(r.value.heroes, [{ hero: 'SOJOURN', percent: 60, play_time: '06:00' }, { hero: 'ASHE', percent: 40, play_time: '04:00' }]);
    assert.equal(r.value.date_text, '12/03/26 - 14:44');
  });
  test('a total Vision dropped is derived from its average, not guessed', async () => {
    const r = await parseSummary(bindRun('x.png', summaryEngine({ elims: null })));
    assert.ok(r.ok && r.value.elims === 20);
  });
  test('a total that does not fit its average declines', async () => {
    const r = await parseSummary(bindRun('x.png', summaryEngine({ elims: '26' })));
    assert.ok(!r.ok && /ELIMINATIONS/.test(r.reason));
  });
  test('a game mode that does not fit the map declines', async () => {
    const r = await parseSummary(bindRun('x.png', summaryEngine({ mode: 'ESCORT' })));
    assert.ok(!r.ok && /does not fit map/.test(r.reason));
  });
  test('a misread result word is snapped to the closest result', async () => {
    const r = await parseSummary(bindRun('x.png', summaryEngine({ result: 'VICTORV' })));
    assert.ok(r.ok && r.value.result === 'victory');
  });
  test('no headers means decline', async () => {
    const r = await parseSummary(bindRun('x.png', async () => res([[it('HELLO', 10, 10)]])));
    assert.ok(!r.ok);
  });
});

/** A Personal page for SOJOURN with 10:00 of play time: weapon accuracy 40% (career best) and 6 final blows, 600 s so average = value. */
function personalEngine(opts: { finalBlows?: string; barGreen?: boolean } = {}): OcrEngine {
  const col0 = [it('SOJOURN', 758, 320), it('50%', 755, 380), it('PERCENT PLAYED', 755, 424), it('10:00', 755, 476), it('PLAY TIME', 759, 510), it('0', 781, 700), it('SOLO KILLS', 778, 750), it('AVG PER 10 MIN: 0.00', 781, 790)];
  const col1 = [it('40%', 1429, 350), it('WEAPON ACCURACY', 1425, 406), it('AVG PER 10 MIN: 40%', 1429, 447), it('NEW CAREER BEST!', 1444, 487), it(opts.finalBlows ?? '6', 1433, 700), it('FINAL BLOWS', 1429, 750), it('AVG PER 10 MIN: 6.00', 1429, 790)];
  return async (_img, jobs: OcrJob[], colors: Rect[]) => {
    if (colors.length) return res([], colors.map((_, i) => (i === 0 ? [30, 200, 40] : i === 1 ? [200, 110, 20] : [200, 110, 20])));
    return jobs.length === 3 ? res([col0, col1, []]) : res(jobs.map(() => []));
  };
}
// Note: column 0 holds SOLO KILLS (bar orange); column 1 holds weapon accuracy (green, career best) and final blows (orange).

describe('Personal parser', () => {
  test('reads the hero, the tiles and the career-best badge', async () => {
    const eng: OcrEngine = async (img, jobs, colors) => {
      if (colors.length) return res([], [[200, 110, 20], [30, 200, 40], [200, 110, 20]]); // solo kills, weapon accuracy, final blows
      return personalEngine()(img, jobs, colors);
    };
    const r = await parsePersonal(bindRun('x.png', eng));
    assert.ok(r.ok, r.ok ? '' : r.reason);
    if (!r.ok) return;
    assert.equal(r.value.hero, 'SOJOURN');
    assert.deepEqual(r.value.tiles.map(t => [t.label, t.value, t.per10, t.career_best]), [
      ['SOLO KILLS', '0', '0.00', false], ['WEAPON ACCURACY', '40%', '40%', true], ['FINAL BLOWS', '6', '6.00', false],
    ]);
  });
  test('badge text and bar colour that disagree decline', async () => {
    const eng: OcrEngine = async (img, jobs, colors) => (colors.length ? res([], [[200, 110, 20], [200, 110, 20], [200, 110, 20]]) : personalEngine()(img, jobs, colors));
    const r = await parsePersonal(bindRun('x.png', eng));
    assert.ok(!r.ok && /badge and bar colour disagree/.test(r.reason));
  });
  test('a value that breaks the shared play time declines', async () => {
    const eng: OcrEngine = async (img, jobs, colors) => (colors.length ? res([], [[200, 110, 20], [30, 200, 40], [200, 110, 20]]) : personalEngine({ finalBlows: '9' })(img, jobs, colors));
    const r = await parsePersonal(bindRun('x.png', eng));
    assert.ok(!r.ok);
  });
  test('an unknown tile label declines (the Claude reader learns it)', async () => {
    const eng: OcrEngine = async (_i, jobs) => (jobs.length === 3 ? res([[it('SOJOURN', 758, 320), it('50%', 755, 380), it('PERCENT PLAYED', 755, 424), it('10:00', 755, 476), it('PLAY TIME', 759, 510)], [it('5', 1433, 700), it('MADE UP STAT', 1429, 750)], []]) : res(jobs.map(() => [])));
    const r = await parsePersonal(bindRun('x.png', eng));
    assert.ok(!r.ok && /unknown tile label/.test(r.reason));
  });
});

describe('page detection', () => {
  test('the lit tab wins, not the word', () => {
    assert.equal(litTab([[30, 34, 49], [0, 170, 255], [30, 34, 49]]), 'teams');
    assert.equal(litTab([[32, 107, 169], [30, 34, 49], [31, 75, 131]]), 'summary'); // old colour; the third is a hover
    assert.equal(litTab([[30, 34, 49], [30, 34, 49], [30, 34, 49]]), null);
  });
  test('summary words with another tab lit is not a summary', async () => {
    const first = res([[it('HEROES PLAYED', 115, 250), it('TOTAL PERFORMANCE', 925, 250)]]);
    const run = bindRun('x.png', async () => res([], [[30, 34, 49], [0, 170, 255], [30, 34, 49]]));
    assert.equal(await detectPage(run, first), 'other');
  });
  test('rank screen', async () => {
    const run = bindRun('x.png', async () => res([], [[30, 34, 49], [30, 34, 49], [30, 34, 49]]));
    assert.equal(await detectPage(run, res([[it('RANK PROGRESS: 36%', 400, 600)]])), 'rank');
  });
});

describe('text helpers', () => {
  test('look-alike letters fold to Latin', () => assert.equal(foldUp('ZXQUILT'.replace('X','Х').replace('T','Т')), 'ZXQUILT'));
  test('snap takes the closest entry and refuses a tie', () => {
    assert.equal(snap('ZENYAITTH', ['ZENYATTA', 'ASHE']), 'ZENYATTA');
    assert.equal(snap('ABX', ['ABC', 'ABD'], () => 2), null);
    assert.equal(snap('QQQQQQ', ['ZENYATTA']), null);
  });
  test('unLookalike leaves Latin alone', () => assert.equal(unLookalike('DEFEAT'), 'DEFEAT'));
});

describe('reader choice', () => {
  const FALLBACK: ParsedScoreboard = { is_scoreboard: true, rows: [], page_type: 'other' };
  const fallback = async () => FALLBACK;
  // A summary image: tab colours say Summary is lit.
  const summaryImage: OcrEngine = async (img, jobs, colors) => (colors.length ? res([], [[0, 170, 255], [30, 34, 49], [30, 34, 49]]) : summaryEngine()(img, jobs, colors));
  const logs: string[] = [];
  const mk = (o: Partial<Parameters<typeof makeOcrReader>[0]> = {}) => makeOcrReader({ fallback, available: () => true, log: l => logs.push(l), engine: summaryImage, ...o });

  test('a passed page type reads by OCR', async () => {
    const got = await mk({ passed: new Set(['summary']) })('x.png');
    assert.equal(got.page_type, 'summary');
    assert.equal(got.summary?.map, 'NEPAL');
    assert.deepEqual(got.rows, []);
  });
  test('a page type that has not passed goes to the plan reader', async () => {
    const got = await mk({ passed: new Set(['personal']) })('x.png');
    assert.equal(got, FALLBACK);
  });
  test('a declined page goes to the plan reader and logs why', async () => {
    logs.length = 0;
    const bad: OcrEngine = async (img, jobs, colors) => (colors.length ? summaryImage(img, jobs, colors) : jobs.length === 3 ? res([[], [], []]) : summaryImage(img, jobs, colors));
    const got = await mk({ passed: new Set(['summary']), engine: bad })('x.png');
    assert.equal(got, FALLBACK);
    assert.ok(logs.some(l => /declined a summary page/.test(l)));
  });
  test('a missing OCR binary falls back with one log line', async () => {
    logs.length = 0;
    const r = mk({ available: () => false });
    await r('a.png'); await r('b.png');
    assert.equal(logs.length, 1);
    assert.match(logs[0], /OCR helper not available/);
  });
  test('an engine that throws (timeout, crash) falls back', async () => {
    logs.length = 0;
    const got = await mk({ engine: async () => { throw new Error('ocr helper failed: timed out after 20s'); } })('x.png');
    assert.equal(got, FALLBACK);
    assert.ok(logs.some(l => /timed out/.test(l)));
  });
  test('the default passed list holds only gated page types', async () => {
    const { OCR_PASSED_PAGES } = await import('./index');
    assert.ok(OCR_PASSED_PAGES.has('summary'));
    assert.ok(!OCR_PASSED_PAGES.has('rank'));
  });
});
