// Text helpers shared by the OCR parsers: look-alike folding, edit-distance snapping to known lists.
import { OcrItem } from './engine';

const LOOKALIKE: Record<string, string> = {
  'А': 'A', 'В': 'B', 'С': 'C', 'Е': 'E', 'Н': 'H', 'К': 'K', 'М': 'M', 'О': 'O', 'Р': 'P', 'Т': 'T', 'Х': 'X', 'Ѕ': 'S', 'І': 'I', 'Ј': 'J', 'У': 'Y', 'З': '3', 'Ч': '4', 'з': '3',
  'а': 'a', 'с': 'c', 'е': 'e', 'о': 'o', 'р': 'p', 'х': 'x', 'у': 'y', 'і': 'i', 'ј': 'j', 'ѕ': 's',
};
/** Replace Cyrillic look-alikes with the Latin letter. */
export const unLookalike = (s: string) => s.replace(/[\u0400-\u04FF]/g, c => LOOKALIKE[c] ?? c);
/** Upper case, accents and look-alikes folded, curly quotes straight, spaces collapsed. */
export const foldUp = (s: string) => unLookalike(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[‘’`´]/g, "'").replace(/\s+/g, ' ').trim().toUpperCase();

/**
 * Closest entry of `list` to `text` by edit distance on folded text. Returns null when the best
 * distance is above `maxDist(len)` or another entry is as close (a tie is not a read).
 */
export function snap(text: string, list: readonly string[], maxDist: (len: number) => number = l => Math.floor(l / 3)): string | null {
  const t = foldUp(text);
  if (!t) return null;
  let best: string | null = null, bd = 99, second = 99;
  for (const cand of list) {
    const d = editDistance(t, foldUp(cand));
    if (d < bd) { second = bd; bd = d; best = cand; } else if (d < second) second = d;
  }
  if (best == null || bd > maxDist(foldUp(best).length)) return null;
  if (bd > 0 && second === bd) return null;
  return best;
}

/** Items whose box centre lies inside the rectangle. */
export function inBox(items: OcrItem[], x0: number, y0: number, x1: number, y1: number): OcrItem[] {
  return items.filter(i => { const cx = i.x + i.w / 2, cy = i.y + i.h / 2; return cx >= x0 && cx < x1 && cy >= y0 && cy < y1; });
}
export const cy = (i: OcrItem) => i.y + i.h / 2;
export const cx = (i: OcrItem) => i.x + i.w / 2;
/** Digits that Vision confuses, folded to digits. Only call this where a number is expected. */
export function toDigits(s: string): string {
  return s.replace(/[Oo°]/g, '0').replace(/[Il|!ł]/g, '1').replace(/[Ss]/g, '5').replace(/[Bb]/g, '8').replace(/[Zz]/g, '2').replace(/[^0-9]/g, '');
}

/** Levenshtein distance (short strings). */
export function editDistance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  }
  return d[a.length][b.length];
}
