// Finds matches that the database holds two or more times: every column equal
// except the id, and equal hero rows. Read-only. It never deletes or writes.
// On 2026-12-22, 190 such copies sat in the live tracker for seven months and
// made the "after a loss" gap look like 14.5 points when it was 2.1.
//
// It reads the columns from the handle (PRAGMA), so it works on the tracker
// database and on the lab replica, which holds a subset of the columns.
import type { DatabaseSync } from 'node:sqlite';

export interface DuplicateGroup {
  ids: number[]; // match ids in the group, oldest first (length 2 or more)
}

function columnsExceptKeys(db: DatabaseSync, table: string, skip: string[]): string[] {
  const info = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return info.map(c => c.name).filter(n => !skip.includes(n));
}

export function findDuplicateMatches(db: DatabaseSync): DuplicateGroup[] {
  const matchCols = columnsExceptKeys(db, 'matches', ['id']);
  if (matchCols.length === 0) return [];
  const heroCols = columnsExceptKeys(db, 'match_heroes', ['match_id']);

  // Hero rows for each match, in slot order, as one text signature.
  const heroSig = new Map<number, string>();
  if (heroCols.length > 0) {
    const order = heroCols.includes('slot') ? 'match_id, slot' : 'match_id';
    const rows = db.prepare(
      `SELECT match_id, ${heroCols.join(', ')} FROM match_heroes ORDER BY ${order}`
    ).all() as Record<string, unknown>[];
    for (const r of rows) {
      const id = r.match_id as number;
      const part = JSON.stringify(heroCols.map(c => r[c] ?? null));
      heroSig.set(id, (heroSig.get(id) ?? '') + part);
    }
  }

  const rows = db.prepare(
    `SELECT id, ${matchCols.join(', ')} FROM matches ORDER BY id`
  ).all() as Record<string, unknown>[];

  const groups = new Map<string, number[]>();
  for (const r of rows) {
    const id = r.id as number;
    const key = JSON.stringify(matchCols.map(c => r[c] ?? null)) + '|' + (heroSig.get(id) ?? '');
    const list = groups.get(key);
    if (list) list.push(id);
    else groups.set(key, [id]);
  }
  return [...groups.values()].filter(ids => ids.length > 1).map(ids => ({ ids }));
}

// One line for the nightly report, or null when there is nothing to say.
export function describeDuplicateMatches(groups: DuplicateGroup[]): string | null {
  if (groups.length === 0) return null;
  const extra = groups.reduce((n, g) => n + g.ids.length - 1, 0);
  const sample = groups.slice(0, 3).map(g => g.ids.join('=')).join(', ');
  return `*Duplicate matches:* ${groups.length} groups (${extra} extra copies), for example ${sample}. Figures count each copy.`;
}
