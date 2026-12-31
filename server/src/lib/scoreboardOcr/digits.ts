// Digit reading by shape. Vision drops lone digits and zeros on the coloured Teams rows, but the game's digit font is fixed,
// so each near-white blob (see --glyphs in the helper) is matched against mean templates of the ten digits.
import fs from 'fs';
import path from 'path';
import type { Glyph } from './engine';

export interface DigitTemplates { digits: Record<string, { bits: number[]; aspect: number }>; /** Nearest-sample reading (Teams page): a spread of labelled blobs of every digit. */ samples?: { d: string; bits: number[]; aspect: number }[] }
const templateCache: Record<string, DigitTemplates> = {};
/** The Teams-page digit shapes (default, at the 125 cut-off) or, with 'rankDigitTemplates.json', the smaller green and red digits of the Rank page. */
export function loadTemplates(file = 'digitTemplatesLow.json'): DigitTemplates {
  return (templateCache[file] ??= JSON.parse(fs.readFileSync(path.join(__dirname, file), 'utf8')));
}

export const isDigitBlob = (g: Glyph) => g.h >= 12 && g.w >= 3;
const dist = (a: number[], b: number[]) => { let s = 0; for (let i = 0; i < a.length; i++) { const d = (a[i] - b[i]) / 255; s += d * d; } return Math.sqrt(s / a.length); };

/** The digit a blob looks like, or null when no template is clearly closest. */
export function classifyGlyph(g: Glyph, t: DigitTemplates = loadTemplates()): string | null {
  const aspect = Math.log(g.w / g.h);
  if (t.samples?.length) {
    // 1-nearest-sample: the nearest sample must be close, and the nearest sample of ANY OTHER digit clearly farther
    let best = 9, bd = '', second = 9;
    for (const s of t.samples) { const dd = dist(g.bits, s.bits) + 0.35 * Math.abs(aspect - s.aspect); if (dd < best) { if (s.d !== bd) second = best; best = dd; bd = s.d; } else if (s.d !== bd && dd < second) second = dd; }
    return best > 0.5 || second < best * 1.12 ? null : bd;
  }
  const scored = Object.entries(t.digits).map(([d, tpl]) => ({ d, s: dist(g.bits, tpl.bits) + 0.35 * Math.abs(aspect - tpl.aspect) })).sort((a, b) => a.s - b.s);
  if (scored[0].s > 0.45) return null;
  if (scored[1] && scored[1].s < scored[0].s * 1.25) return null;
  return scored[0].d;
}

/** Group the digit blobs of a row into numbers (blobs closer than `gap` px belong together; the small comma blobs are skipped). */
export function groupNumbers(glyphs: Glyph[], gap = 26): { x0: number; x1: number; glyphs: Glyph[] }[] {
  const ds = glyphs.filter(isDigitBlob).sort((a, b) => a.x - b.x);
  const out: { x0: number; x1: number; glyphs: Glyph[] }[] = [];
  for (const g of ds) {
    const last = out[out.length - 1];
    if (last && g.x - last.x1 < gap) { last.glyphs.push(g); last.x1 = g.x + g.w; } else out.push({ x0: g.x, x1: g.x + g.w, glyphs: [g] });
  }
  return out;
}

/** Number of a group by shape, or null when a blob is not a clear digit. */
export function readGroup(glyphs: Glyph[], t?: DigitTemplates): number | null {
  const s = glyphs.map(g => classifyGlyph(g, t));
  return s.some(d => d == null) ? null : Number(s.join(''));
}
