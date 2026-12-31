import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { DatabaseSync } from 'node:sqlite';
import { getDb, closeDb } from '../db/schema';
import type { ParsedScoreboard } from '../lib/scoreboard';
import { selectOcrRows, run } from './reparseScoreboards';

let dir: string, dbPath: string;
const sha = (p: string) => crypto.createHash('sha1').update(fs.readFileSync(p)).digest('hex');
const logs: string[] = [];
const log = (l: string) => logs.push(l);
const stub = (hero: string): any => async () => ({ is_scoreboard: true, rows: [], page_type: 'personal', personal: { hero, tiles: [] } } as ParsedScoreboard);

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reparse-')); dbPath = path.join(dir, 'copy.db'); logs.length = 0; });
afterEach(() => { closeDb(); fs.rmSync(dir, { recursive: true, force: true }); });

/** Two groups. Group A (older): a marked Summary and a marked Personal page. Group B (newer): an unmarked Summary. */
function seed() {
  const db = getDb(dbPath);
  const grp = db.prepare(`INSERT INTO scoreboard_groups (state, summary_mtime, last_mtime) VALUES ('live', ?, ?)`);
  const a = Number(grp.run('2026-12-01T10:00:00.000Z', '2026-12-01T10:05:00.000Z').lastInsertRowid);
  const b = Number(grp.run('2026-12-02T10:00:00.000Z', '2026-12-02T10:05:00.000Z').lastInsertRowid);
  const ins = db.prepare(`INSERT INTO match_scoreboards (file_path, file_mtime, status, reason, raw_json, page_type, group_id, page_hero) VALUES (?, ?, 'unmatched', 'waiting', ?, ?, ?, ?)`);
  const f = (n: string) => { const p = path.join(dir, n); fs.writeFileSync(p, 'x'); return p; };
  const mark = (t: string) => JSON.stringify({ is_scoreboard: true, page_type: t, reader: 'ocr' });
  const sumA = Number(ins.run(f('a-sum.png'), '2026-12-01T10:00:00.000Z', mark('summary'), 'summary', a, null).lastInsertRowid);
  const perA = Number(ins.run(f('a-per.png'), '2026-12-01T10:03:00.000Z', mark('personal'), 'personal', a, 'Sojourn').lastInsertRowid);
  ins.run(f('b-sum.png'), '2026-12-02T10:00:00.000Z', JSON.stringify({ is_scoreboard: true, page_type: 'summary' }), 'summary', b, null);
  closeDb();
  return { a, b, sumA, perA };
}
const members = (g: number) => (new DatabaseSync(dbPath, { readOnly: true }).prepare(`SELECT id FROM match_scoreboards WHERE group_id = ? ORDER BY id`).all(g) as any[]).map(r => r.id);

describe('reparseScoreboards --ocr-marked', () => {
  test('selectOcrRows finds the rows with the OCR marker and no others', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE match_scoreboards (id INTEGER PRIMARY KEY, file_path TEXT, file_mtime TEXT, status TEXT, page_type TEXT, match_id INTEGER, group_id INTEGER, page_hero TEXT, reason TEXT, raw_json TEXT)`);
    const ins = db.prepare(`INSERT INTO match_scoreboards (file_path, file_mtime, status, page_type, raw_json) VALUES (?, '2026-12-01T00:00:00.000Z', 'matched', 'summary', ?)`);
    ins.run('a.png', JSON.stringify({ is_scoreboard: true, page_type: 'summary', reader: 'ocr' }));
    ins.run('b.png', JSON.stringify({ is_scoreboard: true, page_type: 'summary' }));
    ins.run('c.png', null);
    ins.run('d.png', JSON.stringify({ is_scoreboard: true, page_type: 'personal', reader: 'ocr', rows: [] }));
    assert.deepEqual(selectOcrRows(db).map(r => r.file_path), ['a.png', 'd.png']);
  });

  test('a missing database path is refused and nothing is created', async () => {
    const missing = path.join(dir, 'nope', 'x.db');
    assert.equal(await run(['--ocr-marked'], { OVERWATCH_DB_PATH: missing }, stub('SOJOURN'), log), 2);
    assert.equal(await run(['--ocr-marked', '--apply'], { OVERWATCH_DB_PATH: missing }, stub('SOJOURN'), log), 2);
    assert.equal(await run(['1', '2'], { OVERWATCH_DB_PATH: missing }, stub('SOJOURN'), log), 2);
    assert.equal(fs.existsSync(path.dirname(missing)), false);
  });

  test('the dry run lists the marked rows and leaves the file bytes unchanged', async () => {
    seed();
    const before = sha(dbPath);
    assert.equal(await run(['--ocr-marked'], { OVERWATCH_DB_PATH: dbPath }, stub('SOJOURN'), log), 0);
    assert.equal(sha(dbPath), before);
    assert.ok(logs.some(l => /2 rows carry/.test(l)));
    assert.ok(logs.some(l => /dry run/.test(l)));
  });

  test('--apply without OVERWATCH_DB_PATH refuses and never reads', async () => {
    let calls = 0;
    const reader: any = async () => { calls++; return { is_scoreboard: false, rows: [] }; };
    seed(); // an existing database at the DEFAULT path: --apply still refuses, because the path was not set explicitly
    const before = sha(dbPath);
    assert.equal(await run(['--ocr-marked', '--apply'], {}, reader, log, dbPath), 2);
    assert.equal(calls, 0);
    assert.equal(sha(dbPath), before);
    assert.equal(await run(['--ocr-marked'], {}, reader, log, dbPath), 0, 'the read-only dry run may use the default path');
  });

  test('--apply skips the Summary row (its group stays whole) and re-reads the Personal row in its own group', async () => {
    const { a, b, sumA, perA } = seed();
    assert.deepEqual(members(a), [sumA, perA]);
    assert.equal(await run(['--ocr-marked', '--apply'], { OVERWATCH_DB_PATH: dbPath }, stub('SOJOURN'), log), 0);
    assert.ok(logs.some(l => new RegExp(`board ${sumA}: skipped \\(summary`).test(l)), logs.join('\n'));
    assert.deepEqual(members(a), [sumA, perA], 'group A keeps both pages');
    const ro = new DatabaseSync(dbPath, { readOnly: true });
    assert.equal((ro.prepare(`SELECT COUNT(*) AS n FROM scoreboard_groups`).get() as any).n, 2, 'no new group');
    const per = ro.prepare(`SELECT group_id, raw_json FROM match_scoreboards WHERE id = ?`).get(perA) as any;
    assert.equal(per.group_id, a, 'the Personal page stays in its own (older) group, not the newest');
    assert.ok(!/"reader":"ocr"/.test(per.raw_json), 'the marker is gone after the plan reader re-read');
    assert.equal(members(b).length, 1);
    const sum = ro.prepare(`SELECT raw_json FROM match_scoreboards WHERE id = ?`).get(sumA) as any;
    assert.ok(/"reader":"ocr"/.test(sum.raw_json), 'the skipped Summary row is untouched');
  });

  test('a Personal re-read that gives another hero is skipped', async () => {
    const { perA } = seed();
    assert.equal(await run(['--ocr-marked', '--apply'], { OVERWATCH_DB_PATH: dbPath }, stub('ASHE'), log), 0);
    assert.ok(logs.some(l => new RegExp(`board ${perA}: skipped \\(hero`).test(l)));
  });
});
