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
