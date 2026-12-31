// The OCR reader: a VisionFn that reads with Apple Vision when it can and hands every other image to the fallback
// (the Claude plan reader, `claude -p`). Never the paid API.
import type { ParsedScoreboard } from '../scoreboard';
import type { VisionFn } from '../scoreboard';
import { bindRun, ocrAvailable, runOcrBinary, type OcrEngine } from './engine';
import { detectPage } from './detect';
import { PAGE_READERS, OCR_PASSED_PAGES, type PageKind } from './index';

const EMPTY = {
  rows: [] as ParsedScoreboard['rows'],
  summary: { map: '', result: '', score_us: 0, score_them: 0, game_mode: '', date_text: '', game_length: '', heroes: [], elims: 0, assists: 0, deaths: 0 },
  personal: { hero: '', tiles: [] },
  rank: { result: '', rank_text: '', progress_text: '', change_text: '', percentile_text: '', modifiers: [], points_total: '', points_change: '', reward_progress: '', heroes: [] },
};

/** The full object the Claude schema returns, so stored raw_json looks the same whichever reader ran. */
export function toParsed(page: PageKind, value: any): ParsedScoreboard {
  const base: any = { is_scoreboard: true, page_type: page, rows: EMPTY.rows, summary: EMPTY.summary, personal: EMPTY.personal, rank: EMPTY.rank };
  if (page === 'teams') base.rows = value;
  else base[page] = value;
  return base as ParsedScoreboard;
}

export interface OcrReaderDeps {
  fallback: VisionFn;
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
    const run = bindRun(filePath, engine);
    try {
      const first = await run();
      const page = await detectPage(run, first);
      if (page === 'other' || page === 'rank' || !passed.has(page)) return deps.fallback(filePath);
      const res = await PAGE_READERS[page](run);
      if (!res.ok) { log(`[scoreboard] OCR declined a ${page} page (${res.reason}); reading with the Claude plan reader`); return deps.fallback(filePath); }
      return toParsed(page, res.value);
    } catch (err) {
      log(`[scoreboard] OCR failed (${(err as Error).message}); reading with the Claude plan reader`);
      return deps.fallback(filePath);
    }
  };
}
