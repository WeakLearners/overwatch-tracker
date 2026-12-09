// Daily new-season check (added 2026-12-09, Sean: "The app needs a way to
// detect the start of a new season"). Once a day, and once at server start, it
// reads Blizzard's home page and compares the season it names with the open
// season in seasons.json. It only RECORDS what it saw, in its own file
// (season-watch.json). It never writes seasons.json: Sean confirms the start
// date in the header dialog, and that goes through POST /api/roster/apply.
//
// State kept: the first day the new number was seen (the suggested start), the
// last check that still showed the old season (the two dates bracket the real
// start), the last check result or failure, and the dismissal. "Not now" hides
// the chip until the next check that still finds the number.
import fs from 'fs';
import path from 'path';
import { dataDir } from './dataFiles';
import { SEASONS, type Season } from './seasons';
import { BLIZZARD_URLS, LayoutChangedError, defaultFetcher, detectNewSeason, parseSeasons, seasonLabelFor, type Fetcher } from './blizzardUpdates';

export interface PendingSeason { number: number; name: string; firstSeen: string; lastSeenPrevious: string | null; checkedAt: string; dismissed: boolean }
export interface WatchState {
  lastCheck: { at: string; ok: boolean; error: string | null } | null;
  pending: PendingSeason | null;
  /** Last ok check that showed no new season, tied to the open season it saw. */
  lastOld: { label: string; date: string } | null;
}

const FILE = 'season-watch.json';
const EMPTY: WatchState = { lastCheck: null, pending: null, lastOld: null };

export function readWatch(): WatchState {
  try { return { ...EMPTY, ...JSON.parse(fs.readFileSync(path.join(dataDir(), FILE), 'utf8')) }; } catch { return { ...EMPTY }; }
}
function writeWatch(s: WatchState): void {
  const file = path.join(dataDir(), FILE);
  fs.writeFileSync(file + '.tmp', JSON.stringify(s, null, 2) + '\n');
  fs.renameSync(file + '.tmp', file);
}

const openLabel = (seasons: Season[]) => (seasons.find(s => s.end === null) ?? seasons[seasons.length - 1])?.label ?? null;

/** One check. Never throws: a failure is stored for the Settings line. */
export async function runSeasonCheck(today: string, fetcher: Fetcher = defaultFetcher, seasons: Season[] = SEASONS, now = new Date()): Promise<WatchState> {
  const state = readWatch();
  const at = now.toISOString();
  try {
    const onPage = parseSeasons(await fetcher(BLIZZARD_URLS.maps));
    if (!onPage.length) throw new LayoutChangedError('home', 'no season named');
    const found = detectNewSeason(seasons, onPage, today);
    state.lastCheck = { at, ok: true, error: null };
    if (!found) {
      state.pending = null;
      state.lastOld = { label: openLabel(seasons) ?? '', date: today };
    } else if (state.pending?.number === found.number) {
      state.pending = { ...state.pending, name: found.name, checkedAt: at, dismissed: false };
    } else {
      const prev = state.lastOld && state.lastOld.label === openLabel(seasons) ? state.lastOld.date : null;
      state.pending = { number: found.number, name: found.name, firstSeen: today, lastSeenPrevious: prev, checkedAt: at, dismissed: false };
    }
  } catch (e) {
    state.lastCheck = { at, ok: false, error: e instanceof LayoutChangedError ? e.message : `Could not reach Blizzard: ${(e as Error).message}` };
  }
  writeWatch(state);
  return state;
}

export function dismissPending(number: number): boolean {
  const s = readWatch();
  if (!s.pending || s.pending.number !== number) return false;
  s.pending.dismissed = true;
  writeWatch(s);
  return true;
}

/** Called after a season is applied by any path: the notice is answered. */
export function clearPending(): void {
  const s = readWatch();
  if (s.pending) { s.pending = null; writeWatch(s); }
}

/** What the client reads. A pending season already in the table is hidden. */
export function watchView(seasons: Season[] = SEASONS) {
  const s = readWatch();
  const p = s.pending;
  const stale = !p || seasons.some(x => x.label === seasonLabelFor(p.firstSeen, p.number));
  const open = openLabel(seasons);
  return {
    pending: stale || !p ? null : {
      number: p.number, name: p.name, label: seasonLabelFor(p.firstSeen, p.number), suggestedStart: p.firstSeen,
      lastSeenPrevious: p.lastSeenPrevious, checkedAt: p.checkedAt, dismissed: p.dismissed, previousLabel: open,
    },
    lastCheck: s.lastCheck,
  };
}

const DAY = 24 * 3600 * 1000;
/** The server's local calendar date: the same rule as a logged match's date (not UTC). */
export const localDate = (now = new Date()) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
export function startSeasonWatch(): NodeJS.Timeout {
  runSeasonCheck(localDate()).catch(() => { /* runSeasonCheck stores its own failure */ });
  const t = setInterval(() => { runSeasonCheck(localDate()).catch(() => {}); }, DAY);
  t.unref();
  return t;
}
