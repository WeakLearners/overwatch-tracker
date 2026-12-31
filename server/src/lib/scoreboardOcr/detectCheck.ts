// Checks detectPage against the stored page types of a database COPY (see harness.ts for the env vars).
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { DatabaseSync } from 'node:sqlite';
import { runOcrBinary, bindRun, type OcrEngine } from './engine';
import { detectPage } from './detect';

const cache = process.env.OCR_CACHE!;
const eng = (id: number): OcrEngine => async (image, jobs, colors) => {
  const args = JSON.stringify([jobs, colors]);
  const f = jobs.length === 0 && colors.length === 0 ? path.join(cache, 'full', `${id}.json`) : path.join(cache, `${id}-${crypto.createHash('sha1').update(args).digest('hex').slice(0, 12)}.json`);
  if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
  const r = await runOcrBinary(image, jobs, colors); fs.writeFileSync(f, JSON.stringify(r)); return r;
};
(async () => {
  const db = new DatabaseSync(process.env.OCR_DB!, { readOnly: true });
  const rows = db.prepare(`SELECT id, page_type, file_path FROM match_scoreboards WHERE page_type IN ('summary','teams','personal','rank','other') AND status IN ('matched','unmatched','dismissed','not_scoreboard') ORDER BY id`).all() as any[];
  const conf: Record<string, number> = {}; const bad: any[] = [];
  let i = 0;
  await Promise.all(Array.from({ length: 4 }, async () => { while (i < rows.length) {
    const r = rows[i++]; if (!fs.existsSync(r.file_path)) continue;
    const run = bindRun(r.file_path, eng(r.id));
    let got: string;
    try { got = await detectPage(run, await run()); } catch { got = 'error'; }
    const k = `${r.page_type}->${got}`; conf[k] = (conf[k] ?? 0) + 1;
    if (got !== r.page_type && !(r.page_type === 'other' && got === 'other')) bad.push({ id: r.id, want: r.page_type, got });
  } }));
  console.log(conf);
  fs.writeFileSync(path.join(process.env.OCR_OUT!, 'detect-bad.json'), JSON.stringify(bad));
})();
