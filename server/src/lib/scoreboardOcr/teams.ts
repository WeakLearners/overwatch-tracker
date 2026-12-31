// Teams page parser: two blocks of player rows (top = our team), columns E A D DMG H MIT.
import type { ParsedRow } from '../scoreboard';
import type { OcrItem, OcrRun } from './engine';
import { cy, cx } from './text';
import { groupNumbers, readGroup } from './digits';
import { type Parsed, ok, decline } from './types';

const KEYS = ['e', 'a', 'd', 'dmg', 'h', 'mit'] as const;
const NUMTXT = /^\d[\d,]*$/;

const num = (t: string) => { const c = t.replace(/[‚،٫.]/g, ',').replace(/[Oo]/g, '0').replace(/[Il|]/g, '1').replace(/\s/g, ''); return NUMTXT.test(c) ? Number(c.replace(/,/g, '')) : null; };

/** Row anchors: the big player-name lines (the title line under a name is smaller) and the numbers of the DMG column. A row is one anchor; anchors less than 40 px apart are the same row. */
export function teamRowAnchors(first: OcrItem[]): { y: number; team: 'us' | 'them' }[] | null {
  const anchors = [
    ...first.filter(i => i.x > 820 && i.x < 1100 && i.h >= 31 && /[A-Za-z0-9]{2}/.test(i.t) && !/^[A▲•+]\s/.test(i.t)),
    ...first.filter(i => cx(i) > 1440 && cx(i) < 1600 && i.h >= 20 && NUMTXT.test(i.t.replace(/[‚.]/g, ','))),
  ].sort((a, b) => cy(a) - cy(b));
  const rows: OcrItem[] = [];
  for (const a of anchors) { const last = rows[rows.length - 1]; if (last && cy(a) - cy(last) < 40) { if (a.x < 1100) rows[rows.length - 1] = a; } else rows.push(a); }
  if (rows.length < 2) return null;
  const vs = first.find(i => /^VS$/i.test(i.t.trim()) && i.h > 50);
  const split = vs ? cy(vs) : (() => { let g = 0, at = 0; for (let k = 1; k < rows.length; k++) { const d = cy(rows[k]) - cy(rows[k - 1]); if (d > g) { g = d; at = (cy(rows[k]) + cy(rows[k - 1])) / 2; } } return at; })();
  const us = rows.filter(n => cy(n) < split).length, them = rows.length - us;
  if (!us || us > 6 || them > 6) return null;
  return rows.map(r => ({ y: cy(r), team: cy(r) < split ? 'us' as const : 'them' as const }));
}
export const ROW_GLYPH_RECT = (r: { y: number }) => ({ x: 1170, y: r.y - 34, w: 700, h: 68 });

export async function parseTeams(run: OcrRun): Promise<Parsed<ParsedRow[]>> {
  const first = (await run()).jobs[0].items;
  const rowsAt = teamRowAnchors(first);
  if (!rowsAt) return decline('no player rows found');
  const nUs = rowsAt.filter(r => r.team === 'us').length;
  const roles = rolesByPosition(nUs, rowsAt.length - nUs);
  if (!roles) return decline(`short board (${nUs} v ${rowsAt.length - nUs}): roles need the icons`);
  // Numbers by shape (the ten digit templates). Vision then reads the same strip as a cross-check where it sees a number.
  const second = await run(rowsAt.map(r => ({ x: 1170, y: r.y - 34, w: 700, h: 68, scale: 3, mode: 1 })), [], rowsAt.map(ROW_GLYPH_RECT));
  const names = first.filter(i => i.x > 820 && i.x < 1100 && i.h >= 31 && !/^[A▲•+]\s/.test(i.t));
  const rows: ParsedRow[] = [];
  for (let r = 0; r < rowsAt.length; r++) {
    const groups = groupNumbers(second.glyphs![r]);
    // Every cell holds a number, so a row has exactly six groups, in the order E A D DMG H MIT (the column x differs between game versions).
    if (groups.length !== 6) return decline(`row ${r}: ${groups.length} numbers instead of 6`);
    const vals = groups.map(g => readGroup(g.glyphs));
    if (vals.some(v => v == null)) return decline(`row ${r}: a number's digits are unclear`);
    // cross-check with Vision: every number it read must equal the shape reading
    const seen = second.jobs[r].items.sort((a, b) => a.x - b.x).flatMap(i => i.t.trim().split(/\s+/)).map(num).filter(v => v != null) as number[];
    for (const v of seen) if (!vals.includes(v)) return decline(`row ${r}: shape reading and Vision disagree`);
    const team = rowsAt[r].team;
    const nm = names.filter(i => Math.abs(cy(i) - rowsAt[r].y) < 30).sort((a, b) => b.h - a.h)[0];
    rows.push({ team, role: (team === 'us' ? roles.us : roles.them)[team === 'us' ? r : r - nUs], is_self: false, player_name: nm ? nm.t.trim() : '', e: vals[0]!, a: vals[1]!, d: vals[2]!, dmg: vals[3]!, h: vals[4]!, mit: vals[5]! });
  }
  return ok(rows);
}

/** The game sorts each team tank, damage, support: 5v5 is 1-2-2, 6v6 is 2-2-2. A short board (a leaver) has no fixed pattern. */
export function rolesByPosition(us: number, them: number): { us: ParsedRow['role'][]; them: ParsedRow['role'][] } | null {
  if (us !== them) return null;
  if (us === 5) { const r: ParsedRow['role'][] = ['tank', 'dps', 'dps', 'support', 'support']; return { us: r, them: r }; }
  if (us === 6) { const r: ParsedRow['role'][] = ['tank', 'tank', 'dps', 'dps', 'support', 'support']; return { us: r, them: r }; }
  return null;
}
