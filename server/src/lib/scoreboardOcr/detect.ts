// Page type from the screen: the LIT tab (colour), confirmed by words that only that page holds.
// The words SUMMARY, TEAMS and PERSONAL are on every page, so the word alone proves nothing.
import type { OcrRun, OcrResult } from './engine';
import { foldUp } from './text';

export type DetectedPage = 'summary' | 'teams' | 'personal' | 'rank' | 'other';
/** Tab centres in panel pixels (x). The lit tab is bright blue under the text; the others are dark navy. */
const TABS: { page: 'summary' | 'teams' | 'personal'; x: number }[] = [{ page: 'summary', x: 210 }, { page: 'teams', x: 368 }, { page: 'personal', x: 530 }];

export function litTab(colors: number[][]): 'summary' | 'teams' | 'personal' | null {
  // blue minus the larger of red and green: about 100 to 170 for a lit tab (the colour changed between game versions), about 15 for a dark one.
  // A tab under the mouse is a duller blue (b about 130), so a lit tab also needs b >= 160.
  const score = colors.map(([r, g, b]) => (b >= 160 ? b - Math.max(r, g) : 0));
  const order = score.map((s, i) => ({ s, i })).sort((a, b) => b.s - a.s);
  return order[0].s >= 45 && order[0].s - order[1].s >= 30 ? TABS[order[0].i].page : null;
}

export async function detectPage(run: OcrRun, first: OcrResult): Promise<DetectedPage> {
  const words = first.jobs[0].items.map(i => foldUp(i.t)).join(' | ');
  const tabs = litTab((await run([], TABS.map(t => ({ x: t.x - 45, y: 68, w: 90, h: 12 })))).colors);
  if (/RANK PROGRESS|REQUEUE|VIEW SCOREBOARD/.test(words)) return 'rank';
  const summaryWords = /HEROES PLAYED|TOTAL PERFORMANCE/.test(words);
  if (summaryWords) return tabs === 'summary' ? 'summary' : 'other';
  if (tabs === 'teams') return /\bVS\b|\bDMG\b|\bMIT\b/.test(words) ? 'teams' : 'other';
  if (tabs === 'personal') return /AVG|PERCENT PLAYED/.test(words) ? 'personal' : 'other';
  return 'other';
}
