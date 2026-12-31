// Runs the LIVE reader (page detection, parser, fallback) over every stored image of a database COPY and counts
// the boards OCR returns with a different page type than the stored one. See harness.ts for the env vars.
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { DatabaseSync } from 'node:sqlite';
import { runOcrBinary, type OcrEngine } from './engine';
import { makeOcrReader } from './reader';
import { heldOut } from './harness';

const cache = process.env.OCR_CACHE!;
const eng = (id: number): OcrEngine => async (image, jobs, colors, glyphs) => {
  const args = JSON.stringify(glyphs?.length ? ['g2', jobs, colors, glyphs] : [jobs, colors]);
  const f = jobs.length === 0 && colors.length === 0 && !glyphs?.length ? path.join(cache, 'full', `${id}.json`) : path.join(cache, `${id}-${crypto.createHash('sha1').update(args).digest('hex').slice(0, 12)}.json`);
  if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
  const r = await runOcrBinary(image, jobs, colors, glyphs); fs.writeFileSync(f, JSON.stringify(r)); return r;
};
(async () => {
  const db = new DatabaseSync(process.env.OCR_DB!, { readOnly: true });
  const rows = db.prepare(`SELECT id, group_id, page_type, status, file_path FROM match_scoreboards ORDER BY id`).all() as any[];
  const out: Record<string, number> = {}; const bad: any[] = [];
  let i = 0;
  await Promise.all(Array.from({ length: 4 }, async () => { while (i < rows.length) {
    const r = rows[i++]; if (!fs.existsSync(r.file_path)) continue;
    let fellBack = false;
    const rd = makeOcrReader({ fallback: async () => { fellBack = true; return { is_scoreboard: false, rows: [] }; }, engine: eng(r.id), log: () => {} });
    let got: any; try { got = await rd(r.file_path); } catch (e) { out.error = (out.error ?? 0) + 1; continue; }
    const part = heldOut(r.group_id ?? r.id) ? 'held' : 'tune';
    const k = `${part} stored=${r.page_type ?? 'null'} -> ${fellBack ? 'fallback' : 'ocr:' + got.page_type}`;
    out[k] = (out[k] ?? 0) + 1;
    if (!fellBack && got.page_type !== r.page_type) bad.push({ id: r.id, stored: r.page_type, status: r.status, ocr: got.page_type });
  } }));
  console.log(Object.fromEntries(Object.entries(out).sort()));
  console.log('OCR returned a different page type than stored:', JSON.stringify(bad));
})();
