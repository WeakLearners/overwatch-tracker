// One-off backfill (2026-10-09, Addendum 2): re-read stored 'not_scoreboard' images
// with the three-page classifier. Rows are updated IN PLACE (file_path is UNIQUE and
// ids are referenced), in file_mtime order so a Summary page opens its group before
// the pages that follow. Only rows whose status is 'not_scoreboard' or 'error' are touched, and
// never a matches row.
//
// Usage (from server/, reader set by SCOREBOARD_READER (default ocr = Apple Vision with the Claude plan as fallback; cli = Claude plan only; the paid API is off); back up the DB first):
//   tsx --experimental-sqlite src/scripts/reparseScoreboards.ts 7 13 15 16
//
// OCR rewind (off by default): every row the OCR reader wrote has "reader":"ocr" in raw_json.
//   tsx --experimental-sqlite src/scripts/reparseScoreboards.ts --ocr-marked            lists those rows and changes nothing (opens the file read-only)
//   OVERWATCH_DB_PATH=/path/to/COPY.db tsx ... --ocr-marked --apply                    re-reads the marked PERSONAL rows with the Claude plan reader (never OCR)
// --apply refuses to run unless OVERWATCH_DB_PATH is set. Summary rows (and every other page type) are skipped and listed with the reason:
// a Summary re-read would open a new group and leave the other pages of the match in the old one.
// A Personal re-read keeps the row's own group and match, and rebuilds that match's match_hero_stats rows. It does NOT replace values
// already copied into aim_stats; only the database backup taken before go-live removes those.
import path from 'path';
import dotenv from 'dotenv';
import fs from 'fs';
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
import { getDb, DB_PATH } from '../db/schema';
import { DatabaseSync } from 'node:sqlite';
import { processFile, readScoreboard, callVisionCli, storeScoreboard, type StoreArgs, type VisionFn } from '../lib/scoreboard';
import { rosterHero } from '../lib/scoreboardPages';
import { finalizeGroups } from '../lib/scoreboardPages';
import { organizeAll } from '../lib/scoreboardOrganize';
import { scoreboardDir } from '../lib/scoreboardWatcher';

/** Rows the OCR reader wrote (raw_json carries "reader":"ocr"), oldest first. */
export function selectOcrRows(db: DatabaseSync): { id: number; file_path: string; file_mtime: string; status: string; page_type: string | null; match_id: number | null; group_id: number | null; page_hero: string | null; reason: string | null }[] {
  return db.prepare(`SELECT id, file_path, file_mtime, status, page_type, match_id, group_id, page_hero, reason FROM match_scoreboards WHERE raw_json LIKE '%"reader":"ocr"%' ORDER BY file_mtime, id`).all() as any;
}

type OcrRow = ReturnType<typeof selectOcrRows>[number];

/**
 * Re-read the marked rows with `reader` (the Claude plan reader). Personal rows only: the row is updated in place and keeps its own
 * group, match, status and hero, and the match's match_hero_stats rows are rebuilt (storeScoreboard does that for a matched page).
 * Every other row is skipped and listed with the reason.
 */
export async function reReadMarked(db: DatabaseSync, rows: OcrRow[], reader: VisionFn, log: (l: string) => void): Promise<number> {
  let done = 0;
  for (const r of rows) {
    if (r.page_type !== 'personal') { log(`board ${r.id}: skipped (${r.page_type}: ${r.page_type === 'summary' ? 'a Summary re-read would open a new group and leave the other pages in the old one' : 'only Personal pages are re-read'})`); continue; }
    if (!fs.existsSync(r.file_path)) { log(`board ${r.id}: skipped (file missing)`); continue; }
    const parsed = await reader(r.file_path);
    const hero = rosterHero(parsed.personal?.hero);
    if (parsed.page_type !== 'personal') { log(`board ${r.id}: skipped (the plan reader sees a ${parsed.page_type} page)`); continue; }
    if ((hero ?? null) !== (r.page_hero ?? null)) { log(`board ${r.id}: skipped (hero ${hero} differs from the stored ${r.page_hero})`); continue; }
    storeScoreboard(db, { filePath: r.file_path, mtimeMs: Date.parse(r.file_mtime), status: r.status as StoreArgs['status'], reason: r.reason, raw: parsed, matchId: r.match_id, rows: [], pageType: 'personal', groupId: r.group_id, pageHero: r.page_hero, replaceId: r.id });
    log(`board ${r.id}: re-read in group ${r.group_id}`);
    done++;
  }
  return done;
}

/** The whole command, with its inputs injected so a test can run it. Returns the exit code. */
export async function run(argv: string[], env: NodeJS.ProcessEnv, reader: VisionFn = callVisionCli, log: (l: string) => void = console.log, defaultPath: string = DB_PATH): Promise<number> {
  const explicit = env.OVERWATCH_DB_PATH;
  const dbPath = explicit || defaultPath;
  // Before every branch: a missing file is refused and nothing is created (getDb would make an empty database).
  if (!fs.existsSync(dbPath)) { console.error(`refusing to run: DB file not found at ${dbPath}. Set OVERWATCH_DB_PATH to the real database.`); return 2; }
  if (argv.includes('--ocr-marked')) {
    if (argv.includes('--apply')) {
      if (!explicit) { console.error('refusing --apply: set OVERWATCH_DB_PATH explicitly (a COPY of the database first). It never defaults to the live database.'); return 2; }
      const db = getDb(dbPath);
      const rows = selectOcrRows(db);
      log(`${rows.length} rows carry "reader":"ocr"`);
      const n = await reReadMarked(db, rows, reader, log);
      log(`${n} Personal rows re-read; the others are listed above as skipped`);
      return 0;
    }
    // Dry run: read-only open, no schema code, nothing written.
    const ro = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const rows = selectOcrRows(ro);
      log(`${rows.length} rows carry "reader":"ocr"`);
      for (const r of rows) log(`board ${r.id} ${r.page_type} ${r.status}`);
    } finally { ro.close(); }
    log('dry run: nothing changed (add --apply with OVERWATCH_DB_PATH set, on a copy of the database first)');
    return 0;
  }
  const ids = argv.map(Number).filter(Number.isInteger);
  if (!ids.length) { console.error('give board ids'); return 2; }
  const db = getDb();
  const rows = (db.prepare(`SELECT id, file_path, file_mtime, status FROM match_scoreboards WHERE id IN (${ids.map(() => '?').join(',')}) ORDER BY file_mtime, id`).all(...ids) as unknown as { id: number; file_path: string; file_mtime: string; status: string }[]);
  for (const r of rows) {
    if (r.status !== 'not_scoreboard' && r.status !== 'error') { console.log(`board ${r.id}: status ${r.status}, skipped`); continue; }
    if (!fs.existsSync(r.file_path)) { console.log(`board ${r.id}: file missing, skipped`); continue; }
    const out = await processFile(db, r.file_path, Date.parse(r.file_mtime), readScoreboard, r.id);
    console.log(`board ${r.id}: ${out}`);
  }
  // The groups are old enough now: fill the empty aim fields and file the pages.
  console.log('groups filled:', finalizeGroups(db, Date.now()));
  const dir = scoreboardDir();
  console.log('files moved:', dir ? organizeAll(db, dir) : 'skipped (SCOREBOARD_DIR unset)');
  return 0;
}
if (require.main === module) run(process.argv.slice(2), process.env).then(c => process.exit(c)).catch(e => { console.error(e); process.exit(1); });
