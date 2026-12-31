// Accuracy harness: compares OCR parsers with the stored readings of a COPY of the database.
// Never opens the live database. Run:
//   OCR_DB=/tmp/copy/overwatch.db OCR_CACHE=/tmp/ocr-cache OCR_OUT=/tmp/ocr-out \
//   npx tsx --experimental-sqlite src/lib/scoreboardOcr/harness.ts summary [tune|held|all]
// The split is fixed: a board is held out when hash(group id, else board id) mod 10 < 3 (about 30%).
// Output files hold player names and screenshot paths: keep OCR_OUT outside the repo.
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { DatabaseSync } from 'node:sqlite';
import { runOcrBinary, type OcrEngine, bindRun } from './engine';
import { PAGE_READERS, type PageKind } from './index';
import { COMPARERS, type FieldDiff } from './compare';

export const heldOut = (key: number) => (Math.imul(key, 2654435761) >>> 0) % 10 < 3;

export function cachedEngine(boardId: number, dir: string): OcrEngine {
  fs.mkdirSync(path.join(dir, 'full'), { recursive: true });
  return async (image, jobs, colors, glyphs, tints) => {
    const args = JSON.stringify(tints?.length ? ['t3', jobs, colors, glyphs, tints] : glyphs?.length ? ['g2', jobs, colors, glyphs] : [jobs, colors]);
    const f = jobs.length === 0 && colors.length === 0 && !glyphs?.length && !tints?.length ? path.join(dir, 'full', `${boardId}.json`)
      : path.join(dir, `${boardId}-${crypto.createHash('sha1').update(args).digest('hex').slice(0, 12)}.json`);
    if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
    const r = await runOcrBinary(image, jobs, colors, glyphs, tints);
    fs.writeFileSync(f, JSON.stringify(r));
    return r;
  };
}

async function main() {
  const kind = process.argv[2] as PageKind;
  const part = process.argv[3] ?? 'tune';
  const dbPath = process.env.OCR_DB!, cache = process.env.OCR_CACHE!, out = process.env.OCR_OUT!;
  if (!dbPath || !cache || !out || !PAGE_READERS[kind]) throw new Error('set OCR_DB, OCR_CACHE, OCR_OUT and a page kind');
  if (dbPath.includes('/Code/overwatch/data')) throw new Error('refusing to open the live database');
  fs.mkdirSync(out, { recursive: true });
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const boards = db.prepare(`SELECT id, group_id, file_path, raw_json FROM match_scoreboards WHERE page_type = ? AND raw_json IS NOT NULL AND status IN ('matched','unmatched','dismissed') ORDER BY id`).all(kind) as any[];
  const sel = boards.filter(b => fs.existsSync(b.file_path) && (part === 'all' || (part === 'held') === heldOut(b.group_id ?? b.id)));
  const accounts = (db.prepare(`SELECT DISTINCT account FROM matches WHERE account IS NOT NULL AND TRIM(account) <> ''`).all() as { account: string }[]).map(r => r.account);
  const read = (run: any) => PAGE_READERS[kind](run, { accounts }), compare = COMPARERS[kind];
  const stats = { boards: sel.length, read: 0, declined: 0, fieldsRead: 0, fieldsOk: 0, boardsExact: 0, ms: 0 };
  const declines: Record<string, number> = {};
  const wrong: any[] = [];
  const declineList: any[] = [];
  const fieldErr: Record<string, number> = {};
  let next = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (next < sel.length) {
      const b = sel[next++];
      const t0 = Date.now();
      const res = await read(bindRun(b.file_path, cachedEngine(b.id, cache)));
      stats.ms += Date.now() - t0;
      if (!res.ok) { stats.declined++; const k = res.reason.replace(/"[^"]*"|\d+/g, '#'); declines[k] = (declines[k] ?? 0) + 1; declineList.push({ id: b.id, file: b.file_path, reason: res.reason }); continue; }
      stats.read++;
      const stored = JSON.parse(b.raw_json);
      if (kind === 'teams') {
        // raw_json holds the model's own highlight guess; the app's is_self is the row whose name matches an account (scoreboard_rows, set by resolveSelf)
        const sr = db.prepare(`SELECT is_self FROM scoreboard_rows WHERE scoreboard_id = ? ORDER BY team DESC, slot`).all(b.id) as { is_self: number }[];
        if (sr.length === stored.rows.length) stored.rows.forEach((r: any, i: number) => { r.is_self = !!sr[i].is_self; });
      }
      const diffs: FieldDiff[] = compare(res.value, stored);
      stats.fieldsRead += diffs.length;
      const bad = diffs.filter(d => !d.ok);
      stats.fieldsOk += diffs.length - bad.length;
      if (!bad.length) stats.boardsExact++;
      for (const d of bad) fieldErr[d.field] = (fieldErr[d.field] ?? 0) + 1;
      if (bad.length) wrong.push({ id: b.id, file: b.file_path, bad });
    }
  }));
  const rep = { kind, part, ...stats, fieldAccuracy: stats.fieldsOk / Math.max(1, stats.fieldsRead), boardExact: stats.boardsExact / Math.max(1, stats.read), declineRate: stats.declined / Math.max(1, stats.boards), msPerBoard: stats.ms / Math.max(1, stats.boards), declines, fieldErr };
  fs.writeFileSync(path.join(out, `${kind}-${part}-wrong.json`), JSON.stringify(wrong.sort((a, b) => a.id - b.id), null, 1));
  fs.writeFileSync(path.join(out, `${kind}-${part}-declines.json`), JSON.stringify(declineList.sort((a, b) => a.id - b.id), null, 1));
  console.log(JSON.stringify(rep, null, 1));
}
if (process.argv[1]?.endsWith('harness.ts')) main().catch(e => { console.error(e); process.exit(1); });
