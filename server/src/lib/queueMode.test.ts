// OW-0019: four queue modes. A Quickplay Open match must never count as competitive.
// Pins the helpers and every read path that used to test `!== 'qp_role'`.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { isQP, isComp, isOpenQueue, isStudyQueueMode, IS_COMP_SQL, ALL_QUEUE_MODES } from './queueMode';
import { startHarness, type Harness } from '../test/httpHarness';
import { insertMatch } from '../test/dbFixtures';

describe('queue-mode helpers', () => {
  test('every mode is exactly one of QP or comp', () => {
    for (const m of ALL_QUEUE_MODES) assert.notEqual(isQP(m), isComp(m), m);
    assert.deepEqual([...ALL_QUEUE_MODES].filter(isQP), ['qp_role', 'qp_open']);
    assert.deepEqual([...ALL_QUEUE_MODES].filter(isOpenQueue), ['qp_open', 'comp_open']);
    assert.deepEqual([...ALL_QUEUE_MODES], ['qp_role', 'qp_open', 'comp_role', 'comp_role_6v6', 'comp_open']);
    assert.equal(isComp('comp_role_6v6'), true);
    assert.equal(isStudyQueueMode('comp_role_6v6'), true);
  });
  test('qp_open earns no study credit; a missing mode reads as comp_role', () => {
    assert.equal(isStudyQueueMode('qp_open'), false);
    assert.equal(isStudyQueueMode('qp_role'), false);
    assert.equal(isStudyQueueMode('comp_open'), true);
    assert.equal(isStudyQueueMode(null), true);
  });
});

let h: Harness;
beforeEach(async () => { h = await startHarness(); });
afterEach(async () => { await h.close(); });

describe('a qp_open match is not competitive', () => {
  test('the study SQL fragment drops it', () => {
    insertMatch(h.db, { date: '2026-09-12', hero: 'Ashe', role: 'DPS', win: 1, queue_mode: 'qp_open' });
    insertMatch(h.db, { date: '2026-09-12', hero: 'Ashe', role: 'DPS', win: 1, queue_mode: 'comp_open' });
    const n = (h.db.prepare(`SELECT COUNT(*) n FROM matches m WHERE ${IS_COMP_SQL}`).get() as { n: number }).n;
    assert.equal(n, 1);
  });
  test('a comp_role_6v6 match is competitive in the study SQL', () => {
    insertMatch(h.db, { date: '2026-09-12', hero: 'Ashe', role: 'DPS', win: 1, queue_mode: 'comp_role_6v6' });
    const n = (h.db.prepare(`SELECT COUNT(*) n FROM matches m WHERE ${IS_COMP_SQL}`).get() as { n: number }).n;
    assert.equal(n, 1);
  });
  test('the hourly win rate counts it as QP, never comp', async () => {
    insertMatch(h.db, { date: '2026-09-12', hour: 12, hero: 'Ashe', role: 'DPS', win: 1, queue_mode: 'qp_open' });
    insertMatch(h.db, { date: '2026-09-12', hour: 12, hero: 'Ashe', role: 'DPS', win: 0, queue_mode: 'comp_role' });
    const r = (await h.get('/api/stats/by-hour')).body.find((x: any) => x.hour === 12);
    assert.equal(r.qp_games, 1);
    assert.equal(r.comp_games, 1);
    assert.equal(r.comp_win_rate, 0);
  });
  test('it earns no sens-study credit', async () => {
    const set = await h.post('/api/blind/sets', { hero: 'Ashe', batch_size: 5, senses: [2.0, 3.0] });
    assert.equal(set.status, 200);
    const m = await h.post('/api/matches', { date: '2026-09-12', time: '12:00', hour: 12, map: 'Ilios', game_type: 'qp', win: true, queue_mode: 'qp_open', hero: 'Ashe', role: 'DPS' });
    assert.equal(m.status, 200, JSON.stringify(m.body));
    await h.post('/api/aim', { match_id: m.body.id, heroes: [{ hero: 'Ashe', duration_min: 10, overall_acc: 40 }] });
    const n = (h.db.prepare('SELECT COUNT(*) n FROM blind_credits WHERE match_id = ?').get(m.body.id) as { n: number }).n;
    assert.equal(n, 0);
  });
  test('the server accepts qp_open as a queue_mode filter', async () => {
    assert.equal((await h.get('/api/stats/map-voting?queue_mode=qp_open')).status, 200);
  });
});
