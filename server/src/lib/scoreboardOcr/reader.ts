// The OCR reader: a VisionFn that reads with Apple Vision when it can and hands every other image to the fallback
// (the Claude plan reader, `claude -p`). Never the paid API.
import type { ParsedScoreboard } from '../scoreboard';
import type { VisionFn } from '../scoreboard';
import { bindRun, ocrAvailable, runOcrBinary, type OcrEngine } from './engine';
import { detectPage } from './detect';
import { PAGE_READERS, OCR_PASSED_PAGES, type PageKind } from './index';

/** A new set of empty page objects for every call: no two readings share an array or an object. */
const empty = () => ({
  rows: [] as ParsedScoreboard['rows'],
  summary: { map: '', result: '', score_us: 0, score_them: 0, game_mode: '', date_text: '', game_length: '', heroes: [], elims: 0, assists: 0, deaths: 0 },
  personal: { hero: '', tiles: [] },
  rank: { result: '', rank_text: '', progress_text: '', change_text: '', percentile_text: '', modifiers: [], points_total: '', points_change: '', reward_progress: '', heroes: [] },
});

/**
 * The full object the Claude schema returns, so stored raw_json looks the same whichever reader ran, plus `reader: "ocr"`.
 * The marker lets Engineering find every row the OCR reader wrote (docs/scoreboard-ocr.md, "Go live and rewind").
 */
export function toParsed(page: PageKind, value: any): ParsedScoreboard {
  const e = empty();
  const base: any = { is_scoreboard: true, page_type: page, rows: e.rows, summary: e.summary, personal: e.personal, rank: e.rank, reader: 'ocr' };
  if (page === 'teams') base.rows = value;
  else base[page] = value;
  return base as ParsedScoreboard;
}

/** Total time for one image. Every helper call is checked against it, so a hung helper cannot hold the watcher for minutes. */
export const OCR_IMAGE_BUDGET_MS = 30_000;

export interface OcrReaderDeps {
  /** Test hook: the time budget of one image. */
  budgetMs?: number;
  fallback: VisionFn;
  /** The player's known account names (matches.account); the Teams parser matches its own row against them. */
  accounts?: () => string[];
  engine?: OcrEngine;
  passed?: ReadonlySet<PageKind>;
  /** Test hook. Default: the helper binary exists and this is macOS. */
  available?: () => boolean;
  log?: (line: string) => void;
}

export function makeOcrReader(deps: OcrReaderDeps): VisionFn {
  const engine = deps.engine ?? runOcrBinary;
  const passed = deps.passed ?? OCR_PASSED_PAGES;
  const available = deps.available ?? ocrAvailable;
  const log = deps.log ?? ((l: string) => console.warn(l));
  let warnedMissing = false;
  return async (filePath) => {
    if (!available()) {
      if (!warnedMissing) { warnedMissing = true; log('[scoreboard] OCR helper not available (build it with tools/scoreboard-ocr/build.sh); reading with the Claude plan reader'); }
      return deps.fallback(filePath);
    }
    const t0 = Date.now(), budget = deps.budgetMs ?? OCR_IMAGE_BUDGET_MS;
    // The limit is real: each helper call gets only the time that is left of the budget (never more than OCR_TIMEOUT_MS).
    const timed: OcrEngine = (img, jobs, colors, glyphs, tints) => {
      const left = budget - (Date.now() - t0);
      return left <= 0 ? Promise.reject(new Error(`time limit of ${Math.round(budget / 1000)} s for one image`)) : engine(img, jobs, colors, glyphs, tints, left);
    };
    const run = bindRun(filePath, timed);
    try {
      const first = await run();
      const page = await detectPage(run, first);
      if (page === 'other' || !passed.has(page)) return deps.fallback(filePath);
      const res = await PAGE_READERS[page](run, { accounts: deps.accounts?.() ?? [] });
      if (!res.ok) { log(`[scoreboard] OCR declined a ${page} page (${res.reason}); reading with the Claude plan reader`); return deps.fallback(filePath); }
      return toParsed(page, res.value);
    } catch (err) {
      log(`[scoreboard] OCR failed (${(err as Error).message}); reading with the Claude plan reader`);
      return deps.fallback(filePath);
    }
  };
}
