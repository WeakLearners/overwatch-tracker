import type { OcrRun } from './engine';
import type { Parsed } from './types';
import { parseSummary } from './summary';
import { parsePersonal } from './personal';
import { parseTeams } from './teams';
import { parseRank } from './rank';

export type PageKind = 'summary' | 'personal' | 'teams' | 'rank';
/** `ctx.accounts`: the player's known account names (the Teams parser needs them to name its own row). */
export const PAGE_READERS: Record<PageKind, (run: OcrRun, ctx?: { accounts?: string[] }) => Promise<Parsed<any>>> = {
  summary: parseSummary,
  personal: parsePersonal,
  teams: parseTeams,
  rank: parseRank,
};

/**
 * Page types that read by OCR in the live reader: the ones that passed the 99% gate on the held-out boards
 * (docs/scoreboard-ocr.md). Every other page type, and every board the parser declines, goes to the Claude plan reader.
 */
export const OCR_PASSED_PAGES: ReadonlySet<PageKind> = new Set<PageKind>(['summary', 'personal', 'rank', 'teams']);
