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
//   tsx --experimental-sqlite src/scripts/reparseScoreboards.ts --ocr-marked            lists those row ids and changes nothing
//   tsx --experimental-sqlite src/scripts/reparseScoreboards.ts --ocr-marked --apply    re-reads them with the Claude plan reader (never OCR), in place
// Run --apply on a COPY of the database first (OVERWATCH_DB_PATH). It re-runs the normal pipeline for each row (matching, groups, hero stats).
import path from 'path';
import dotenv from 'dotenv';
import fs from 'fs';
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
import { getDb, DB_PATH } from '../db/schema';
import type { DatabaseSync } from 'node:sqlite';
import { processFile, readScoreboard, callVisionCli } from '../lib/scoreboard';
import { finalizeGroups } from '../lib/scoreboardPages';
import { organizeAll } from '../lib/scoreboardOrganize';
import { scoreboardDir } from '../lib/scoreboardWatcher';

/** Rows the OCR reader wrote (raw_json carries "reader":"ocr"), oldest first. */
export function selectOcrRows(db: DatabaseSync): { id: number; file_path: string; file_mtime: string; status: string; page_type: string | null }[] {
  return db.prepare(`SELECT id, file_path, file_mtime, status, page_type FROM match_scoreboards WHERE raw_json LIKE '%"reader":"ocr"%' ORDER BY file_mtime, id`).all() as any;
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--ocr-marked')) {
    const db0 = getDb();
    const rows = selectOcrRows(db0);
    console.log(`${rows.length} rows carry "reader":"ocr"`);
    for (const r of rows) console.log(`board ${r.id} ${r.page_type} ${r.status}`);
    if (!argv.includes('--apply')) { console.log('dry run: nothing changed (add --apply, on a copy of the database first)'); return; }
    for (const r of rows) {
      if (!fs.existsSync(r.file_path)) { console.log(`board ${r.id}: file missing, skipped`); continue; }
      console.log(`board ${r.id}: ${await processFile(db0, r.file_path, Date.parse(r.file_mtime), callVisionCli, r.id)}`);
    }
    console.log('groups filled:', finalizeGroups(db0, Date.now()));
    return;
  }
  const ids = argv.map(Number).filter(Number.isInteger);
  if (!ids.length) { console.error('give board ids'); process.exit(2); }
  const dbPath = DB_PATH;
  if (!fs.existsSync(dbPath)) { console.error(`refusing to run: DB file not found at ${dbPath}. Set OVERWATCH_DB_PATH to the real database.`); process.exit(2); }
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
}
if (require.main === module) main().catch(e => { console.error(e); process.exit(1); });
