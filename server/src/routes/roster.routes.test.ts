// Tier 3: /api/roster over real HTTP — the roster/season data files, the
// update check (Blizzard faked, never the network) and the confirmed apply.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-data-'));
const real = path.resolve(__dirname, '../../data');
process.env.OW_DATA_DIR = tmp;

import { startHarness, type Harness } from '../test/httpHarness';
import { setRosterFetcher } from './roster';
import { syncRosterViews, HEROES_BY_ROLE, MAPS_BY_NAME } from '../lib/roster';
import { loadSeasons, SEASONS } from '../lib/seasons';

let h: Harness;
beforeEach(async () => {
  fs.copyFileSync(path.join(real, 'roster.json'), path.join(tmp, 'roster.json'));
  // Pin the season table to "2026 S5 is the open season", so the tests below that
  // apply 2026 S6 keep working after the live table has moved on.
  const live = JSON.parse(fs.readFileSync(path.join(real, 'seasons.json'), 'utf8'));
  const upToS5 = live.slice(0, live.findIndex((x: any) => x.label === '2026 S5') + 1);
  upToS5[upToS5.length - 1].end = null;
  fs.writeFileSync(path.join(tmp, 'seasons.json'), JSON.stringify(upToS5, null, 2) + '\n');
  syncRosterViews(); loadSeasons();
  h = await startHarness();
});
afterEach(async () => { setRosterFetcher(undefined); await h.close(); });

const card = (n: string, r: string) => `<a class="hero-card" data-role="${r}" href="/heroes/x"><h2 slot="heading">${n}</h2></a>`;
function fakeBlizzard(opts: { newHero?: boolean; season?: number; breakHeroes?: boolean } = {}) {
  const r = JSON.parse(fs.readFileSync(path.join(tmp, 'roster.json'), 'utf8'));
  const role = (x: string) => ({ DPS: 'damage', Tank: 'tank', Support: 'support' } as any)[x];
  setRosterFetcher(async url => {
    if (url.includes('/heroes/')) {
      if (opts.breakHeroes) return '<html>new layout</html>';
      return r.heroes.map((x: any) => card(x.name, role(x.role))).join('') + (opts.newHero ? card('Zephyr', 'support') : '');
    }
    if (url.includes('/rates/')) {
      const open = r.maps.filter((m: any) => !m.retired);
      return '<select id="filter-map-select">' + ['Control', 'Hybrid', 'Escort', 'Push', 'Flashpoint'].map(mode =>
        `<optgroup label="${mode}">${open.filter((m: any) => m.mode === mode).map((m: any) => `<option data-title="${m.name}">x</option>`).join('')}</optgroup>`).join('') + '</select>';
    }
    return `<h3>Season ${opts.season ?? 5}: Some Name</h3>`;
  });
}

describe('GET /api/roster', () => {
  test('returns heroes, maps and seasons; Throne of Anubis is retired but still listed', async () => {
    const r = await h.get('/api/roster');
    assert.equal(r.status, 200);
    assert.equal(r.body.heroes.length, 54);
    assert.equal(r.body.maps.find((m: any) => m.name === 'Throne of Anubis').retired, true);
    assert.equal(r.body.seasons.at(-1).label, '2026 S5');
  });
});

describe('POST /api/roster/check', () => {
  test('a clean Blizzard page with nothing new gives an empty diff and writes nothing', async () => {
    fakeBlizzard();
    const before = fs.readFileSync(path.join(tmp, 'roster.json'), 'utf8');
    const r = await h.post('/api/roster/check');
    assert.equal(r.status, 200);
    assert.deepEqual([r.body.newHeroes, r.body.newMaps, r.body.absentMaps, r.body.newSeason], [[], [], [], null]);
    assert.equal(fs.readFileSync(path.join(tmp, 'roster.json'), 'utf8'), before);
  });
  test('reports a new hero and a new season', async () => {
    fakeBlizzard({ newHero: true, season: 6 });
    const r = await h.post('/api/roster/check');
    assert.deepEqual(r.body.newHeroes, [{ name: 'Zephyr', role: 'Support' }]);
    assert.equal(r.body.newSeason.label.endsWith(' S6'), true);
  });
  test('a layout change is a 502 with the clear message and writes nothing', async () => {
    fakeBlizzard({ breakHeroes: true });
    const before = fs.readFileSync(path.join(tmp, 'roster.json'), 'utf8');
    const r = await h.post('/api/roster/check');
    assert.equal(r.status, 502);
    assert.match(r.body.error, /layout changed — no updates read/);
    assert.equal(fs.readFileSync(path.join(tmp, 'roster.json'), 'utf8'), before);
  });
});

describe('POST /api/roster/apply', () => {
  test('writes a ticked hero and season, and the server views update without a restart', async () => {
    const r = await h.post('/api/roster/apply', { heroes: [{ name: 'Zephyr', role: 'Support' }], season: { label: '2026 S6', start: '2026-12-09' } });
    assert.equal(r.status, 200);
    assert.ok(HEROES_BY_ROLE.Support.includes('Zephyr'));
    assert.equal(JSON.parse(fs.readFileSync(path.join(tmp, 'roster.json'), 'utf8')).heroes.find((x: any) => x.name === 'Zephyr').addedSeason, '2026 S6');
    const s = JSON.parse(fs.readFileSync(path.join(tmp, 'seasons.json'), 'utf8'));
    assert.deepEqual(s.slice(-2), [{ label: '2026 S5', start: '2026-10-06', end: '2026-12-09' }, { label: '2026 S6', start: '2026-12-09', end: null }]);
    assert.equal(SEASONS.at(-1)!.label, '2026 S6');
  });
  test('a hero without a valid role rejects the whole request; nothing is written', async () => {
    const before = fs.readFileSync(path.join(tmp, 'roster.json'), 'utf8');
    const r = await h.post('/api/roster/apply', { heroes: [{ name: 'Zephyr', role: 'Healer' }], season: { label: '2026 S6', start: '2026-12-09' } });
    assert.equal(r.status, 400);
    assert.equal(fs.readFileSync(path.join(tmp, 'roster.json'), 'utf8'), before);
    assert.equal(SEASONS.at(-1)!.label, '2026 S5');
  });
  test('a duplicate hero, a bad season date and an unknown retire target are rejected', async () => {
    assert.equal((await h.post('/api/roster/apply', { heroes: [{ name: 'Ana', role: 'Support' }] })).status, 400);
    assert.equal((await h.post('/api/roster/apply', { season: { label: '2026 S6', start: '2026-10-06' } })).status, 400);
    assert.equal((await h.post('/api/roster/apply', { retireMaps: ['Nowhere'] })).status, 400);
  });
  test('a ticked role change edits the roster only; an unknown hero or bad role is rejected', async () => {
    const before = fs.readFileSync(path.join(tmp, 'roster.json'), 'utf8');
    assert.equal((await h.post('/api/roster/apply', { roleChanges: [{ name: 'Nobody', role: 'Support' }] })).status, 400);
    assert.equal((await h.post('/api/roster/apply', { roleChanges: [{ name: 'Symmetra', role: 'Healer' }] })).status, 400);
    assert.equal(fs.readFileSync(path.join(tmp, 'roster.json'), 'utf8'), before);
    const r = await h.post('/api/roster/apply', { roleChanges: [{ name: 'Symmetra', role: 'Support' }] });
    assert.equal(r.status, 200);
    assert.equal(r.body.applied.roleChanges, 1);
    assert.ok(HEROES_BY_ROLE.Support.includes('Symmetra'));
    assert.ok(!HEROES_BY_ROLE.DPS.includes('Symmetra'));
  });
  test('check reports a role change when Blizzard moves a hero', async () => {
    fakeBlizzard();
    const roster = JSON.parse(fs.readFileSync(path.join(tmp, 'roster.json'), 'utf8'));
    roster.heroes.find((x: any) => x.name === 'Symmetra').role = 'Support';
    fs.writeFileSync(path.join(tmp, 'roster.json'), JSON.stringify(roster));
    syncRosterViews();
    const r = await h.post('/api/roster/check');
    assert.deepEqual(r.body.roleChanges, [{ name: 'Symmetra', from: 'Support', to: 'DPS' }]);
  });
  test('retiring a ticked map keeps it in MAPS_BY_NAME', async () => {
    await h.post('/api/roster/apply', { retireMaps: ['Busan'] });
    assert.equal(MAPS_BY_NAME.Busan, 'Control');
    assert.equal(JSON.parse(fs.readFileSync(path.join(tmp, 'roster.json'), 'utf8')).maps.find((m: any) => m.name === 'Busan').retired, true);
  });
});

describe('portraits', () => {
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.from('x')]);
  const page = () => JSON.parse(fs.readFileSync(path.join(tmp, 'roster.json'), 'utf8')).heroes
    .map((x: any) => `<a class="hero-card" data-role="damage" href="/h"><blz-image class="heroCardPortrait" slot="media" src="https://d15f34w2p8l1cc.cloudfront.net/o/${x.name.length}.png"></blz-image><h2 slot="heading">${x.name}</h2></a>`).join('');
  beforeEach(() => fs.rmSync(path.join(tmp, 'assets'), { recursive: true, force: true }));

  test('apply with images:true caches portraits; /api/roster then lists them; the check counts the rest as missing', async () => {
    assert.equal((await h.get('/api/roster')).body.images.heroes.length, 0);
    setRosterFetcher(async () => page(), async () => PNG);
    const r = await h.post('/api/roster/apply', { images: true });
    assert.equal(r.status, 200);
    assert.deepEqual([r.body.images.downloaded, r.body.images.matched, r.body.images.total], [54, 54, 54]);
    const g = await h.get('/api/roster');
    assert.equal(g.body.images.heroes.length, 54);
    assert.ok(g.body.images.heroes.includes('dva') && g.body.images.heroes.includes('soldier76'));
  });
  test('with OW_BLIZZARD_IMAGES=off nothing is downloaded or listed', async () => {
    process.env.OW_BLIZZARD_IMAGES = 'off';
    try {
      setRosterFetcher(async () => page(), async () => PNG);
      const r = await h.post('/api/roster/apply', { images: true });
      assert.equal(r.body.images, null);
      assert.deepEqual((await h.get('/api/roster')).body.images, { enabled: false, heroes: [] });
    } finally { delete process.env.OW_BLIZZARD_IMAGES; }
  });
});

describe('roster data matches the old hard-coded shapes', () => {
  test('HEROES_BY_ROLE counts and MAPS_BY_NAME size', () => {
    assert.deepEqual(Object.fromEntries(Object.entries(HEROES_BY_ROLE).map(([k, v]) => [k, v.length])), { DPS: 23, Support: 16, Tank: 15 });
    assert.equal(Object.keys(MAPS_BY_NAME).length, 31);
  });
});

describe('season watch routes', () => {
  test('GET /season-watch and dismiss; confirming the season through /apply clears the notice; seasons.json only changes on apply', async () => {
    const { runSeasonCheck } = await import('../lib/seasonWatch');
    const seasonsBefore = fs.readFileSync(path.join(tmp, 'seasons.json'), 'utf8');
    await runSeasonCheck('2026-12-09', async () => '<h3>Season 6: Chasing Shadows</h3>', SEASONS);
    assert.equal(fs.readFileSync(path.join(tmp, 'seasons.json'), 'utf8'), seasonsBefore);
    let r = await h.get('/api/roster/season-watch');
    assert.equal(r.body.pending.label, '2026 S6');
    assert.equal(r.body.pending.suggestedStart, '2026-12-09');
    r = await h.post('/api/roster/season-watch/dismiss', { number: 6 });
    assert.equal(r.body.pending.dismissed, true);
    assert.equal((await h.post('/api/roster/season-watch/dismiss', { number: 9 })).status, 404);
    // The Settings check shows the same default start as the dialog.
    fakeBlizzard({ season: 6 });
    assert.equal((await h.post('/api/roster/check')).body.newSeason.start, '2026-12-09');
    r = await h.post('/api/roster/apply', { season: { label: '2026 S6', start: '2026-12-09' } });
    assert.equal(r.status, 200);
    assert.equal(r.body.seasons.at(-1).label, '2026 S6');
    assert.equal((await h.get('/api/roster/season-watch')).body.pending, null);
    // A season-filtered read sees the new table with no restart.
    assert.equal(SEASONS.at(-1)?.label, '2026 S6');
    assert.equal((await h.get('/api/stats/overview?season=2026%20S6')).body.total, 0);   // known label (was unknown before apply)
  });
});

describe('season apply safety', () => {
  test('Confirm copies seasons.json to backups/ first, and the copy is the pre-write file', async () => {
    const before = fs.readFileSync(path.join(tmp, 'seasons.json'), 'utf8');
    const dir = path.join(tmp, 'backups');
    const had = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.startsWith('seasons-')).length : 0;
    const r = await h.post('/api/roster/apply', { season: { label: '2026 S6', start: '2026-12-09' } });
    assert.equal(r.status, 200);
    const copies = fs.readdirSync(dir).filter(f => f.startsWith('seasons-'));
    assert.equal(copies.length, had + 1);
    assert.equal(fs.readFileSync(path.join(dir, copies.sort().at(-1)!), 'utf8'), before);
    assert.notEqual(fs.readFileSync(path.join(tmp, 'seasons.json'), 'utf8'), before);
  });
  test('a label that is not "YYYY S{n}" is refused and nothing is written', async () => {
    const before = fs.readFileSync(path.join(tmp, 'seasons.json'), 'utf8');
    for (const label of ['2026 Season 6', 'S6', '2026S6', '2026 S6 ']) {
      const r = await h.post('/api/roster/apply', { season: { label, start: '2026-12-09' } });
      assert.equal(r.status, 400, label);
    }
    assert.equal(fs.readFileSync(path.join(tmp, 'seasons.json'), 'utf8'), before);
  });
});
