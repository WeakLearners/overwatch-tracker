// Tier 3: GET/PUT /api/config over real HTTP (see test/httpHarness.ts) —
// field registry Phase 1 (modular-tracking-roadmap.md). Covers the default
// state, a plain toggle, the dependency auto-enable, the refused disable,
// and the sens-study lock.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness, type Harness } from '../test/httpHarness';
import { insertBlindSet } from '../test/dbFixtures';

let h: Harness;

beforeEach(async () => { h = await startHarness(); });
afterEach(async () => { await h.close(); });

describe('GET /api/config', () => {
  test('with no saved row, every category is on — adding the switches changes nothing for an existing user', async () => {
    const r = await h.get('/api/config');
    assert.equal(r.status, 200);
    assert.deepEqual([...r.body.enabledCategories].sort(), ['combat', 'core', 'mouse-settings', 'rank', 'sens-study', 'subjective']);
    assert.deepEqual(r.body.lockedCategories, []);
    // The Log Match Deaths card must stay visible for the existing user.
    const deaths = r.body.fields.find((f: any) => f.id === 'deaths');
    assert.equal(deaths.enabled, true);
  });

  test('reflects a saved PUT', async () => {
    await h.put('/api/config', { enabledCategories: ['combat'] });
    const r = await h.get('/api/config');
    assert.ok(r.body.enabledCategories.includes('combat'));
    assert.ok(r.body.enabledCategories.includes('core'));
    const deaths = r.body.fields.find((f: any) => f.id === 'deaths');
    assert.equal(deaths.enabled, true);
  });
});

describe('PUT /api/config — plain toggle', () => {
  test('enabling combat turns the deaths field on', async () => {
    const r = await h.put('/api/config', { enabledCategories: ['combat'] });
    assert.equal(r.status, 200);
    assert.ok(r.body.enabledCategories.includes('combat'));
  });

  test('an unknown category id is rejected', async () => {
    const r = await h.put('/api/config', { enabledCategories: ['not-a-real-category'] });
    assert.equal(r.status, 400);
  });
});

describe('PUT /api/config — dependency auto-enable', () => {
  test('enabling sens-study alone also enables mouse-settings', async () => {
    // Start from everything off. With no saved row every category is on, so
    // mouse-settings would already be on and there'd be nothing to auto-enable.
    const off = await h.put('/api/config', { enabledCategories: [] });
    assert.equal(off.status, 200);
    const r = await h.put('/api/config', { enabledCategories: ['sens-study'] });
    assert.equal(r.status, 200);
    assert.ok(r.body.enabledCategories.includes('sens-study'));
    assert.ok(r.body.enabledCategories.includes('mouse-settings'));
  });
});

describe('PUT /api/config — refused disable', () => {
  test('disabling mouse-settings while sens-study stays requested is refused', async () => {
    await h.put('/api/config', { enabledCategories: ['sens-study', 'mouse-settings'] });
    const r = await h.put('/api/config', { enabledCategories: ['sens-study'] });
    // sens-study requested without mouse-settings, but mouse-settings was
    // already ON from the previous call — refused, not silently kept.
    assert.equal(r.status, 409);
    assert.equal(r.body.category, 'mouse-settings');

    // Confirm the refusal didn't change stored state.
    const check = await h.get('/api/config');
    assert.ok(check.body.enabledCategories.includes('mouse-settings'));
    assert.ok(check.body.enabledCategories.includes('sens-study'));
  });
});

describe('PUT /api/config — sens-study lock', () => {
  test('an open blind stage set locks sens-study and refuses to disable it', async () => {
    await h.put('/api/config', { enabledCategories: ['sens-study', 'mouse-settings'] });
    insertBlindSet(h.db, { active: 1 });

    const locked = await h.get('/api/config');
    assert.deepEqual(locked.body.lockedCategories, [
      { id: 'sens-study', reason: 'locked — a sensitivity study stage is running' },
    ]);

    const r = await h.put('/api/config', { enabledCategories: ['mouse-settings'] });
    assert.equal(r.status, 409);
    assert.equal(r.body.category, 'sens-study');
  });

  test('unlocks once no blind stage set is active', async () => {
    await h.put('/api/config', { enabledCategories: ['sens-study', 'mouse-settings'] });
    const setId = insertBlindSet(h.db, { active: 1 });
    h.db.prepare('UPDATE blind_stage_sets SET active = 0 WHERE id = :id').run({ id: setId });

    const r = await h.put('/api/config', { enabledCategories: ['mouse-settings'] });
    assert.equal(r.status, 200);
    assert.ok(!r.body.enabledCategories.includes('sens-study'));
  });
});

describe('POST /api/config/preset — first-run presets', () => {
  const sorted = (a: string[]) => [...a].sort();

  test('a fresh database asks for a preset, and GET still reports every category on', async () => {
    const r = await h.get('/api/config');
    assert.equal(r.body.needsPreset, true);
    assert.deepEqual(r.body.presets.map((p: any) => p.id), ['casual', 'improver', 'scientist']);
  });

  test('casual turns on core and rank only: 7 registry fields', async () => {
    const r = await h.post('/api/config/preset', { preset: 'casual' });
    assert.equal(r.status, 200);
    assert.deepEqual(sorted(r.body.enabledCategories), ['core', 'rank']);
    assert.equal(r.body.needsPreset, false);
    assert.equal(r.body.fields.filter((f: any) => f.enabled).length, 7);
  });

  test('improver adds subjective and combat: 13 registry fields, feel off', async () => {
    const r = await h.post('/api/config/preset', { preset: 'improver' });
    assert.deepEqual(sorted(r.body.enabledCategories), ['combat', 'core', 'rank', 'subjective']);
    assert.equal(r.body.fields.filter((f: any) => f.enabled).length, 13);
    assert.equal(r.body.fields.find((f: any) => f.id === 'feel').enabled, false);
  });

  test('scientist is every category: 14 registry fields', async () => {
    const r = await h.post('/api/config/preset', { preset: 'scientist' });
    assert.deepEqual(sorted(r.body.enabledCategories), ['combat', 'core', 'mouse-settings', 'rank', 'sens-study', 'subjective']);
    assert.equal(r.body.fields.filter((f: any) => f.enabled).length, 14);
  });

  test('a user who already has a saved row is refused and keeps their setup', async () => {
    await h.put('/api/config', { enabledCategories: ['combat'] });
    const r = await h.post('/api/config/preset', { preset: 'casual' });
    assert.equal(r.status, 409);
    const check = await h.get('/api/config');
    assert.ok(check.body.enabledCategories.includes('combat'));
    assert.ok(!check.body.enabledCategories.includes('rank'));
  });

  test('an unknown preset is rejected', async () => {
    const r = await h.post('/api/config/preset', { preset: 'nope' });
    assert.equal(r.status, 400);
  });

  test('a running sens study keeps sens-study on, with its prerequisite, under casual', async () => {
    insertBlindSet(h.db, { active: 1 });
    const r = await h.post('/api/config/preset', { preset: 'casual' });
    assert.equal(r.status, 200);
    assert.ok(r.body.enabledCategories.includes('sens-study'));
    assert.ok(r.body.enabledCategories.includes('mouse-settings'));
  });
});

// OW-0014 (2026-11-21): one more level under a category. A user can switch off
// one sub-item (Aim stats) and keep another (Match deaths) in the same category.
describe('sub-items under a category (OW-0014)', () => {
  const field = (r: any, id: string) => r.body.fields.find((f: any) => f.id === id);

  test('a saved setup from before this change keeps every sub-item on', async () => {
    // A row saved with the old shape: the new column takes its default, '[]'.
    h.db.prepare("INSERT INTO user_config (user_id, enabled_categories) VALUES (1, '[\"combat\",\"subjective\",\"rank\"]')").run();
    const r = await h.get('/api/config');
    assert.deepEqual(r.body.disabledFields, []);
    for (const id of ['aim_stats', 'deaths', 'team_rating', 'notes', 'match_quality', 'result_driver', 'player_rank', 'lobby_range']) {
      assert.equal(field(r, id).enabled, true, id);
    }
  });

  test('sub-items are the fields of core, combat, subjective and rank only', async () => {
    const r = await h.get('/api/config');
    const subs = r.body.fields.filter((f: any) => f.subItem).map((f: any) => f.id).sort();
    assert.deepEqual(subs, ['aim_stats', 'deaths', 'hero', 'leaver', 'leaver_side', 'lobby_range', 'map', 'match_quality', 'notes', 'player_rank', 'queue_mode', 'result_driver', 'team_rating']);
    assert.equal(field(r, 'feel').subItem, false, 'sens-study has no sub-items');
  });

  // OW-0015: Core is always on, but each field the user picks on the log form has its own switch.
  test('core stays on and its choice fields switch off one at a time', async () => {
    const cats = ['combat', 'mouse-settings', 'sens-study', 'subjective', 'rank'];
    const put = await h.put('/api/config', { enabledCategories: cats, disabledFields: ['hero', 'leaver_side'] });
    assert.equal(put.status, 200, JSON.stringify(put.body));
    assert.ok(put.body.enabledCategories.includes('core'));
    assert.deepEqual([...put.body.disabledFields].sort(), ['hero', 'leaver_side']);
    assert.equal(field(put, 'hero').enabled, false);
    assert.equal(field(put, 'leaver_side').enabled, false);
    assert.equal(field(put, 'map').enabled, true);
    assert.equal(field(put, 'queue_mode').enabled, true);
    const back = await h.put('/api/config', { enabledCategories: cats, disabledFields: [] });
    assert.equal(field(back, 'hero').enabled, true);
  });

  test('the core category itself cannot be switched off, and win/loss and date have no switch', async () => {
    const r = await h.put('/api/config', { enabledCategories: [] });
    assert.ok(r.body.enabledCategories.includes('core'));
    const ids = (await h.get('/api/config')).body.fields.map((f: any) => f.id);
    for (const id of ['win', 'date']) assert.ok(!ids.includes(id), id);
  });

  test('a switched-off hero or map never blocks a save: the match API does not read the switches', async () => {
    await h.put('/api/config', { enabledCategories: ['rank'], disabledFields: ['hero', 'map', 'queue_mode', 'leaver', 'leaver_side'] });
    const r = await h.post('/api/matches', { date: '2026-12-06', hour: 12, hero: 'Ashe', role: 'DPS', map: 'Ilios', game_type: 'comp', win: true, queue_mode: 'comp_role', account: 'Pinx' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const row = h.db.prepare('SELECT hero, map, queue_mode, leaver FROM matches WHERE id = ?').get(r.body.id);
    assert.deepEqual({ ...row }, { hero: 'Ashe', map: 'Ilios', queue_mode: 'comp_role', leaver: 0 });
  });

  test('switching off Aim stats keeps Match deaths on, and the choice persists', async () => {
    const put = await h.put('/api/config', { enabledCategories: ['combat', 'mouse-settings', 'sens-study', 'subjective', 'rank'], disabledFields: ['aim_stats'] });
    assert.equal(put.status, 200);
    assert.equal(field(put, 'aim_stats').enabled, false);
    assert.equal(field(put, 'deaths').enabled, true);
    const r = await h.get('/api/config');
    assert.deepEqual(r.body.disabledFields, ['aim_stats']);
    assert.equal(field(r, 'aim_stats').enabled, false);
    assert.equal(field(r, 'deaths').enabled, true);
  });

  test('a PUT without disabledFields keeps the stored list', async () => {
    await h.put('/api/config', { enabledCategories: ['combat', 'subjective', 'rank'], disabledFields: ['notes'] });
    const r = await h.put('/api/config', { enabledCategories: ['combat', 'subjective'] });
    assert.deepEqual(r.body.disabledFields, ['notes']);
  });

  test('turning a category off and on again turns all of its sub-items on', async () => {
    await h.put('/api/config', { enabledCategories: ['combat', 'subjective', 'rank'], disabledFields: ['aim_stats', 'notes'] });
    const off = await h.put('/api/config', { enabledCategories: ['subjective', 'rank'] });
    assert.equal(field(off, 'deaths').enabled, false);
    assert.deepEqual(off.body.disabledFields, ['notes']);
    const on = await h.put('/api/config', { enabledCategories: ['combat', 'subjective', 'rank'] });
    assert.equal(field(on, 'aim_stats').enabled, true);
    assert.deepEqual(on.body.disabledFields, ['notes']);
  });

  test('an unknown id, or a field that is not a sub-item, is refused', async () => {
    const a = await h.put('/api/config', { enabledCategories: ['combat'], disabledFields: ['nope'] });
    assert.equal(a.status, 400);
    const b = await h.put('/api/config', { enabledCategories: ['sens-study', 'mouse-settings'], disabledFields: ['feel'] });
    assert.equal(b.status, 400);
    const c = await h.put('/api/config', { enabledCategories: ['combat'], disabledFields: 'aim_stats' });
    assert.equal(c.status, 400);
  });

  test('a preset turns on every sub-item of its categories', async () => {
    const r = await h.post('/api/config/preset', { preset: 'improver' });
    assert.deepEqual(r.body.disabledFields, []);
    assert.equal(field(r, 'aim_stats').enabled, true);
    assert.equal(field(r, 'deaths').enabled, true);
  });
});

// OW-0019 (2026-12-06): the modes and roles the player plays.
describe('playModes and playRoles (OW-0019)', () => {
  const cats = ['combat', 'rank'];

  test('a new install (no saved row) shows every mode and role', async () => {
    const r = await h.get('/api/config');
    assert.deepEqual(r.body.playModes, ['qp_role', 'qp_open', 'comp_role', 'comp_role_6v6', 'comp_open']);
    assert.deepEqual(r.body.playRoles, ['Tank', 'DPS', 'Support']);
  });

  test('a saved setup from before this change keeps today\'s look: three modes, DPS and Support', async () => {
    h.db.prepare("INSERT INTO user_config (user_id, enabled_categories) VALUES (1, '[\"combat\"]')").run();
    const r = await h.get('/api/config');
    assert.deepEqual(r.body.playModes, ['qp_role', 'comp_role', 'comp_open']);
    assert.deepEqual(r.body.playRoles, ['DPS', 'Support']);
  });

  test('a PUT stores the lists in the fixed order, and a PUT without them keeps them', async () => {
    const put = await h.put('/api/config', { enabledCategories: cats, playModes: ['comp_open', 'qp_open'], playRoles: ['Support', 'Tank'] });
    assert.equal(put.status, 200);
    assert.deepEqual(put.body.playModes, ['qp_open', 'comp_open']);
    assert.deepEqual(put.body.playRoles, ['Tank', 'Support']);
    await h.put('/api/config', { enabledCategories: cats });
    const r = await h.get('/api/config');
    assert.deepEqual(r.body.playModes, ['qp_open', 'comp_open']);
    assert.deepEqual(r.body.playRoles, ['Tank', 'Support']);
  });

  test('a saved play_modes list accepts comp_role_6v6, in the fixed order', async () => {
    const put = await h.put('/api/config', { enabledCategories: cats, playModes: ['comp_open', 'comp_role_6v6', 'qp_role'] });
    assert.equal(put.status, 200);
    assert.deepEqual(put.body.playModes, ['qp_role', 'comp_role_6v6', 'comp_open']);
  });

  test('an empty list, an unknown value or a non-array is refused with a message', async () => {
    for (const body of [{ playModes: [] }, { playRoles: [] }, { playModes: ['stadium'] }, { playRoles: ['Flex'] }, { playModes: 'qp_open' }]) {
      const r = await h.put('/api/config', { enabledCategories: cats, ...body });
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.ok(typeof r.body.error === 'string' && r.body.error.length > 0);
    }
  });

  test('the first-run preset stores every mode and role', async () => {
    await h.post('/api/config/preset', { preset: 'casual' });
    const r = await h.get('/api/config');
    assert.equal(r.body.playModes.length, 5);
    assert.equal(r.body.playRoles.length, 3);
  });
});
