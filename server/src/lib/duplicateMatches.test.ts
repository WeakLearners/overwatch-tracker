import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { getDb, closeDb } from '../db/schema';
import { insertMatch, insertHeroSlot } from '../test/dbFixtures';
import { findDuplicateMatches, describeDuplicateMatches } from './duplicateMatches';
import { buildReport } from '../scripts/nightlyReport';

let tmpPath: string;
let db: ReturnType<typeof getDb>;

beforeEach(() => {
  tmpPath = path.join(os.tmpdir(), `overwatch-dupes-test-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
  db = getDb(tmpPath);
});
afterEach(() => {
  closeDb();
  for (const f of [tmpPath, `${tmpPath}-wal`, `${tmpPath}-shm`]) if (fs.existsSync(f)) fs.unlinkSync(f);
});

const TODAY = '2026-12-23';
function addMatch(hero: string, time: string, win: 0 | 1, stamp = '2026-12-23 10:00:00'): number {
  const id = insertMatch(db, { date: TODAY, time, hero, role: 'dps', win } as any);
  insertHeroSlot(db, { match_id: id, slot: 1, hero, role: 'dps' } as any);
  db.prepare('UPDATE matches SET created_at = :s WHERE id = :id').run({ s: stamp, id });
  return id;
}

describe('findDuplicateMatches', () => {
  test('a clean set gives 0 groups', () => {
    addMatch('Ashe', '2026-12-23T09:00:00', 1);
    addMatch('Ashe', '2026-12-23T09:30:00', 0);
    addMatch('Cassidy', '2026-12-23T10:00:00', 1);
    assert.deepEqual(findDuplicateMatches(db), []);
    assert.equal(describeDuplicateMatches([]), null);
  });

  test('one copy gives one group with both ids', () => {
    const a = addMatch('Ashe', '2026-12-23T09:00:00', 1);
    addMatch('Cassidy', '2026-12-23T10:00:00', 1);
    const b = addMatch('Ashe', '2026-12-23T09:00:00', 1);
    assert.deepEqual(findDuplicateMatches(db), [{ ids: [a, b] }]);
  });

  test('a different hero row means no duplicate', () => {
    const a = addMatch('Ashe', '2026-12-23T09:00:00', 1);
    const b = addMatch('Ashe', '2026-12-23T09:00:00', 1);
    insertHeroSlot(db, { match_id: b, slot: 2, hero: 'Cassidy', role: 'dps' } as any);
    assert.equal(a < b, true);
    assert.deepEqual(findDuplicateMatches(db), []);
  });

  test('a different column value means no duplicate', () => {
    addMatch('Ashe', '2026-12-23T09:00:00', 1);
    addMatch('Ashe', '2026-12-23T09:00:00', 0);
    assert.deepEqual(findDuplicateMatches(db), []);
  });

  test('it only reads: the row count does not change', () => {
    addMatch('Ashe', '2026-12-23T09:00:00', 1);
    addMatch('Ashe', '2026-12-23T09:00:00', 1);
    findDuplicateMatches(db);
    const n = db.prepare('SELECT COUNT(*) n FROM matches').get() as { n: number };
    assert.equal(n.n, 2);
  });
});

describe('nightly report line', () => {
  test('the report has the line with a copy and no line without one', () => {
    addMatch('Ashe', '2026-12-23T09:00:00', 1);
    const clean = buildReport(db, TODAY);
    assert.ok(clean && !clean.includes('Duplicate matches'));
    addMatch('Ashe', '2026-12-23T09:00:00', 1);
    const dirty = buildReport(db, TODAY);
    assert.ok(dirty && dirty.includes('*Duplicate matches:* 1 groups (1 extra copies)'));
  });
});
