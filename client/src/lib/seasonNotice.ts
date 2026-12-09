// Pure rules for the new-season dialog (header chip). The server applies the
// same checks again in POST /api/roster/apply; these only explain a disabled
// Confirm before the request goes out.
import type { Season } from './roster';

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Numbering restarts each year, so the year comes from the start date. */
export const seasonLabelFor = (start: string, number: number) => `${DATE_RE.test(start) ? start.slice(0, 4) : '----'} S${number}`;

/** Why Confirm is disabled, or null when the label and start are acceptable. */
export function seasonProblem(label: string, start: string, seasons: Season[]): string | null {
  if (!label.trim()) return 'Enter a label.';
  if (!DATE_RE.test(start)) return 'Enter a start date.';
  if (!/^\d{4} S\d+$/.test(label.trim())) return 'Label must look like 2026 S6.';
  if (seasons.some(s => s.label === label.trim())) return `${label.trim()} already exists.`;
  const last = seasons[seasons.length - 1];
  if (last && start <= last.start) return `Start must be after ${last.label} starts (${last.start}).`;
  return null;
}

/** "2026-12-09 14:30" from an ISO instant, in the viewer's time zone. */
export function shortStamp(iso: string): string {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export interface PendingSeason {
  number: number; name: string; label: string; suggestedStart: string;
  lastSeenPrevious: string | null; checkedAt: string; dismissed: boolean; previousLabel: string | null;
}
export interface SeasonWatch { pending: PendingSeason | null; lastCheck: { at: string; ok: boolean; error: string | null } | null }
