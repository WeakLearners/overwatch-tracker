// Builds digitTemplates.json from the TUNING boards of a database copy: each Teams row's stored numbers label its blobs.
//   OCR_DB=... OCR_CACHE=... npx tsx --experimental-sqlite src/lib/scoreboardOcr/trainDigits.ts
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { DatabaseSync } from 'node:sqlite';
import { runOcrBinary, bindRun, type OcrEngine, type Glyph } from './engine';
import { teamRowAnchors, ROW_GLYPH_RECT } from './teams';
import { groupNumbers, isDigitBlob } from './digits';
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
  const boards = db.prepare(`SELECT id, group_id, file_path, raw_json FROM match_scoreboards WHERE page_type='teams' AND raw_json IS NOT NULL AND status IN ('matched','unmatched','dismissed') ORDER BY id`).all() as any[];
  const ex: Record<string, { bits: number[]; aspect: number }[]> = {};
  let used = 0, skipped = 0;
  for (const b of boards) {
    if (!fs.existsSync(b.file_path) || heldOut(b.group_id ?? b.id)) continue;
    const run = bindRun(b.file_path, eng(b.id));
    const first = (await run()).jobs[0].items;
    const rows = teamRowAnchors(first);
    const stored = JSON.parse(b.raw_json).rows as any[];
    if (!rows || rows.length !== stored.length) { skipped++; continue; }
    const g = (await run([], [], rows.map(r => ROW_GLYPH_RECT(r)))).glyphs!;
    for (let r = 0; r < rows.length; r++) {
      const groups = groupNumbers(g[r]);
      const want = [stored[r].e, stored[r].a, stored[r].d, stored[r].dmg, stored[r].h, stored[r].mit].map(String);
      if (groups.length !== 6 || groups.some((gr, i) => gr.glyphs.length !== want[i].length)) { skipped++; continue; }
      used++;
      groups.forEach((gr, i) => gr.glyphs.forEach((gl: Glyph, k) => { (ex[want[i][k]] ??= []).push({ bits: gl.bits, aspect: Math.log(gl.w / gl.h) }); }));
    }
  }
  const digits: Record<string, { bits: number[]; aspect: number }> = {};
  for (const [d, list] of Object.entries(ex)) {
    const n = list.length;
    digits[d] = { bits: list[0].bits.map((_, i) => Math.round(list.reduce((s, e) => s + e.bits[i], 0) / n)), aspect: list.reduce((s, e) => s + e.aspect, 0) / n };
    console.log(d, n);
  }
  fs.writeFileSync(path.join(__dirname, 'digitTemplates.json'), JSON.stringify({ digits }));
  console.log({ used, skipped });
})();
