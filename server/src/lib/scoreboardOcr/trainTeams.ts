// Builds digitTemplatesLow.json (the Teams digits at the 125 cut-off) and roleTemplates.json (shield and plus) from the TUNING boards.
// Labels: each stored row's numbers and role. Rows are paired with the icon clusters by position, only when the counts are equal.
//   OCR_DB=... OCR_CACHE=... npx tsx --experimental-sqlite src/lib/scoreboardOcr/trainTeams.ts
import fs from 'fs';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';
import { bindRun, type Glyph } from './engine';
import { cachedEngine, heldOut } from './harness';
import { iconRows, roleStrip, rowGlyphRect, teamsLayout } from './teams';
import { groupNumbers } from './digits';

(async () => {
  const db = new DatabaseSync(process.env.OCR_DB!, { readOnly: true });
  const boards = db.prepare(`SELECT id, group_id, file_path, raw_json FROM match_scoreboards WHERE page_type='teams' AND raw_json IS NOT NULL AND status IN ('matched','unmatched','dismissed') ORDER BY id`).all() as any[];
  const ex: Record<string, { bits: number[]; aspect: number }[]> = {};
  let seq = 0;
  const roleBits: Record<string, number[][]> = { tank: [], support: [] };
  let used = 0, skipped = 0;
  for (const b of boards) {
    if (!fs.existsSync(b.file_path) || heldOut(b.group_id ?? b.id)) continue;
    const run = bindRun(b.file_path, cachedEngine(b.id, process.env.OCR_CACHE!));
    const stored = JSON.parse(b.raw_json).rows as any[];
    const L = teamsLayout((await run()).jobs[0].items);
    if (!L) { skipped++; continue; }
    const icons = iconRows((await run([], [], [roleStrip(L)])).glyphs![0], L);
    if (icons.length !== stored.length) { skipped++; continue; }
    icons.forEach((ic, i) => { const r = stored[i].role; if ((r === 'tank' || r === 'support') && ic.blobs.length === 1) roleBits[r].push(ic.blobs[0].bits); });
    const g = (await run([], [], icons.map(r => rowGlyphRect(L, r)))).glyphs!;
    for (let r = 0; r < icons.length; r++) {
      const groups = groupNumbers(g[r]);
      const want = [stored[r].e, stored[r].a, stored[r].d, stored[r].dmg, stored[r].h, stored[r].mit].map(String);
      if (groups.length !== 6 || groups.some((gr, i) => gr.glyphs.length !== want[i].length)) { skipped++; continue; }
      used++;
      groups.forEach((gr, i) => gr.glyphs.forEach((gl: Glyph, k) => { (ex[want[i][k]] ??= []).push({ bits: gl.bits, aspect: Math.log(gl.w / gl.h) }); seq++; }));
    }
  }
  const digits: Record<string, { bits: number[]; aspect: number }> = {};
  for (const [d, list] of Object.entries(ex)) {
    const n = list.length;
    digits[d] = { bits: list[0].bits.map((_, i) => Math.round(list.reduce((s, e) => s + e.bits[i], 0) / n)), aspect: list.reduce((s, e) => s + e.aspect, 0) / n };
    console.log(d, n);
  }
  // a spread of labelled blobs for the nearest-sample reading: every n-th blob of each digit, at most 80 each
  const samples = Object.entries(ex).flatMap(([dg, list]) => { const step = Math.max(1, Math.floor(list.length / 80)); return list.filter((_, i) => i % step === 0).slice(0, 80).map(e => ({ d: dg, bits: e.bits, aspect: Math.round(e.aspect * 1000) / 1000 })); });
  fs.writeFileSync(path.join(__dirname, 'digitTemplatesLow.json'), JSON.stringify({ digits, samples }));
  const mean = (l: number[][]) => l[0].map((_, i) => Math.round(l.reduce((s, e) => s + e[i], 0) / l.length));
  fs.writeFileSync(path.join(__dirname, 'roleTemplates.json'), JSON.stringify({ tank: mean(roleBits.tank), support: mean(roleBits.support) }));
  console.log({ used, skipped, tank: roleBits.tank.length, support: roleBits.support.length });
})();
