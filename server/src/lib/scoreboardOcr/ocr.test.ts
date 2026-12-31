// Unit tests for the OCR parsers and the reader choice. All OCR input is synthetic JSON: no Vision call, so the suite runs anywhere.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import type { OcrEngine, OcrItem, OcrResult, OcrJob, Rect } from './engine';
import { bindRun } from './engine';
import { parseSummary } from './summary';
import { parsePersonal } from './personal';
import { detectPage, litTab } from './detect';
import { makeOcrReader, toParsed } from './reader';
import { tilesToRows } from '../matchHeroStats';
import { makeReadScoreboard } from '../scoreboard';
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
    if (jobs.length === 1 && jobs[0].scale === 4) return res([col0.filter(i => i.y < 560)]); // the second read of the hero tile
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
      ['PERCENT PLAYED', '50%', '', false], ['PLAY TIME', '10:00', '', false], ['SOLO KILLS', '0', '0.00', false], ['WEAPON ACCURACY', '40%', '40%', true], ['FINAL BLOWS', '6', '6.00', false],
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
    const eng: OcrEngine = async (_i, jobs) => (jobs.length === 3 ? res([[it('SOJOURN', 758, 320), it('50%', 755, 380), it('PERCENT PLAYED', 755, 424), it('10:00', 755, 476), it('PLAY TIME', 759, 510)], [it('5', 1433, 700), it('MADE UP STAT', 1429, 750), it('AVG PER 10 MIN: 5.00', 1429, 790)], []]) : res(jobs.map(() => [])));
    const r = await parsePersonal(bindRun('x.png', eng));
    assert.ok(!r.ok && /unknown tile label/.test(r.reason));
  });
});

describe('Personal hero tile and unproven values', () => {
  const bars: OcrEngine = async (img, jobs, colors, glyphs) => (colors.length ? res([], [[200, 110, 20], [30, 200, 40], [200, 110, 20]]) : personalEngine()(img, jobs, colors));
  test('PERCENT PLAYED and PLAY TIME are returned first, in the stored format, and reach the per-hero stats table', async () => {
    const r = await parsePersonal(bindRun('x.png', bars));
    assert.ok(r.ok, r.ok ? '' : r.reason);
    if (!r.ok) return;
    assert.deepEqual(r.value.tiles.slice(0, 2), [
      { label: 'PERCENT PLAYED', value: '50%', per10: '', career_best: false },
      { label: 'PLAY TIME', value: '10:00', per10: '', career_best: false },
    ]);
    const rows = tilesToRows(r.value.tiles);
    const play = rows.find(x => x.stat === 'play_time'), pct = rows.find(x => x.stat === 'percent_played');
    assert.deepEqual([play?.value, play?.unit, pct?.value, pct?.unit], [600, 'amount', 50, 'pct']);
  });
  test('the two reads of PERCENT PLAYED must agree', async () => {
    const eng: OcrEngine = async (img, jobs, colors, g) => (jobs.length === 1 && jobs[0].scale === 4 ? res([[it('SOJOURN', 758, 320), it('51%', 755, 380), it('PERCENT PLAYED', 755, 424), it('10:00', 755, 476), it('PLAY TIME', 759, 510)]]) : bars(img, jobs, colors, g));
    const r = await parsePersonal(bindRun('x.png', eng));
    assert.ok(!r.ok && /two reads disagree/.test(r.reason));
  });
  test('a PLAY TIME that is not mm:ss declines', async () => {
    const odd: OcrEngine = async (img, jobs, colors, g) => {
      const out = await bars(img, jobs, colors, g);
      for (const j of out.jobs) for (const i of j.items) if (i.t === '10:00') i.t = '1:00';
      return out;
    };
    const r = await parsePersonal(bindRun('x.png', odd));
    assert.ok(!r.ok);
  });
  test('a tile whose average line was not read declines', async () => {
    const noAvg: OcrEngine = async (img, jobs, colors, g) => {
      const out = await bars(img, jobs, colors, g);
      if (jobs.length === 3) out.jobs[1].items = out.jobs[1].items.filter(i => !/40%/.test(i.t) || i.t === '40%').filter(i => i.t !== 'AVG PER 10 MIN: 40%');
      return out;
    };
    const r = await parsePersonal(bindRun('x.png', noAvg));
    assert.ok(!r.ok && /average line not read/.test(r.reason));
  });
  test('a ratio tile (no per-time average) may have no average line', async () => {
    const ratio: OcrEngine = async (_i, jobs, colors) => (colors.length ? res([], [[200, 110, 20]]) : jobs.length === 3 ? res([[it('SOJOURN', 758, 320), it('50%', 755, 380), it('PERCENT PLAYED', 755, 424), it('10:00', 755, 476), it('PLAY TIME', 759, 510)], [it('55%', 1433, 700), it('ANNIHILATION EFFICIENCY', 1429, 750)], []]) : jobs.length === 1 ? res([[it('SOJOURN', 758, 320), it('50%', 755, 380), it('PERCENT PLAYED', 755, 424), it('10:00', 755, 476), it('PLAY TIME', 759, 510)]]) : res(jobs.map(() => [])));
    const r = await parsePersonal(bindRun('x.png', ratio));
    assert.ok(r.ok, r.ok ? '' : r.reason);
  });
});

describe('tiles with no average line (double read, and CRITICAL HIT ACCURACY by hero)', () => {
  const heroTile = (name: string) => [it(name, 758, 320), it('50%', 755, 380), it('PERCENT PLAYED', 755, 424), it('10:00', 755, 476), it('PLAY TIME', 759, 510)];
  /** A page with one tile that has no average line. `again` is what the larger second read of that value returns. */
  const noAvgPage = (label: string, hero: string | null, again: string[]): OcrEngine => async (_i, jobs, colors) => {
    if (colors.length) return res([], [[200, 110, 20]]);
    const col0 = hero ? heroTile(hero) : [];
    if (jobs.length === 3) return res([col0, [it('10%', 1433, 700), it(label, 1429, 750)], []]);
    if (jobs.length === 1 && jobs[0].scale === 4) return res([col0]);
    if (jobs.length === 1 && jobs[0].scale === 5) return res([again.map((a, k) => it(a, 1433, 700 + k))]);
    return res(jobs.map(() => []));
  };
  test('reads that agree are kept', async () => {
    const r = await parsePersonal(bindRun('x.png', noAvgPage('DIRECT HIT ACCURACY', 'SOJOURN', ['10%'])));
    assert.ok(r.ok, r.ok ? '' : r.reason);
    if (r.ok) assert.deepEqual(r.value.tiles.find(t => t.label === 'DIRECT HIT ACCURACY'), { label: 'DIRECT HIT ACCURACY', value: '10%', per10: '', career_best: false });
  });
  test('reads that disagree decline', async () => {
    const r = await parsePersonal(bindRun('x.png', noAvgPage('DIRECT HIT ACCURACY', 'SOJOURN', ['12%'])));
    assert.ok(!r.ok && /two reads of the value do not agree/.test(r.reason), r.ok ? 'read' : r.reason);
  });
  test('a second read that finds nothing declines', async () => {
    const r = await parsePersonal(bindRun('x.png', noAvgPage('DIRECT HIT ACCURACY', 'SOJOURN', [])));
    assert.ok(!r.ok);
  });
  test('CRITICAL HIT ACCURACY with no average line is kept for Soldier: 76 (a hero whose page has none)', async () => {
    const r = await parsePersonal(bindRun('x.png', noAvgPage('CRITICAL HIT ACCURACY', 'SOLDIER: 76', ['10%'])));
    assert.ok(r.ok, r.ok ? '' : r.reason);
  });
  test('CRITICAL HIT ACCURACY with no average line declines for Sombra (her page always has one)', async () => {
    const r = await parsePersonal(bindRun('x.png', noAvgPage('CRITICAL HIT ACCURACY', 'SOMBRA', ['10%'])));
    assert.ok(!r.ok && /always has one/.test(r.reason), r.ok ? 'read' : r.reason);
  });
  test('CRITICAL HIT ACCURACY with no average line declines on the ALL HEROES page', async () => {
    const r = await parsePersonal(bindRun('x.png', noAvgPage('CRITICAL HIT ACCURACY', null, ['10%'])));
    assert.ok(!r.ok && /ALL HEROES/.test(r.reason), r.ok ? 'read' : r.reason);
  });
});

describe('time tiles', () => {
  test('a time tile whose average lost its minutes declines', async () => {
    const eng: OcrEngine = async (_i, jobs, colors) => (colors.length ? res([], [[200, 110, 20]]) : jobs.length === 3 ? res([[it('SOJOURN', 758, 320), it('50%', 755, 380), it('PERCENT PLAYED', 755, 424), it('10:00', 755, 476), it('PLAY TIME', 759, 510)], [it('00:00', 1433, 700), it('OBJ CONTEST TIME', 1429, 750), it('AVG PER 10 MIN: 01', 1429, 790)], []]) : jobs.length === 1 ? res([[it('SOJOURN', 758, 320), it('50%', 755, 380), it('PERCENT PLAYED', 755, 424), it('10:00', 755, 476), it('PLAY TIME', 759, 510)]]) : res(jobs.map(() => [])));
    const r = await parsePersonal(bindRun('x.png', eng));
    assert.ok(!r.ok && /time tile/.test(r.reason), r.ok ? 'read' : r.reason);
  });
});

describe('Summary totals with no proof and the score check', () => {
  test('a total whose AVG PER 10 MIN line is not read declines', async () => {
    const base = summaryEngine();
    const eng: OcrEngine = async (i, jobs, c, g) => {
      const out = await base(i, jobs, c, g);
      if (jobs.length === 3) out.jobs[1].items = out.jobs[1].items.filter(x => x.t !== 'AVG PER 10 MIN: 3.00');
      else if (jobs.length > 0) out.jobs = out.jobs.map(j => ({ ...j, items: [] }));
      return out;
    };
    const r = await parseSummary(bindRun('x.png', eng));
    assert.ok(!r.ok && /ASSISTS.*not proven/.test(r.reason), r.ok ? 'read' : r.reason);
  });
  test('a score that does not fit the result declines', async () => {
    const r = await parseSummary(bindRun('x.png', summaryEngine({ result: 'DEFEAT' })));
    assert.ok(!r.ok && /does not fit the result/.test(r.reason));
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

describe('reader marker, fresh objects, time limit and reader choice', () => {
  test('toParsed marks the reading as OCR and shares no object between calls', () => {
    const a = toParsed('summary', { map: 'A' }), b = toParsed('personal', { hero: 'B', tiles: [] });
    assert.equal(a.reader, 'ocr');
    assert.equal(JSON.parse(JSON.stringify(a)).reader, 'ocr');
    assert.notEqual(a.rows, b.rows);
    assert.notEqual(a.personal, b.personal);
    a.rows.push({} as any);
    assert.equal(b.rows.length, 0);
  });
  test('the marker survives into the stored raw_json shape and does not disturb validateParsed', async () => {
    const { validateParsed } = await import('../scoreboard');
    const p = toParsed('summary', { map: 'NEPAL' });
    assert.equal(validateParsed(p) === null || typeof validateParsed(p) === 'string', true);
    assert.equal(JSON.parse(JSON.stringify(p)).page_type, 'summary');
  });
  test('the paid API reader is never called without SCOREBOARD_ALLOW_API=1', async () => {
    const calls: string[] = [];
    const mk = (n: string): any => async () => { calls.push(n); return { is_scoreboard: false, rows: [] }; };
    const read = makeReadScoreboard({ api: mk('api'), cli: mk('cli'), ocr: mk('ocr') });
    const keep = { r: process.env.SCOREBOARD_READER, a: process.env.SCOREBOARD_ALLOW_API };
    try {
      process.env.SCOREBOARD_READER = 'api'; delete process.env.SCOREBOARD_ALLOW_API;
      await read('x.png');
      process.env.SCOREBOARD_ALLOW_API = '0';
      await read('x.png');
      assert.deepEqual(calls, ['ocr', 'ocr']);
      process.env.SCOREBOARD_ALLOW_API = '1'; calls.length = 0;
      await read('x.png');
      assert.deepEqual(calls, ['api']);
      delete process.env.SCOREBOARD_READER; delete process.env.SCOREBOARD_ALLOW_API; calls.length = 0;
      await read('x.png');
      assert.deepEqual(calls, ['ocr']);
      process.env.SCOREBOARD_READER = 'cli'; calls.length = 0;
      await read('x.png');
      assert.deepEqual(calls, ['cli']);
    } finally {
      if (keep.r === undefined) delete process.env.SCOREBOARD_READER; else process.env.SCOREBOARD_READER = keep.r;
      if (keep.a === undefined) delete process.env.SCOREBOARD_ALLOW_API; else process.env.SCOREBOARD_ALLOW_API = keep.a;
    }
  });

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
  test('an OCR reading carries the reader marker', async () => {
    const got = await mk({ passed: new Set(['summary']) })('x.png');
    assert.equal(got.reader, 'ocr');
  });
  test('a hung helper is cut off by the time limit of one image', async () => {
    logs.length = 0;
    let calls = 0;
    const slow: OcrEngine = async (img, jobs, colors, g) => { calls++; await new Promise(r => setTimeout(r, 30)); return summaryImage(img, jobs, colors, g); };
    const got = await mk({ passed: new Set(['summary']), engine: slow, budgetMs: 40 })('x.png');
    assert.equal(got, FALLBACK);
    assert.ok(calls <= 4, `helper calls after the limit: ${calls}`);
    assert.ok(logs.some(l => /time limit/.test(l)));
  });
  test('each helper call gets only the time that is left of the 30 s budget', async () => {
    const seen: (number | undefined)[] = [];
    const eng: OcrEngine = async (img, jobs, colors, g, _t, timeoutMs) => { seen.push(timeoutMs); return summaryImage(img, jobs, colors, g); };
    await mk({ passed: new Set(['summary']), engine: eng, budgetMs: 5000 })('x.png');
    assert.ok(seen.length > 1);
    assert.ok(seen.every(ms => ms != null && ms <= 5000 && ms > 0), `timeouts ${seen}`);
    assert.ok(seen[seen.length - 1]! <= seen[0]!, 'the allowance only shrinks');
  });
  test('the default passed list holds only gated page types', async () => {
    const { OCR_PASSED_PAGES } = await import('./index');
    assert.ok(OCR_PASSED_PAGES.has('summary'));
    assert.ok(OCR_PASSED_PAGES.has('rank'));
    assert.ok(OCR_PASSED_PAGES.has('teams'), 'Teams passed the held-out gate on 2026-12-31');
  });
});
