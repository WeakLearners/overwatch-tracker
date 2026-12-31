// Other players' names are not kept (Sean, 2026-12-31). One module, no imports, so both scoreboard.ts and scoreboardPages.ts can use it.

/**
 * Sean, 2026-12-31: "i have no need for other players' names". The app keeps the own row's name (it links a board to a logged match) and
 * no other name. This is the ONE place that removes them. Both readers (OCR and the Claude plan reader) go through processTeams, so both
 * come through here, after the own row is resolved and before anything is stored.
 * Returns copies. `selfIndex` null blanks every row (a board whose own row is not known and is not kept for a re-resolve).
 */
export function scrubOtherNames<T extends { rows: { player_name: string }[] }>(parsed: T, selfIndex: number | null): T {
  return { ...parsed, rows: parsed.rows.map((r, i) => (i === selfIndex ? r : { ...r, player_name: '' })) };
}

/** The same for a stored raw_json text of a Teams page (settleFailedPages). Returns null when there is nothing to change. */
export function scrubRawNames(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const p = JSON.parse(raw);
    if (!Array.isArray(p?.rows) || !p.rows.some((r: any) => r?.player_name)) return null;
    return JSON.stringify(scrubOtherNames(p, null));
  } catch { return null; }
}

/**
 * The ONE function every move of a Teams board out of status 'error' calls (dismiss by hand, Reset, settle after a hand-saved match, the layout migration).
 * An unresolved board keeps every name in raw_json for reresolveSelfErrors; once it is dismissed nothing re-resolves it, so the names go.
 * Idempotent. Touches only a Teams page (or an old page with no page type) that still holds a name.
 */
export function scrubBoardNames(db: { prepare(sql: string): { get(...a: any[]): any; run(...a: any[]): any } }, boardId: number): boolean {
  const b = db.prepare(`SELECT raw_json FROM match_scoreboards WHERE id = ? AND (page_type IS NULL OR page_type = 'teams')`).get(boardId) as { raw_json: string | null } | undefined;
  const clean = b ? scrubRawNames(b.raw_json) : null;
  if (clean == null) return false;
  db.prepare(`UPDATE match_scoreboards SET raw_json = ? WHERE id = ?`).run(clean, boardId);
  return true;
}

/** Run `fn` as one unit that nests inside an open transaction (a savepoint): the name removal and the status change succeed or fail together. */
export function inSavepoint<T>(db: { exec(sql: string): void }, fn: () => T): T {
  db.exec('SAVEPOINT scrub_names');
  try { const r = fn(); db.exec('RELEASE scrub_names'); return r; }
  catch (e) { db.exec('ROLLBACK TO scrub_names'); db.exec('RELEASE scrub_names'); throw e; }
}
