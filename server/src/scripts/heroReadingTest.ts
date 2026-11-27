// Read-only accuracy test: can a portrait template match name the hero on a saved Teams board?
// No product code calls this. It writes nothing but stdout (and crops, when --crops is given).
// Usage (from server/): tsx --experimental-sqlite src/scripts/heroReadingTest.ts <copy-of-overwatch.db> [--crops <dir>]
// Give it a COPY of the database. It opens the file read-only and refuses the default live path.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';

type Img = { w: number; h: number; d: Uint8Array }; // RGB

function readPng(file: string): Img {
  const b = fs.readFileSync(file);
  let o = 8, w = 0, h = 0, colour = 0;
  const idat: Buffer[] = [];
  while (o < b.length) {
    const n = b.readUInt32BE(o), type = b.toString('ascii', o + 4, o + 8), c = b.subarray(o + 8, o + 8 + n);
    if (type === 'IHDR') {
      w = c.readUInt32BE(0); h = c.readUInt32BE(4); colour = c[9];
      if (c[8] !== 8 || (colour !== 2 && colour !== 6) || c[12] !== 0) throw new Error('unsupported PNG');
    }
    if (type === 'IDAT') idat.push(c);
    o += 12 + n;
  }
  const bpp = colour === 6 ? 4 : 3, s = w * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const px = new Uint8Array(s * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (s + 1)];
    for (let x = 0; x < s; x++) {
      const i = y * s + x;
      const a = x >= bpp ? px[i - bpp] : 0, u = y ? px[i - s] : 0, c = y && x >= bpp ? px[i - s - bpp] : 0;
      let r = 0;
      if (f === 1) r = a;
      else if (f === 2) r = u;
      else if (f === 3) r = (a + u) >> 1;
      else if (f === 4) {
        const q = a + u - c, pa = Math.abs(q - a), pu = Math.abs(q - u), pc = Math.abs(q - c);
        r = pa <= pu && pa <= pc ? a : pu <= pc ? u : c;
      }
      px[i] = (raw[y * (s + 1) + 1 + x] + r) & 255;
    }
  }
  const d = new Uint8Array(w * h * 3);
  for (let i = 0; i < w * h; i++) for (let k = 0; k < 3; k++) d[i * 3 + k] = px[i * bpp + k];
  return { w, h, d };
}

// The role strip at the left of the top team block is the anchor. It is bright yellow or lime.
function isUsStrip(im: Img, x: number, y: number): boolean {
  const i = (y * im.w + x) * 3;
  return im.d[i] > 150 && im.d[i + 1] > 220 && im.d[i + 2] < 90;
}

type Strip = { right: number; top: number; bottom: number };

/** Longest vertical run of strip colour in column x, allowing short gaps (icons, row dividers). */
function longestRun(im: Img, x: number, maxGap: number): { top: number; bottom: number } {
  let best = { top: 0, bottom: 0 }, top = -1, last = -1;
  for (let y = 0; y < im.h; y++) {
    if (!isUsStrip(im, x, y)) continue;
    if (top < 0 || y - last > maxGap) top = y;
    last = y;
    if (last + 1 - top > best.bottom - best.top) best = { top, bottom: last + 1 };
  }
  return best;
}

/** Finds the yellow strip. The game screen is the 2560x1440 monitor at the left of the capture. */
function findUsStrip(im: Img): Strip | null {
  const maxX = Math.min(im.w, 1600);
  let first: { x: number; top: number; bottom: number } | null = null;
  for (let x = 100; x < maxX; x++) {
    const run = longestRun(im, x, 60);
    const tall = run.bottom - run.top >= 250;
    if (tall && !first) first = { x, ...run };
    if (first && !tall) return x - first.x >= 15 ? { right: x, top: first.top, bottom: first.bottom } : null;
  }
  return null;
}

const SIZE = 32;
/** A read under this score is not trusted. It sits between the best wrong and the worst right score. */
const ACCEPT = 0.65;
const SHIFTS = [-0.06, -0.03, 0, 0.03, 0.06];

/** Zero-mean, unit-length vector of the inner part of a portrait, so a row tint does not decide the match. */
function portrait(im: Img, x: number, y: number, cell: number, dx: number, dy: number): Float64Array {
  const x0 = x + cell * (0.12 + dx), y0 = y + cell * (0.12 + dy), span = cell * 0.76;
  const v = new Float64Array(SIZE * SIZE * 3);
  for (let j = 0; j < SIZE; j++) {
    for (let i = 0; i < SIZE; i++) {
      const ax = Math.floor(x0 + (i * span) / SIZE), bx = Math.max(ax + 1, Math.floor(x0 + ((i + 1) * span) / SIZE));
      const ay = Math.floor(y0 + (j * span) / SIZE), by = Math.max(ay + 1, Math.floor(y0 + ((j + 1) * span) / SIZE));
      for (let k = 0; k < 3; k++) {
        let sum = 0;
        for (let yy = ay; yy < by; yy++) for (let xx = ax; xx < bx; xx++) sum += im.d[(yy * im.w + xx) * 3 + k];
        v[(j * SIZE + i) * 3 + k] = sum / ((bx - ax) * (by - ay));
      }
    }
  }
  const mean = v.reduce((s, n) => s + n, 0) / v.length;
  let len = 0;
  for (let i = 0; i < v.length; i++) { v[i] -= mean; len += v[i] * v[i]; }
  len = Math.sqrt(len) || 1;
  for (let i = 0; i < v.length; i++) v[i] /= len;
  return v;
}

function dot(a: Float64Array, b: Float64Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

type Board = { matchId: number; file: string; hero: string; role: string };
type Sample = Board & { base: Float64Array; shifted: Float64Array[]; ms: number };

function main(): void {
  const args = process.argv.slice(2);
  const dbPath = args[0];
  const cropsAt = args.indexOf('--crops');
  const cropsDir = cropsAt >= 0 ? args[cropsAt + 1] : null;
  if (!dbPath || path.resolve(dbPath).endsWith(path.join('data', 'overwatch.db'))) {
    console.error('usage: heroReadingTest.ts <copy-of-overwatch.db> [--crops <dir>]  (never the live file)');
    process.exit(2);
  }
  const db = new DatabaseSync(dbPath, { readOnly: true });

  // Ground truth: matches where Sean played one hero only, so the final portrait is not ambiguous.
  const boards = db.prepare(`
    SELECT s.id AS sbId, s.match_id AS matchId, s.file_path AS file, m.hero AS hero, m.role AS role
    FROM match_scoreboards s JOIN matches m ON m.id = s.match_id
    WHERE s.status = 'matched' AND s.page_type = 'teams'
      AND s.id = (SELECT MAX(t.id) FROM match_scoreboards t
                  WHERE t.match_id = s.match_id AND t.status = 'matched' AND t.page_type = 'teams')
      AND (SELECT COUNT(*) FROM match_heroes h WHERE h.match_id = m.id) = 1
      AND NOT EXISTS (SELECT 1 FROM match_scoreboards p
                      WHERE p.match_id = m.id AND p.status = 'matched' AND p.page_hero IS NOT NULL AND p.page_hero <> m.hero)
    ORDER BY s.id`).all() as unknown as (Board & { sbId: number })[];
  // is_self in scoreboard_rows comes from the player name. Slot order is the screen order.
  const teamRows = db.prepare(`SELECT is_self FROM scoreboard_rows WHERE scoreboard_id = ? AND team = 'us' ORDER BY slot`);

  const skipped: string[] = [];
  /** Cuts the own-row portrait of one board, with small shifts. Throws when it cannot. */
  const cut = (b: Board & { sbId: number }): Sample => {
    // A cloud-drive read can hang without an error, so those boards are skipped by path.
    if (b.file.includes('/Library/CloudStorage/')) throw new Error('image is on a cloud drive');
    const started = process.hrtime.bigint();
    const rows = teamRows.all(b.sbId) as { is_self: number }[];
    const self = rows.findIndex((r) => r.is_self === 1);
    if (self < 0) throw new Error('no self row in the stored reading');
    const im = readPng(b.file);
    const strip = findUsStrip(im);
    if (!strip) throw new Error('team strip not found');
    const cell = (strip.bottom - strip.top) / rows.length;
    if (cell < 55 || cell > 110) throw new Error(`row height ${cell.toFixed(1)} px is out of range`);
    const y = strip.top + self * cell;
    const shifted: Float64Array[] = [];
    for (const dx of SHIFTS) for (const dy of SHIFTS) shifted.push(portrait(im, strip.right, y, cell, dx, dy));
    const base = portrait(im, strip.right, y, cell, 0, 0);
    const sample = { ...b, base, shifted, ms: Number(process.hrtime.bigint() - started) / 1e6 };
    if (cropsDir) writeCrop(path.join(cropsDir, `${b.hero.replace(/\W+/g, '')}-${b.matchId}.png`), im, strip.right, Math.round(y), Math.round(cell));
    return sample;
  };
  const samples: Sample[] = [];
  for (const b of boards) {
    try { samples.push(cut(b)); } catch (e) { skipped.push(`match ${b.matchId}: ${(e as Error).message}`); }
  }

  const perHero = new Map<string, number>();
  for (const s of samples) perHero.set(s.hero, (perHero.get(s.hero) ?? 0) + 1);
  console.log(`single-hero boards: ${boards.length}, portraits cut: ${samples.length}, skipped: ${skipped.length}`);
  for (const s of skipped) console.log('  skipped', s);
  console.log('boards per hero:', [...perHero].sort((a, b) => b[1] - a[1]).map(([h, n]) => `${h} ${n}`).join(', '));
  const cutMs = samples.reduce((s, x) => s + x.ms, 0) / (samples.length || 1);

  // Leave one out: each board is matched against the portraits of every OTHER board.
  for (const sameRole of [false, true]) {
    const results: { s: Sample; guess: string; score: number; margin: number }[] = [];
    const started = process.hrtime.bigint();
    for (const s of samples) {
      if ((perHero.get(s.hero) ?? 0) < 2) continue; // no reference exists for this hero
      const best = new Map<string, number>();
      for (const ref of samples) {
        if (ref === s || (sameRole && ref.role !== s.role)) continue;
        let score = -1;
        for (const v of s.shifted) score = Math.max(score, dot(v, ref.base));
        if (score > (best.get(ref.hero) ?? -1)) best.set(ref.hero, score);
      }
      const ranked = [...best].sort((a, b) => b[1] - a[1]);
      results.push({ s, guess: ranked[0][0], score: ranked[0][1], margin: ranked[0][1] - (ranked[1]?.[1] ?? -1) });
    }
    const matchMs = Number(process.hrtime.bigint() - started) / 1e6 / (results.length || 1);
    const right = results.filter((r) => r.guess === r.s.hero);
    console.log(`\n== ${sameRole ? 'candidates limited to the row role' : 'all heroes are candidates'} ==`);
    console.log(`boards tested: ${results.length}, no reference: ${samples.length - results.length}`);
    console.log(`own-row accuracy: ${right.length}/${results.length} = ${((100 * right.length) / (results.length || 1)).toFixed(1)}%`);
    console.log(`seconds per board: ${((cutMs + matchMs) / 1000).toFixed(3)}`);
    for (const r of results.filter((x) => x.guess !== x.s.hero)) {
      console.log(`  wrong: match ${r.s.matchId} truth ${r.s.hero} read ${r.guess} score ${r.score.toFixed(3)} margin ${r.margin.toFixed(3)}`);
    }
    const scores = right.map((r) => r.score).sort((a, b) => a - b);
    if (scores.length) console.log(`right reads, score: lowest ${scores[0].toFixed(3)}, median ${scores[scores.length >> 1].toFixed(3)}`);
  }

  // A hero with no reference still gets a name. This shows the score such a wrong read can reach.
  const unknown: { s: Sample; guess: string; score: number }[] = [];
  for (const s of samples) {
    let top = { guess: '', score: -1 };
    for (const ref of samples) {
      if (ref.hero === s.hero) continue;
      for (const v of s.shifted) {
        const score = dot(v, ref.base);
        if (score > top.score) top = { guess: ref.hero, score };
      }
    }
    unknown.push({ s, ...top });
  }
  unknown.sort((a, b) => b.score - a.score);
  console.log('\n== the true hero has no reference (every read is wrong) ==');
  console.log(`boards: ${unknown.length}, highest wrong score ${unknown[0]?.score.toFixed(3)}`);
  for (const u of unknown.slice(0, 5)) console.log(`  truth ${u.s.hero} read ${u.guess} score ${u.score.toFixed(3)}`);

  // Weaker second check: matches with two or three heroes. The board shows one of them.
  const multi = db.prepare(`
    SELECT s.id AS sbId, s.match_id AS matchId, s.file_path AS file, m.hero AS hero, m.role AS role
    FROM match_scoreboards s JOIN matches m ON m.id = s.match_id
    WHERE s.status = 'matched' AND s.page_type = 'teams'
      AND s.id = (SELECT MAX(t.id) FROM match_scoreboards t
                  WHERE t.match_id = s.match_id AND t.status = 'matched' AND t.page_type = 'teams')
      AND (SELECT COUNT(*) FROM match_heroes h WHERE h.match_id = m.id) > 1
    ORDER BY s.id`).all() as unknown as (Board & { sbId: number })[];
  const heroesOf = db.prepare('SELECT hero FROM match_heroes WHERE match_id = ?');
  const reads: { matchId: number; played: string[]; guess: string; score: number }[] = [];
  const multiSkipped: string[] = [];
  for (const b of multi) {
    let s: Sample;
    try { s = cut({ ...b, hero: 'multi' }); } catch (e) { multiSkipped.push(`match ${b.matchId}: ${(e as Error).message}`); continue; }
    let top = { guess: '', score: -1 };
    for (const ref of samples) {
      for (const v of s.shifted) {
        const score = dot(v, ref.base);
        if (score > top.score) top = { guess: ref.hero, score };
      }
    }
    reads.push({ matchId: b.matchId, played: (heroesOf.all(b.matchId) as { hero: string }[]).map((r) => r.hero), ...top });
  }
  console.log('\n== matches with two or three heroes (weak check: the read must be one of them) ==');
  console.log(`boards: ${multi.length}, read: ${reads.length}, skipped: ${multiSkipped.length}`);
  for (const m of multiSkipped.filter((x) => !x.includes('cloud drive'))) console.log('  skipped', m);
  const confident = reads.filter((r) => r.score >= ACCEPT);
  const low = reads.filter((r) => r.score < ACCEPT);
  console.log(`score ${ACCEPT} or more: ${confident.length}, read is a played hero: ${confident.filter((r) => r.played.includes(r.guess)).length}`);
  console.log(`score under ${ACCEPT} (no name given): ${low.length}, of these a played hero has no reference: ${low.filter((r) => r.played.some((h) => !perHero.has(h))).length}`);
  for (const r of confident.filter((x) => !x.played.includes(x.guess))) console.log(`  wrong: match ${r.matchId} played ${r.played.join('/')} read ${r.guess} score ${r.score.toFixed(3)}`);
  for (const r of low) console.log(`  no name: match ${r.matchId} played ${r.played.join('/')} best ${r.guess} score ${r.score.toFixed(3)}`);
}

function writeCrop(file: string, im: Img, x: number, y: number, n: number): void {
  const table = Array.from({ length: 256 }, (_, i) => { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const chunk = (type: string, data: Buffer): Buffer => {
    const head = Buffer.alloc(4); head.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    let c = 0xffffffff; for (const v of body) c = table[(c ^ v) & 255] ^ (c >>> 8);
    const tail = Buffer.alloc(4); tail.writeUInt32BE((c ^ 0xffffffff) >>> 0);
    return Buffer.concat([head, body, tail]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(n, 0); ihdr.writeUInt32BE(n, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((n * 3 + 1) * n);
  for (let j = 0; j < n; j++) {
    const from = ((y + j) * im.w + x) * 3;
    Buffer.from(im.d.subarray(from, from + n * 3)).copy(raw, j * (n * 3 + 1) + 1);
  }
  fs.writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}

main();
