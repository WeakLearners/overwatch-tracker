// Runs the LIVE reader (page detection, parser, fallback) over every stored image of a database COPY and counts
// the boards OCR returns with a different page type than the stored one. See harness.ts for the env vars.
// The engine is the harness one (cachedEngine), so tints and glyph jobs are cached and passed on like the live engine does.
// Teams is added to the passed pages when LIVE_TEAMS=1 (to test the Teams code before it goes live). Output holds screenshot paths: keep it outside the repo.
import fs from 'fs';
import { DatabaseSync } from 'node:sqlite';
import { makeOcrReader } from './reader';
import { OCR_PASSED_PAGES, type PageKind } from './index';
import { heldOut, cachedEngine } from './harness';

(async () => {
  const dbPath = process.env.OCR_DB!;
  if (!dbPath || !process.env.OCR_CACHE) throw new Error('set OCR_DB and OCR_CACHE');
  if (dbPath.includes('/Code/overwatch/data')) throw new Error('refusing to open the live database');
  const cache = process.env.OCR_CACHE;
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const accounts = (db.prepare(`SELECT DISTINCT account FROM matches WHERE account IS NOT NULL AND TRIM(account) <> ''`).all() as { account: string }[]).map(r => r.account);
  const passed = new Set<PageKind>(OCR_PASSED_PAGES);
  if (process.env.LIVE_TEAMS === '1') passed.add('teams');
  const rows = db.prepare(`SELECT id, group_id, page_type, status, file_path FROM match_scoreboards ORDER BY id`).all() as any[];
  const out: Record<string, number> = {}; const bad: any[] = []; const fell: any[] = [];
  let i = 0, missing = 0, errors = 0;
  await Promise.all(Array.from({ length: 4 }, async () => { while (i < rows.length) {
    const r = rows[i++]; if (!fs.existsSync(r.file_path)) { missing++; continue; }
    let fellBack = false;
    const rd = makeOcrReader({ fallback: async () => { fellBack = true; return { is_scoreboard: false, rows: [] }; }, engine: cachedEngine(r.id, cache), accounts: () => accounts, passed, log: () => {} });
    let got: any; try { got = await rd(r.file_path); } catch { errors++; continue; }
    const part = heldOut(r.group_id ?? r.id) ? 'held' : 'tune';
    const k = `${part} stored=${r.page_type ?? 'null'} -> ${fellBack ? 'fallback' : 'ocr:' + got.page_type}`;
    out[k] = (out[k] ?? 0) + 1;
    if (!fellBack && got.page_type !== r.page_type) bad.push({ id: r.id, stored: r.page_type, status: r.status, ocr: got.page_type });
    if (!fellBack && got.page_type === 'teams' && got.rows.some((x: any) => !x.is_self && x.player_name)) bad.push({ id: r.id, problem: 'other name returned' });
  } }));
  console.log(JSON.stringify({ images: rows.length, missingFile: missing, readerErrors: errors }));
  console.log(Object.fromEntries(Object.entries(out).sort()));
  console.log('OCR returned a different page type than stored:', JSON.stringify(bad));
  void fell;
})();
