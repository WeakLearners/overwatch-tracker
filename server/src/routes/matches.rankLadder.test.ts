// OW-0018: the rank a match records comes from the ladder of the hero logged (account + role),
// never from the log form's role selector. Over real HTTP, same harness as matches.routes.test.ts.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness, type Harness } from '../test/httpHarness';

let h: Harness;
beforeEach(async () => {
  h = await startHarness();
  await h.put('/api/ranks', { account: 'Pinx', role: 'DPS', rank: 20 });      // G3 in the example
  await h.put('/api/ranks', { account: 'Pinx', role: 'Support', rank: 29 });   // P4
});
afterEach(async () => { await h.close(); });

async function log(body: Record<string, unknown>) {
  const r = await h.post('/api/matches', {
    date: '2026-12-06', time: '12:00', hour: 12, map: 'Ilios', game_type: 'comp', win: true,
    queue_mode: 'comp_role', account: 'Pinx', ...body,
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return { ...(h.db.prepare('SELECT player_rank, player_rank_start FROM matches WHERE id = ?').get(r.body.id) as { player_rank: number | null; player_rank_start: number | null }) };
}
const live = async () => (await h.get('/api/ranks')).body;

describe('rank follows the hero ladder, not the selector', () => {
  test('selector on Support P4, DPS hero logged: records the DPS rank', async () => {
    const m = await log({ hero: 'Ashe', role: 'DPS', rank_ladder: 'Support', player_rank_start: 29, player_rank: 29 });
    assert.deepEqual(m, { player_rank: 20, player_rank_start: 20 });
    assert.deepEqual(await live(), { 'Pinx|DPS': 20, 'Pinx|Support': 29 }, 'the Support ladder is untouched');
  });

  test('a rank-up typed on the form carries to the hero ladder', async () => {
    const m = await log({ hero: 'Ashe', role: 'DPS', rank_ladder: 'Support', player_rank_start: 29, player_rank: 30 });
    assert.deepEqual(m, { player_rank: 21, player_rank_start: 20 });
    assert.equal((await live())['Pinx|DPS'], 21, 'player_ranks follows the new DPS match');
  });

  test('a rank-down at the bottom is clamped, not below 1', async () => {
    await h.put('/api/ranks', { account: 'Pinx', role: 'DPS', rank: 1 });
    const m = await log({ hero: 'Ashe', role: 'DPS', rank_ladder: 'Support', player_rank_start: 29, player_rank: 28 });
    assert.deepEqual(m, { player_rank: 1, player_rank_start: 1 });
  });

  test('matching selector passes the sent values through', async () => {
    const m = await log({ hero: 'Ashe', role: 'DPS', rank_ladder: 'DPS', player_rank_start: 20, player_rank: 21 });
    assert.deepEqual(m, { player_rank: 21, player_rank_start: 20 });
  });

  test('a hero ladder with no stored rank records no rank', async () => {
    const m = await log({ hero: 'Reinhardt', role: 'Tank', rank_ladder: 'Support', player_rank_start: 29, player_rank: 29 });
    assert.deepEqual(m, { player_rank: null, player_rank_start: null });
  });

  test('open queue and quick play are left alone', async () => {
    const open = await log({ hero: 'Ashe', role: 'DPS', queue_mode: 'comp_open', rank_ladder: 'Open', player_rank_start: 25, player_rank: 26 });
    assert.deepEqual(open, { player_rank: 26, player_rank_start: 25 });
    const qp = await log({ hero: 'Ashe', role: 'DPS', queue_mode: 'qp_role', rank_ladder: 'Support', player_rank: null, player_rank_start: null });
    assert.deepEqual(qp, { player_rank: null, player_rank_start: null });
  });

  test('no rank_ladder (older client, API caller): values pass through', async () => {
    const m = await log({ hero: 'Ashe', role: 'DPS', player_rank_start: 29, player_rank: 29 });
    assert.deepEqual(m, { player_rank: 29, player_rank_start: 29 });
  });
});
