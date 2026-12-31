// Teams page parser. Rows are found by their ROLE ICONS (one white icon in the left strip of every player row), so a row cannot be
// missed because its name or a number was not read. The role is matched from the icon shape (shield = tank, three bullets = damage,
// plus = support), never from the row position. The six numbers of a row are read by the shape of the game's digits.
// The player's own row is the highlighted (brighter) row whose name matches one of the player's known account names; its name is returned
// as that account name (the matching of a page to a logged match needs it exact). Other players' names are read by Vision only.
import fs from 'fs';
import path from 'path';
import type { ParsedRow } from '../scoreboard';
import type { Glyph, OcrItem, OcrRun } from './engine';
import { cy, snap, foldUp } from './text';
import { groupNumbers, readGroup, loadTemplates, classifyGlyph, isDigitBlob } from './digits';
import { type Parsed, ok, decline } from './types';

export interface TeamsCtx { accounts?: string[] }

const NUMTXT = /^\d[\d,]*$/;
const num = (t: string) => { const c = t.replace(/[‚،٫.]/g, ',').replace(/[Oo]/g, '0').replace(/[Il|]/g, '1').replace(/\s/g, ''); return NUMTXT.test(c) ? Number(c.replace(/,/g, '')) : null; };

/**
 * The table comes in two sizes: the 5v5 layout (reference, s = 1) and the 6v6 layout (about 0.87 times as large, shifted right). Both are the same drawing
 * scaled in x and y, so the header words DMG and MIT give the scale and the shift. Reference coordinates (5v5): DMG centre 1513, MIT centre 1779.
 */
export interface Layout { s: number; t: number }
export const X = (L: Layout, x: number) => L.s * x + L.t;
export function teamsLayout(first: OcrItem[]): Layout | null {
  const REF: Record<string, number> = { E: 1250, A: 1323, D: 1396, DMG: 1513, H: 1646, MIT: 1779 };
  const found = first.filter(i => i.y > 250 && i.y < 340 && REF[foldUp(i.t)] != null).map(i => ({ w: foldUp(i.t), ref: REF[foldUp(i.t)], c: i.x + i.w / 2 }));
  // Which size: the DMG, H and MIT columns sit clearly apart in the two layouts (DMG 1513 against about 1488, H 1646 against about 1600, MIT 1779 against about 1720).
  const votes = found.filter(f => f.w === 'DMG' || f.w === 'H' || f.w === 'MIT').map(f => (f.c < { DMG: 1499, H: 1623, MIT: 1750 }[f.w as 'DMG' | 'H' | 'MIT'] ? 0.8745 : 1));
  if (!votes.length || votes.some(v => v !== votes[0])) return null;
  const s = votes[0];
  const t = found.reduce((acc, f) => acc + (f.c - s * f.ref), 0) / found.length;
  return { s, t };
}
/** A wide strip: the table can sit some pixels away from where the header words put it, so the icon column is found inside this strip (see iconRows). */
export const roleStrip = (L: Layout) => ({ x: X(L, 600), y: 300, w: 300 * L.s, h: 1100 });
export const rowGlyphRect = (L: Layout, r: { y: number }) => ({ x: X(L, 1170), y: r.y - 34 * L.s, w: 700 * L.s, h: 68 * L.s, low: 150 });
export const ROLE_TEMPLATE_FILE = 'roleTemplates.json';

const w_between = (v: number, lo: number, hi: number) => v >= lo && v <= hi;

export interface IconRow { y: number; role: 'tank' | 'dps' | 'support' | null; blobs: Glyph[]; /** left edge of the icon column */ x0: number }

/** Group the near-white blobs of the role strip into one cluster per player row, and name the role of each cluster. */
export function iconRows(strip: Glyph[], L: Layout = { s: 1, t: 0 }): IconRow[] {
  // The icon column sits at the same x in every row, but the header words place it only to within a few pixels. Take its left edge from the blobs
  // themselves (the most common left edge of a tall blob), then keep only blobs that lie inside one icon width from it (the hero portrait starts right after).
  const cand = strip.filter(g => w_between(g.w, 20 * L.s, 27 * L.s) && w_between(g.h, 20 * L.s, 32 * L.s) || (g.w <= 8 * L.s && w_between(g.h, 15 * L.s, 24 * L.s)));
  const hist = new Map<number, number>();
  for (const g of cand) hist.set(g.x, (hist.get(g.x) ?? 0) + 1);
  // left edges within 2 px count as one column
  const col = [...hist].map(([x]) => ({ x, n: [...hist].filter(([x2]) => Math.abs(x2 - x) <= 2).reduce((s, [, n]) => s + n, 0) })).sort((a, b) => b.n - a.n || a.x - b.x)[0];
  const x0c = col && col.n >= 2 ? col.x : undefined;
  const blobs = x0c == null ? [] : strip.filter(g => g.x >= x0c - 3 && g.x + g.w <= x0c + 25 * L.s + 2 && g.w <= 28 * L.s && g.h >= 8).sort((a, b) => a.y - b.y);
  const clusters: Glyph[][] = [];
  for (const g of blobs) {
    const last = clusters[clusters.length - 1];
    if (last && g.y - Math.max(...last.map(b => b.y + b.h)) < 25 * L.s) last.push(g); else clusters.push([g]);
  }
  const tpl = fs.existsSync(path.join(__dirname, ROLE_TEMPLATE_FILE)) ? JSON.parse(fs.readFileSync(path.join(__dirname, ROLE_TEMPLATE_FILE), 'utf8')) as Record<string, number[]> : null;
  return clusters.map(c => {
    const y0 = Math.min(...c.map(b => b.y)), y1 = Math.max(...c.map(b => b.y + b.h));
    const x0 = Math.min(...c.map(b => b.x)), x1 = Math.max(...c.map(b => b.x + b.w));
    let role: IconRow['role'] = null;
    const bars = c.filter(b => b.w <= 8 * L.s && b.h >= 15 * L.s);
    if (bars.length >= 3 && x1 - x0 >= 18 * L.s && x1 - x0 <= 30 * L.s) role = 'dps'; // three bullets side by side
    else if (c.length === 1 && c[0].w >= 20 * L.s && c[0].w <= 28 * L.s) {
      const g = c[0];
      const byRule = g.h / L.s >= 27.5 ? 'tank' : g.h / L.s >= 20.5 && g.h / L.s <= 26.5 ? 'support' : null;
      if (tpl) {
        const dist = (a: number[], b: number[]) => { let s = 0; for (let i = 0; i < a.length; i++) { const d = (a[i] - b[i]) / 255; s += d * d; } return Math.sqrt(s / a.length); };
        const dt = dist(g.bits, tpl.tank), ds = dist(g.bits, tpl.support);
        const byTemplate = Math.abs(dt - ds) < 0.05 ? null : dt < ds ? 'tank' : 'support';
        role = byRule && byRule === byTemplate ? byRule : null; // the size rule and the shape match must agree
      } else role = byRule;
    }
    return { y: (y0 + y1) / 2, role, blobs: c, x0: x0c! };
  });
}

/** The bright highlight of the player's own row: mean luminance of a strip at the right end of the name area. */
export const rowColorRect = (L: Layout, r: { y: number; x0: number }) => ({ x: r.x0 + 459 * L.s, y: r.y - 36 * L.s, w: 30 * L.s, h: 72 * L.s });
const lum = (c: number[]) => (c[0] + c[1] + c[2]) / 3;

export async function parseTeams(run: OcrRun, ctx: TeamsCtx = {}): Promise<Parsed<ParsedRow[]>> {
  const first = (await run()).jobs[0].items;
  const L = teamsLayout(first);
  if (!L) return decline('table header (DMG, MIT) not found: unknown layout');
  const strip = (await run([], [], [roleStrip(L)])).glyphs![0];
  const icons = iconRows(strip, L);
  if (icons.length < 2 || icons.length > 12) return decline(`role icons: ${icons.length} rows`);
  if (icons.some(r => r.role == null)) return decline('a role icon is not clear');
  // team split: the widest gap between two rows (the VS band), checked against the VS word when it is read
  let gap = 0, at = 0;
  for (let k = 1; k < icons.length; k++) { const d = icons[k].y - icons[k - 1].y; if (d > gap) { gap = d; at = (icons[k].y + icons[k - 1].y) / 2; } }
  const vs = first.find(i => /^VS$/i.test(i.t.trim()) && i.h > 40);
  const split = vs ? cy(vs) : at;
  const us = icons.filter(r => r.y < split), them = icons.filter(r => r.y >= split);
  if (!us.length || us.length > 6 || them.length > 6) return decline(`team sizes ${us.length} v ${them.length}`);
  if (!vs && gap < 130 * L.s) return decline('no gap between the two teams');
  for (const t of [us, them]) for (let k = 1; k < t.length; k++) { const d = t[k].y - t[k - 1].y; if (d < 70 * L.s || d > 115 * L.s) return decline('row spacing unusual (a row may be missed)'); }
  const rows = icons.map(r => ({ ...r, team: r.y < split ? 'us' as const : 'them' as const }));

  // numbers: the digit shapes, cross-checked by Vision where it sees a number
  const second = await run(rows.map(r => ({ x: X(L, 1170), y: r.y - 34 * L.s, w: 700 * L.s, h: 68 * L.s, scale: 3, mode: 1 })), rows.map(r => rowColorRect(L, r)), rows.map(r => rowGlyphRect(L, r)));
  const out: ParsedRow[] = [];
  const nameReads = await run(rows.flatMap(r => [0, 6].map(mode => ({ x: r.x0 + 119 * L.s, y: r.y - 34 * L.s, w: 370 * L.s, h: 68 * L.s, scale: 3, mode }))));
  const nx0 = icons[0].x0;
  const names = first.filter(i => i.x > nx0 + 99 * L.s && i.x < nx0 + 409 * L.s && i.h >= 27 * L.s && !/^[A▲•+]\s/.test(i.t));
  const lums = second.colors.map(lum);
  for (let r = 0; r < rows.length; r++) {
    const groups = groupNumbers(second.glyphs![r], 26 * L.s);
    if (groups.length !== 6) return decline(`row ${r}: ${groups.length} numbers instead of 6`);
    const vals = groups.map(g => readGroup(g.glyphs, loadTemplates()));
    if (vals.some(v => v == null)) return decline(`row ${r}: a number's digits are unclear`);
    // Vision may join neighbouring cells ("727" for 7, 2, 7) or split one number; every digit string it reads must still lie inside the digits the shapes gave.
    const joined = vals.join('');
    const seen = second.jobs[r].items.flatMap(i => i.t.trim().split(/\s+/)).map(w => w.replace(/[‚،٫.,]/g, '')).filter(w => /^\d+$/.test(w));
    for (const w of seen) if (!joined.includes(w)) return decline(`row ${r}: shape reading and Vision disagree (shape ${vals.join(' ')} vision ${seen.join(' ')})`);
    const nm = names.filter(i => Math.abs(cy(i) - rows[r].y) < 32 * L.s).sort((a, b) => b.h - a.h)[0];
    // name text: the de-slanted read of the name crop (the game's font is italic), else the plain read of it, else the whole-panel read
    // a player name has no spaces, so a short word beside it is an icon read as a letter ("O NAME"): keep the longest word
    const longest = (s: string) => s.split(/\s+/).reduce((a, b) => (b.length > a.length ? b : a), '');
    const crop = (job: number) => { const its = nameReads.jobs[r * 2 + job].items.filter(i => i.h > 8); return its.length ? longest(its.reduce((a, b) => (b.h > a.h ? b : a)).t.trim()) : ''; };
    out.push({ team: rows[r].team, role: rows[r].role!, is_self: false, player_name: crop(1) || crop(0) || (nm ? nm.t.trim() : ''), e: vals[0]!, a: vals[1]!, d: vals[2]!, dmg: vals[3]!, h: vals[4]!, mit: vals[5]! });
  }

  // own row: the brightest row of the top team (a clear margin), and its name must be one of the known account names
  const usIdx = rows.map((r, i) => (r.team === 'us' ? i : -1)).filter(i => i >= 0);
  const ranked = [...usIdx].sort((a, b) => lums[b] - lums[a]);
  if (ranked.length < 2 || lums[ranked[0]] < lums[ranked[1]] * 1.06) return decline('own row highlight not clear');
  const selfIdx = ranked[0];
  const accounts = ctx.accounts ?? [];
  if (!accounts.length) return decline('no account names to match the own row');
  // The own name is read four ways (whole panel, a crop at 4x, and two crops with the italic slant taken out). The account that at least two reads give,
  // with no other account in any read, is the name. The four account names differ by one letter, so a single read is never enough.
  const selfR = rows[selfIdx];
  const nameJobs = [[3, 0], [4, 0], [3, 6], [3, 7]].map(([scale, mode]) => ({ x: nx0 + 119 * L.s, y: selfR.y - 40 * L.s, w: 370 * L.s, h: 80 * L.s, scale, mode }));
  const nr = await run(nameJobs);
  const votes = new Map<string, number>();
  const tally = (items: OcrItem[]) => { const c = new Set(items.filter(i => i.h > 8).map(i => snap(i.t, accounts, l => (l >= 4 ? 1 : 0))).filter(Boolean) as string[]); c.forEach(a => votes.set(a, (votes.get(a) ?? 0) + 1)); };
  nr.jobs.forEach(j => tally(j.items));
  tally(names.filter(i => Math.abs(cy(i) - selfR.y) < 32 * L.s));
  const ranked2 = [...votes].sort((a, b) => b[1] - a[1]);
  if (!ranked2.length || ranked2[0][1] < 2 || (ranked2[1] && ranked2[1][1] >= ranked2[0][1])) return decline('the highlighted row does not read as one known account name');
  const acc = ranked2[0][0];
  // another top-team row whose text is exactly an account name would make the app see two own rows
  const exact = new Set(accounts.map(a => a.trim().toLowerCase()));
  for (const i of usIdx) if (i !== selfIdx && exact.has(out[i].player_name.trim().toLowerCase())) return decline('two top-team rows read as account names');
  out[selfIdx] = { ...out[selfIdx], player_name: acc, is_self: true };
  void foldUp; void classifyGlyph; void isDigitBlob; void (null as unknown as OcrItem);
  return ok(out);
}
