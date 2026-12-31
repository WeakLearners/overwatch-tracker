// Tests of the Teams parser on synthetic OCR JSON: role icons, layout, numbers by digit shape, the own row. No Vision call.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import type { Glyph, OcrEngine, OcrItem, OcrJob, OcrResult, Rect } from './engine';
import { bindRun } from './engine';
import { iconRows, teamsLayout, parseTeams } from './teams';

const it = (t: string, x: number, y: number, w = 100, h = 30): OcrItem => ({ t, c: 1, x, y, w, h });
const tpl = JSON.parse(fs.readFileSync(path.join(__dirname, 'roleTemplates.json'), 'utf8')) as { tank: number[]; support: number[] };
const dig = JSON.parse(fs.readFileSync(path.join(__dirname, 'digitTemplatesLow.json'), 'utf8')) as { samples: { d: string; bits: number[]; aspect: number }[] };
const sample = (d: string): { bits: number[]; aspect: number } => dig.samples.find(s => s.d === d)!;
const blob = (x: number, y: number, w: number, h: number, bits: number[] = new Array(96).fill(255)): Glyph => ({ x, y, w, h, bits });

const X0 = 721; // icon column of the 5v5 layout
const ROLES = ['tank', 'dps', 'dps', 'support', 'support'] as const;
const ys = [360, 446, 536, 625, 710, 917, 1003, 1088, 1178, 1267];
function iconBlobs(roles: readonly string[]): Glyph[] {
  const out: Glyph[] = [];
  ys.forEach((y, i) => {
    const r = roles[i % 5];
    if (r === 'tank') out.push(blob(X0, y - 15, 24, 30, tpl.tank));
    else if (r === 'support') out.push(blob(X0, y - 12, 24, 24, tpl.support));
    else for (let k = 0; k < 3; k++) out.push(blob(X0 + 9 * k, y - 11, 6, 22));
  });
  return out;
}
/** digits of a number as glyph blobs, left to right from x. */
function numberBlobs(n: number, xRight: number, y: number): Glyph[] {
  const s = String(n); const out: Glyph[] = [];
  for (let k = s.length - 1, x = xRight; k >= 0; k--) { const smp = sample(s[k]); const w = s[k] === '1' ? 5 : 11; x -= w; out.unshift(blob(x, y - 8, w, 15, smp.bits)); x -= 6; }
  return out;
}

interface Opt { roles?: readonly string[]; selfName?: string; highlight?: number; accounts?: string[]; /** one name read (the mode 6 crop) returns this other name */ altRead?: string; /** a teammate (row 2) whose name is exactly an account name */ teammate?: string; /** every row equally bright */ flat?: boolean }
function engineOf(o: Opt = {}): OcrEngine {
  const nums = (i: number) => [20 + i, 3, 7, 12000 + i, 40, 5000];
  const cols = [1250, 1323, 1396, 1555, 1688, 1820]; // right edges of the six columns
  const first: OcrItem[] = [it('DMG', 1488, 283, 52, 22), it('MIT', 1759, 283, 41, 22), it('VS', 1250, 770, 80, 80),
    ...ys.map((y, i) => it(i === 1 ? (o.selfName ?? 'VEXA') : i === 2 && o.teammate ? o.teammate : `PLAYER${i}`, 900, y - 14, 140, 33))];
  return async (_img, jobs: OcrJob[], colors: Rect[], glyphs: Rect[] = []): Promise<OcrResult> => {
    const res: OcrResult = { panel: { x: 0, y: 0, w: 2560, h: 1440 }, jobs: jobs.length ? jobs.map(j => ({ rect: [], items: j.h === 80 && j.scale >= 3 && Math.abs(j.y - (selfY() - 40)) < 5 && (j.mode === 0 || j.mode === 6) ? [it(j.mode === 6 && o.altRead ? o.altRead : (o.selfName ?? 'VEXA'), 900, selfY() - 14, 140, 33)] : [] })) : [{ rect: [], items: first }], colors: colors.map((_, i) => (!o.flat && i === (o.highlight ?? 1) ? [220, 220, 20] : [150, 150, 15])) };
    if (glyphs.length === 1 && glyphs[0].h > 1000) res.glyphs = [iconBlobs(o.roles ?? ROLES)];
    else if (glyphs.length) res.glyphs = glyphs.map((_, r) => cols.flatMap((c, k) => numberBlobs(nums(r)[k], c, ys[r])));
    return res;
  };
  function selfY() { return ys[1]; }
}

describe('Teams parser', () => {
  test('the layout comes from the header words', () => {
    assert.deepEqual(teamsLayout([it('DMG', 1488, 283, 52, 22), it('MIT', 1759, 283, 41, 22)]), { s: 1, t: teamsLayout([it('DMG', 1488, 283, 52, 22), it('MIT', 1759, 283, 41, 22)])!.t });
    assert.equal(teamsLayout([it('DMG', 1459, 283, 52, 22), it('MIT', 1704, 283, 41, 22)])!.s, 0.8745);
    assert.equal(teamsLayout([it('HELLO', 10, 10)]), null);
  });
  test('roles come from the icon shapes, not from the row position', () => {
    const rows = iconRows(iconBlobs(['support', 'tank', 'dps', 'dps', 'tank']));
    assert.deepEqual(rows.slice(0, 5).map(r => r.role), ['support', 'tank', 'dps', 'dps', 'tank']);
  });
  test('an unclear icon gives no role', () => {
    const rows = iconRows([blob(X0, 345, 24, 30, new Array(96).fill(90)), ...iconBlobs(ROLES).slice(1)]);
    assert.equal(rows[0].role, null);
  });
  test('reads a 5v5 board: roles, numbers by shape, own row from the highlight and the account name', async () => {
    const r = await parseTeams(bindRun('x.png', engineOf()), { accounts: ['Vexa', 'Zorp'] });
    assert.ok(r.ok, r.ok ? '' : r.reason);
    if (!r.ok) return;
    assert.equal(r.value.length, 10);
    assert.deepEqual(r.value.slice(0, 5).map(x => x.role), [...ROLES]);
    assert.deepEqual([r.value[1].e, r.value[1].a, r.value[1].d, r.value[1].dmg, r.value[1].h, r.value[1].mit], [21, 3, 7, 12001, 40, 5000]);
    assert.equal(r.value[1].is_self, true);
    assert.equal(r.value[1].player_name, 'Vexa');
    assert.ok(r.value.filter(x => !x.is_self).every(x => x.player_name === ''), 'other players\' names are not returned');
    assert.equal(r.value.filter(x => x.is_self).length, 1);
    assert.equal(r.value[5].team, 'them');
  });
  test('only the highlighted row is read for a name: four name reads of it, no name crop of any other row', async () => {
    const jobs: { y: number; w: number; h: number }[] = [];
    const eng = engineOf();
    const r = await parseTeams(bindRun('x.png', async (img, j, c, g, t) => { jobs.push(...j.map(x => ({ y: x.y, w: x.w, h: x.h }))); return eng(img, j, c, g, t); }), { accounts: ['Vexa', 'Zorp'] });
    assert.ok(r.ok);
    const nameCrops = jobs.filter(j => j.w === 370);
    assert.equal(nameCrops.length, 4, 'four reads, all of the own row');
    assert.ok(nameCrops.every(j => j.y === 446 - 40));
  });
  test('one read of another account declines, even when the own account has most reads', async () => {
    const r = await parseTeams(bindRun('x.png', engineOf({ altRead: 'ZORP' })), { accounts: ['Vexa', 'Zorp'] });
    assert.ok(!r.ok && /known account/.test(r.reason), r.ok ? 'read' : r.reason);
  });
  test('a teammate named exactly like an account: a clear highlight still picks the own row; no highlight margin declines', async () => {
    const a = await parseTeams(bindRun('x.png', engineOf({ teammate: 'ZORP' })), { accounts: ['Vexa', 'Zorp'] });
    assert.ok(a.ok);
    if (a.ok) { assert.equal(a.value[1].is_self, true); assert.equal(a.value[2].is_self, false); assert.equal(a.value[2].player_name, ''); }
    const b = await parseTeams(bindRun('x.png', engineOf({ teammate: 'ZORP', flat: true })), { accounts: ['Vexa', 'Zorp'] });
    assert.ok(!b.ok && /highlight/.test(b.reason));
  });
  test('an own row that is not the highlighted row declines', async () => {
    const r = await parseTeams(bindRun('x.png', engineOf({ highlight: 3 })), { accounts: ['Vexa', 'Zorp'] });
    assert.ok(!r.ok);
  });
  test('without account names the own row cannot be named: decline', async () => {
    const r = await parseTeams(bindRun('x.png', engineOf()), { accounts: [] });
    assert.ok(!r.ok && /account/.test(r.reason));
  });
  test('an unknown table header declines', async () => {
    const eng = engineOf();
    const r = await parseTeams(bindRun('x.png', async (...a) => { const o = await eng(...a); if (!a[1].length && !a[2].length && !(a[3] ?? []).length) o.jobs[0].items = o.jobs[0].items.filter(i => i.t !== 'DMG' && i.t !== 'MIT'); return o; }), { accounts: ['Vexa'] });
    assert.ok(!r.ok && /header/.test(r.reason));
  });
});
