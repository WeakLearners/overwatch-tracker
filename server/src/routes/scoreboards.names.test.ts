// An unresolved Teams board keeps every name in raw_json for a re-resolve. Dismissing it by hand removes them (invented names only).
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness, type Harness } from '../test/httpHarness';

let h: Harness;
beforeEach(async () => { h = await startHarness(); });
afterEach(async () => { await h.close(); });

const RAW = JSON.stringify({ is_scoreboard: true, rows: ['Quillbert', 'Marzipan', 'Tobiasz'].map((n, i) => ({ team: i ? 'them' : 'us', role: 'dps', is_self: i === 0, player_name: n, e: 1, a: 1, d: 1, dmg: 1, h: 0, mit: 0 })) });
const names = (id: number) => (JSON.parse((h.db.prepare(`SELECT raw_json FROM match_scoreboards WHERE id = ?`).get(id) as any).raw_json).rows as any[]).map(r => r.player_name);

describe('POST /api/scoreboards/:id/dismiss', () => {
  test('a Teams board in error loses every name when dismissed by hand', async () => {
    const id = Number(h.db.prepare(`INSERT INTO match_scoreboards (file_path, file_mtime, status, reason, raw_json, page_type) VALUES ('/x/e.png', '2026-12-01T00:00:00.000Z', 'error', 'self row: no row on the top team has a known account name', ?, 'teams')`).run(RAW).lastInsertRowid);
    assert.deepEqual(names(id), ['Quillbert', 'Marzipan', 'Tobiasz']);
    const r = await h.post(`/api/scoreboards/${id}/dismiss`);
    assert.equal(r.status, 200);
    assert.equal((h.db.prepare(`SELECT status FROM match_scoreboards WHERE id = ?`).get(id) as any).status, 'dismissed');
    assert.deepEqual(names(id), ['', '', '']);
  });
});
