// Builds rankDigitTemplates.json: the shapes of the small green and red digits of the hero SR change on the Rank page.
// Labels come from the TUNING boards only, where two Vision reads of the same digits agree and the blob count matches.
//   OCR_DB=... OCR_CACHE=... npx tsx --experimental-sqlite src/lib/scoreboardOcr/trainRankDigits.ts
import fs from 'fs';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';
import { bindRun } from './engine';
import { cachedEngine, heldOut } from './harness';
import { findHeroLabels, deltaRect, deltaGlyphRect } from './rank';
import { isDigitBlob } from './digits';

(async () => {
  const db = new DatabaseSync(process.env.OCR_DB!, { readOnly: true });
  const boards = db.prepare(`SELECT id, group_id, file_path FROM match_scoreboards WHERE page_type='rank' AND raw_json IS NOT NULL AND status IN ('matched','unmatched','dismissed') ORDER BY id`).all() as any[];
  const ex: Record<string, { bits: number[]; aspect: number }[]> = {};
  let used = 0, skipped = 0;
  for (const b of boards) {
    if (!fs.existsSync(b.file_path) || heldOut(b.group_id ?? b.id)) continue;
    const run = bindRun(b.file_path, cachedEngine(b.id, process.env.OCR_CACHE!));
    const first = (await run()).jobs[0].items;
    const lab = await findHeroLabels(run, first);
    if (!lab.ok) continue;
    for (const l of lab.value) {
      const r = await run([{ ...deltaRect(l), scale: 3, mode: 2 }, { ...deltaRect(l), scale: 2, mode: 2 }], [], [deltaGlyphRect(l)]);
      const rd = (j: number) => r.jobs[j].items.map(i => i.t).join(' ').replace(/[^0-9]/g, '');
      const a = rd(0), c = rd(1);
      const blobs = r.glyphs![0].filter(isDigitBlob);
      if (!a || a !== c || a.length !== blobs.length) { skipped++; continue; }
      used++;
      blobs.forEach((g, k) => (ex[a[k]] ??= []).push({ bits: g.bits, aspect: Math.log(g.w / g.h) }));
    }
  }
  const digits: Record<string, { bits: number[]; aspect: number }> = {};
  for (const [d, list] of Object.entries(ex)) {
    const n = list.length;
    digits[d] = { bits: list[0].bits.map((_, i) => Math.round(list.reduce((s, e) => s + e.bits[i], 0) / n)), aspect: list.reduce((s, e) => s + e.aspect, 0) / n };
    console.log(d, n);
  }
  fs.writeFileSync(path.join(__dirname, 'rankDigitTemplates.json'), JSON.stringify({ digits }));
  console.log({ used, skipped });
})();
