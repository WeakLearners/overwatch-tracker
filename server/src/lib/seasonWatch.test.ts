// The daily season check records what it saw and never touches seasons.json.
import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-watch-'));
process.env.OW_DATA_DIR = tmp;

import { localDate, runSeasonCheck, dismissPending, clearPending, watchView, readWatch } from './seasonWatch';
import type { Season } from './seasons';

const seasons: Season[] = [{ label: '2026 S4', start: '2026-08-11', end: '2026-10-06' }, { label: '2026 S5', start: '2026-10-06', end: null }];
const page = (...ns: [number, string][]) => async () => ns.map(([n, name]) => `<h3>Season ${n}: ${name}</h3>`).join('');
const stateFile = path.join(tmp, 'season-watch.json');
beforeEach(() => { fs.rmSync(stateFile, { force: true }); });

describe('runSeasonCheck', () => {
  test('same season: no pending, the old-season date is kept', async () => {
    const s = await runSeasonCheck('2026-12-08', page([5, 'A Grim Doctrine']), seasons);
    assert.equal(s.pending, null);
    assert.deepEqual(s.lastCheck?.ok, true);
    assert.equal(s.lastOld?.date, '2026-12-08');
  });
  test('a new season records first-seen and the last check that still showed the old one; seasons.json is never written', async () => {
    fs.writeFileSync(path.join(tmp, 'seasons.json'), 'UNTOUCHED');
    await runSeasonCheck('2026-12-08', page([5, 'Grim Doc']), seasons);
    const s = await runSeasonCheck('2026-12-09', page([6, 'Chasing Shadows'], [5, 'Grim Doc']), seasons);
    assert.equal(s.pending?.number, 6);
    assert.equal(s.pending?.firstSeen, '2026-12-09');
    assert.equal(s.pending?.lastSeenPrevious, '2026-12-08');
    assert.equal(fs.readFileSync(path.join(tmp, 'seasons.json'), 'utf8'), 'UNTOUCHED');
    assert.equal(watchView(seasons).pending?.label, '2026 S6');
  });
  test('a later check keeps first-seen; dismissal lasts only until the next check that still finds it', async () => {
    await runSeasonCheck('2026-12-09', page([6, 'Xenon']), seasons);
    assert.equal(dismissPending(6), true);
    assert.equal(watchView(seasons).pending?.dismissed, true);
    const s = await runSeasonCheck('2026-12-10', page([6, 'Xenon']), seasons);
    assert.equal(s.pending?.firstSeen, '2026-12-09');
    assert.equal(s.pending?.dismissed, false);
    assert.equal(dismissPending(7), false);
  });
  test('first run with no earlier check: lastSeenPrevious is null', async () => {
    assert.equal((await runSeasonCheck('2026-12-09', page([6, 'Xenon']), seasons)).pending?.lastSeenPrevious, null);
  });
  test('a failed fetch or a changed layout is stored, and an earlier pending season survives', async () => {
    await runSeasonCheck('2026-12-09', page([6, 'Xenon']), seasons);
    let s = await runSeasonCheck('2026-12-10', async () => { throw new Error('HTTP 503'); }, seasons);
    assert.equal(s.lastCheck?.ok, false);
    assert.match(s.lastCheck?.error ?? '', /HTTP 503/);
    assert.equal(s.pending?.number, 6);
    s = await runSeasonCheck('2026-12-11', async () => '<html>new layout</html>', seasons);
    assert.match(s.lastCheck?.error ?? '', /layout changed/);
  });
  test('year rollover: 2026 S6 open, page shows Season 6 and Season 1 -> pending 2027 S1', async () => {
    const t: Season[] = [{ label: '2026 S6', start: '2026-12-09', end: null }];
    const s = await runSeasonCheck('2027-02-10', page([6, 'Old'], [1, 'New']), t);
    assert.equal(watchView(t).pending?.label, '2027 S1');
    assert.equal(s.pending?.number, 1);
  });
  test('once the season is in the table the view hides it, and clearPending empties it', async () => {
    await runSeasonCheck('2026-12-09', page([6, 'Xenon']), seasons);
    const done: Season[] = [{ ...seasons[0] }, { ...seasons[1], end: '2026-12-09' }, { label: '2026 S6', start: '2026-12-09', end: null }];
    assert.equal(watchView(done).pending, null);
    clearPending();
    assert.equal(readWatch().pending, null);
  });
});

test('the date is the local calendar date, not UTC: 20:00 EST on 9 Dec is still 2026-12-09', () => {
  const tz = process.env.TZ;
  process.env.TZ = 'America/New_York';
  try {
    const evening = new Date('2026-12-10T01:00:00Z');       // 20:00 EST on 9 Dec = 01:00 UTC on 10 Dec
    assert.equal(evening.toISOString().slice(0, 10), '2026-12-10');
    assert.equal(localDate(evening), '2026-12-09');
    assert.equal(localDate(new Date('2027-01-01T03:00:00Z')), '2026-12-31');   // New Year's Eve evening keeps the old year
  } finally { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz; }
});
