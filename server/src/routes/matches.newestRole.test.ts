// OW-0017: GET /api/matches/newest-comp-role names the role of the newest competitive match.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness, type Harness } from '../test/httpHarness';

let h: Harness;
beforeEach(async () => { h = await startHarness(); });
afterEach(async () => { await h.close(); });

const log = (body: Record<string, unknown>) => h.post('/api/matches', {
  date: '2026-12-06', hour: 12, map: 'Ilios', game_type: 'comp', win: true, queue_mode: 'comp_role', account: 'Pinx', ...body,
});

describe('newest comp role', () => {
  test('no competitive match gives null', async () => {
    assert.equal((await h.get('/api/matches/newest-comp-role')).body.role, null);
  });

  test('follows the newest comp match and ignores quickplay', async () => {
    await log({ time: '10:00', hero: 'Ashe', role: 'DPS' });
    await log({ time: '11:00', hero: 'Ana', role: 'Support' });
    await log({ time: '12:00', hero: 'Ashe', role: 'DPS', queue_mode: 'qp_role', game_type: 'qp' });
    assert.equal((await h.get('/api/matches/newest-comp-role')).body.role, 'Support');
    await log({ time: '13:00', hero: 'Ashe', role: 'DPS' });
    assert.equal((await h.get('/api/matches/newest-comp-role')).body.role, 'DPS');
  });
});
