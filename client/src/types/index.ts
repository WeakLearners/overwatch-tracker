import type { CSSProperties } from 'react';

// OW-0019: five modes (comp_role_6v6 added 2026-12-09). Mirrors server/src/lib/queueMode.ts. Every "is this Quickplay?" test goes
// through isQP/isComp: a bare `!== 'qp_role'` counts a Quickplay Open match as competitive.
export type QueueMode = 'qp_role' | 'qp_open' | 'comp_role' | 'comp_role_6v6' | 'comp_open';
export type PlayRole = 'Tank' | 'DPS' | 'Support';
/** Player roles in the fixed display order. */
export const ALL_ROLES: readonly PlayRole[] = ['Tank', 'DPS', 'Support'];
export const isQP = (m: string | null | undefined): boolean => m === 'qp_role' || m === 'qp_open';
export const isComp = (m: string | null | undefined): boolean => m === 'comp_role' || m === 'comp_role_6v6' || m === 'comp_open';
/** Open queue: no role lock, so no role pick. */
export const isOpenQueue = (m: string | null | undefined): boolean => m === 'qp_open' || m === 'comp_open';

export const QUEUE_MODES: { value: QueueMode; label: string; short: string }[] = [
  { value: 'qp_role',   label: 'Quickplay Role',    short: 'Quickplay Role'    },
  { value: 'qp_open',   label: 'Quickplay Open 6v6',    short: 'Quickplay Open 6v6'    },
  { value: 'comp_role', label: 'Competitive Role',      short: 'Competitive Role'      },
  { value: 'comp_role_6v6', label: 'Competitive Role 6v6', short: 'Competitive Role 6v6' },
  { value: 'comp_open', label: 'Competitive Open 6v6',  short: 'Competitive Open 6v6'  },
];

// Full Tailwind class strings (JIT requires static class names — don't interpolate).
// qp = blue, comp_role = red — the game's own queue-select convention (blue
// Quick Play tile, red Competitive tile), kept recognizable rather than
// reinvented. comp_role_6v6 and comp_open are Competitive too, so they share comp_role's red
// (Sean, 2026-09-29: all competitive modes are one colour, as in the game).
// The rule: a 6v6 mode takes the accent one shade deeper, and its " 6v6" label suffix says why.
//   selected: pill style · card: selected-card border+bg · accent: label text color
const COMP_COLORS = { selected: 'border-red-400 bg-red-50 text-red-700 dark:border-red-400 dark:bg-red-500/15 dark:text-red-300', card: 'bg-red-50 dark:bg-red-500/25', tileDim: 'bg-red-500/5 dark:bg-red-500/10', accent: 'text-red-700 dark:text-red-300', glow: 'shadow-[0_10px_30px_-12px_rgba(239,68,68,0.45)]', bright: 'rgba(252,165,165,0.9)' };

const QP_COLORS = { selected: 'border-sky-400 bg-sky-50 text-sky-700 dark:border-sky-400 dark:bg-sky-500/15 dark:text-sky-300', card: 'bg-sky-50 dark:bg-sky-500/25', tileDim: 'bg-sky-500/5 dark:bg-sky-500/10', accent: 'text-sky-700 dark:text-sky-300', glow: 'shadow-[0_10px_30px_-12px_rgba(56,189,248,0.45)]', bright: 'rgba(125,211,252,0.9)' };

export const QUEUE_MODE_COLORS: Record<QueueMode, { selected: string; card: string; tileDim: string; accent: string; glow: string; bright: string }> = {
  qp_role:   QP_COLORS,
  // Same sky as qp_role, accent one shade deeper: the 6v6 rule (all Quickplay is blue).
  qp_open:   { ...QP_COLORS, accent: 'text-sky-800 dark:text-sky-400' },
  comp_role: COMP_COLORS,
  // Same red as comp_role, one shade deeper on the text/watermark: the 6v6 rule.
  comp_role_6v6: { ...COMP_COLORS, accent: 'text-red-800 dark:text-red-400' },
  comp_open: { ...COMP_COLORS, accent: 'text-red-800 dark:text-red-400' },
};

// Each mode's selected-state hue, as bare RGB channels for the --sel custom
// property that .is-selected reads (see index.css). Matches the border-*-400
// each tile already used: sky, red (both Competitive modes). A mode's identity is its colour, so
// these override the shared class's accent default rather than replacing the
// class — the bottom-lit treatment is the same everywhere, only the hue moves.
export const QUEUE_MODE_SEL_RGB: Record<QueueMode, string> = {
  qp_role:   '56 189 248',  // sky-400
  qp_open:   '56 189 248',  // sky-400, same as qp_role
  comp_role: '248 113 113', // red-400
  comp_role_6v6: '248 113 113', // red-400, same as comp_role
  comp_open: '248 113 113', // red-400, same as comp_role
};

// Short tag shown as the big italic mode watermark (the "background lettering").
export const MODE_TAG: Record<QueueMode, string> = { qp_role: 'QP', qp_open: 'QO', comp_role: 'R5', comp_role_6v6: 'R6', comp_open: 'O6' };

// Subtle per-mode background wash for match-card rows (Today's Matches,
// Awaiting Stats, Logged Today) — see .mode-wash-* in index.css. Distinct
// from QUEUE_MODE_COLORS.card, which is a flatter fill used for mode-selector
// buttons/tiles where a stronger, non-gradient fill reads better.
export const MODE_WASH_CLASS: Record<QueueMode, string> = {
  qp_role: 'mode-wash-qp_role',
  qp_open: 'mode-wash-qp_open',
  comp_role: 'mode-wash-comp_role',
  comp_role_6v6: 'mode-wash-comp_role_6v6',
  comp_open: 'mode-wash-comp_open',
};

// Two-line mode labels — shared by LogMatch's in-form mode toggle and every
// hero/map history strip's win/loss-dash tooltip (Today's Matches, Logged
// Today), so a queue mode reads the same way wherever it's spelled out.
export const MODE_COMPACT: Record<string, { top: string; bot: string }> = {
  qp_role:   { top: 'Quickplay',   bot: 'Role' },
  qp_open:   { top: 'Quickplay',   bot: 'Open 6v6' },
  comp_role: { top: 'Competitive', bot: 'Role' },
  comp_role_6v6: { top: 'Competitive', bot: 'Role 6v6' },
  comp_open: { top: 'Competitive', bot: 'Open 6v6' },
};

// Hero/map history strips draw newest-first (leftmost); only the last dash —
// whichever one lands oldest, however many are actually present — fades out
// left-to-right within itself (opaque at its own left edge, transparent at
// its right) to mark the tail end of the group, via a mask instead of a flat
// opacity so its fill color still shows through where it's visible. Shared by
// every history strip (Today's Matches, Logged Today).
export const OLDEST_DASH_FADE_STYLE: CSSProperties = {
  WebkitMaskImage: 'linear-gradient(to right, black, transparent)',
  maskImage: 'linear-gradient(to right, black, transparent)',
};

// The three contexts the watermark appears in. Each gets its own size/position
// config below so tuning one never affects the others.
//   strip    — Recently Logged rows (Log Match page)
//   selector — Mode buttons in the Match Details card
//   tile     — Mode tiles at the top of the Dashboard
export type ModeWatermarkVariant = 'strip' | 'selector' | 'tile';

// Per-variant, per-mode sizing/position for the watermark. JIT requires static
// class names — don't interpolate. Edit a single variant's row to nudge just that
// context; the dashboard tile also gets a `className` scale at its call site.
export const MODE_TAG_CLS: Record<ModeWatermarkVariant, Record<QueueMode, string>> = {
  // No weight override here — falls back to num-display's own base 200, the
  // original light readout weight (pre font-black bump).
  strip: {
    qp_role:   'text-[4.9368rem] translate-x-[-0.06em] translate-y-[0em]',
    qp_open:   'text-[4.9368rem] translate-x-[-0.06em] translate-y-[0em]',
    comp_role: 'text-[4.9368rem] translate-x-[-0.06em] translate-y-[0.057em]',
    comp_role_6v6: 'text-[4.9368rem] translate-x-[-0.06em] translate-y-[0.057em]',
    comp_open: 'text-[4.9368rem] translate-x-[-0.06em] translate-y-[0.057em]',
  },
  selector: {
    qp_role:   'text-[5rem] translate-x-[-0.125em] translate-y-[0.057em] font-black',
    qp_open:   'text-[5rem] translate-x-[-0.125em] translate-y-[0.057em] font-black',
    comp_role: 'text-[5rem] translate-x-[-0.125em] translate-y-[0.057em] font-black',
    comp_role_6v6: 'text-[5rem] translate-x-[-0.125em] translate-y-[0.057em] font-black',
    comp_open: 'text-[5rem] translate-x-[-0.125em] translate-y-[0.057em] font-black',
  },
  tile: {
    qp_role:   'text-[4.5rem] translate-x-[-0.075em] translate-y-[-0.35em] font-black',
    qp_open:   'text-[4.5rem] translate-x-[-0.075em] translate-y-[-0.35em] font-black',
    comp_role: 'text-[4.5rem] translate-x-[-0.075em] translate-y-[-0.35em] font-black',
    comp_role_6v6: 'text-[4.5rem] translate-x-[-0.075em] translate-y-[-0.35em] font-black',
    comp_open: 'text-[4.5rem] translate-x-[-0.075em] translate-y-[-0.35em] font-black',
  },
};

export interface Match {
  id: number;
  date: string;
  time: string | null;
  day_of_week: string | null;
  hour: number | null;
  hero: string;
  role: string;
  map: string;
  game_type: string;
  win: 0 | 1;
  queue_mode: QueueMode | null;
  created_at: string;
}

export interface DeathSlice {
  reason: string;
  count: number;
  pct: number;
}

export interface DeathReasonCorrelation {
  reason: string;
  in_wins: number;
  in_losses: number;
  win_per_match: number;
  loss_per_match: number;
  loss_multiplier: number | null;
}

// Per-death FACTS (2026-09-09 on) — who killed Sean, and whether it was an
// ult. Replaced the old per-death axis judgments (matches.deaths, frozen). Buffered client-side during
// a match (MatchContext.deathBuffer) and sent as match_deaths on match
// create; the server writes one match_deaths row per entry, in array order.
export interface MatchDeathEntry {
  killer: string;      // hero name, a key of HEROES
  killer_role: string; // 'Tank' | 'DPS' | 'Support'
  ult: boolean;
}

export interface Recommendation {
  primary: string;
  stretch: string | null;
  stretch_untested: boolean;
  primary_stats: { games: number; win_rate: number } | null;
  user_map_stats: { games: number; win_rate: number | null };
  cached: boolean;
  /** true while a hero focus trial runs in comp: `primary` is the block's roster pick. */
  focus?: boolean;
}

export interface MapVotingRow {
  map: string;
  total_games: number;
  historical_rate: number;
  recent_games: number;
  recent_rate: number | null;
  blended_score: number;
  finding?: import('../components/FindingChip').Finding;
}

export interface HeroStat {
  hero: string;
  role: string;
  games: number;
  wins: number;
  win_rate: number;
}

export interface MapStat {
  map: string;
  game_type: string;
  games: number;
  wins: number;
  win_rate: number;
}

export interface TimeStat {
  hour?: number;
  day_of_week?: string;
  games: number;
  wins: number;
  win_rate: number;
}

export interface ModeComparison {
  queue_mode: QueueMode;
  games: number;
  wins: number;
  losses: number;
  win_rate: number;
  recent_win_rate: number | null;
  recent_games: number;
  recent_wins: number;
  recent_window: number;
  heroes_played: number;
  maps_played: number;
  top_hero: { hero: string; role: string; games: number; win_rate: number } | null;
}

export interface Overview {
  total: number;
  wins: number;
  win_rate: number;
  heroes_played: number;
  maps_played: number;
  /** Matches where the leaver question was actually asked. Rows logged before
   *  2026-09-23 are not counted here — see schema.ts's `leaver` comment. */
  leaver_logged: number;
  leaver_games: number;
  /** Win rate with leaver matches dropped. Null until any match is logged. */
  win_rate_no_leaver: number | null;
  /** Of leaver_games, how many are known to be on Sean's team vs. the enemy's.
   *  Rows logged before 2026-09-24 (leaver_side didn't exist yet) count in
   *  neither — leaver_mine + leaver_theirs can be less than leaver_games. */
  leaver_mine: number;
  leaver_theirs: number;
}

export interface TrendPoint {
  id: number;
  date: string;
  hero: string;
  map: string;
  game_type: string;
  win: 0 | 1;
  queue_mode: QueueMode;
  rolling_win_rate: number;
  /**
   * The rank this match ENDED at, 1-45, or null for quickplay and for every
   * match logged before the rank drum existed.
   */
  player_rank: number | null;
  /**
   * The rank this match STARTED at. Together with player_rank it makes the
   * move a property of the match that caused it, so the chart reads one row
   * instead of comparing two. Null on quickplay and on every row logged
   * before this column existed (2026-09-20), and never backfilled — the rank
   * those matches began at is not recorded anywhere.
   */
  player_rank_start: number | null;
  /** 1 for a placement game (no rank or lobby range was visible), else null. */
  placement: number | null;
  /** Role played, e.g. 'Support' | 'DPS' | 'Tank' — Overwatch ranks each role separately. */
  role: string;
  /**
   * Which of Sean's four accounts played the match, or null for matches
   * logged before this column existed. Same ladder-identity role as `role`
   * above: a rank means nothing without knowing which account/role climbed it.
   */
  account: Account | null;
}

export interface WeeklyTrend {
  week: string;
  week_start: string;
  games: number;
  wins: number;
  win_rate: number;
}

export interface Streaks {
  currentStreak: number;
  currentStreakType: 0 | 1;
  longestWin: number;
  longestLoss: number;
}

// Hero and map rosters come from server/data/roster.json (the one roster file;
// the server derives its own lists from it). The bundled copy is the starting
// value; main.tsx refreshes it from GET /api/roster before the app renders, so
// a roster update from "Check for game updates" shows without a rebuild. The
// objects are filled in place, so every importer sees the refreshed data.
import rosterData from '../../../server/data/roster.json';

export const HEROES: Record<string, string> = {};
export const MAPS: Record<string, string> = {};
// Short map names for tight spaces (the best/worst tiles on Pre-Match), where
// a cut-off "Numb…" reads worse than a real abbreviation. Every entry is
// tested to fit a tile at 1024px. The rules, in order: the name players
// actually say (Circuit, Eichen, Lijiang, Shambali, Anubis, Gib); standard
// abbreviations of the words (Ant. Pen., Jct, St., Rt., Wld); contractions
// in the H'wood style; initials only where the community uses them (NJC).
// Maps whose short name equals the full name are not listed.
export const MAP_SHORT: Record<string, string> = {};
// Maps out of the competitive rotation (Hanaoka and Anubis, removed
// indefinitely). They stay in MAPS so old matches resolve, but leave pickers.
export const RETIRED_MAPS = new Set<string>();

export interface RosterData {
  heroes: { name: string; role: string; addedSeason: string | null }[];
  maps: { name: string; short: string; mode: string; retired: boolean }[];
}
export function fillRoster(r: RosterData): void {
  for (const o of [HEROES, MAPS, MAP_SHORT]) for (const k of Object.keys(o)) delete o[k];
  RETIRED_MAPS.clear();
  for (const h of r.heroes) HEROES[h.name] = h.role;
  for (const m of r.maps) {
    MAPS[m.name] = m.mode;
    if (m.short && m.short !== m.name) MAP_SHORT[m.name] = m.short;
    if (m.retired) RETIRED_MAPS.add(m.name);
  }
}
fillRoster(rosterData as RosterData);
/** Maps a new match can be logged on: every map except the retired ones. */
export const activeMapNames = () => Object.keys(MAPS).filter(m => !RETIRED_MAPS.has(m)).sort();
export const mapShort = (m: string) => MAP_SHORT[m] ?? m;

/** Short hero names for tight tiles. Only names too long for one are listed. */
const HERO_SHORT: Record<string, string> = { 'Soldier: 76': 'S76', 'Junker Queen': 'JQ', 'Wrecking Ball': 'Ball', Lifeweaver: 'LW' };
export const heroShort = (h: string) => HERO_SHORT[h] ?? h;

// DPS teal / Support pink (not red/green) — this app already uses red for
// Loss and Comp-Role mode, and emerald for Win, so a red DPS badge or green
// Support badge read as an outcome/mode signal instead of a role one. Tank
// keeps blue since nothing else in the app claims that hue.
export const ROLE_COLORS: Record<string, string> = {
  DPS: 'bg-teal-600/15 text-teal-800 dark:text-teal-400',
  Tank: 'bg-blue-500/15 text-blue-700 dark:text-blue-400',
  Support: 'bg-pink-500/15 text-pink-800 dark:text-pink-400',
};

// Each role's selected-state hue, as bare RGB channels for the --sel custom
// property .is-selected reads. Matches the border-*-400 the role toggle used to
// hand-write next to this table.
export const ROLE_SEL_RGB: Record<string, string> = {
  DPS:     '45 212 191',  // teal-400
  Tank:    '96 165 250',  // blue-400
  Support: '244 114 182', // pink-400
};

// Role text colour on its own. ROLE_COLORS bundles a flat background with the
// text colour, and .is-selected now supplies the background — layering the two
// muddies the hue, since a background-image sits over a background-color rather
// than replacing it. This exists so a caller can take the text without the fill
// instead of string-indexing ROLE_COLORS apart.
export const ROLE_TEXT: Record<string, string> = {
  DPS:     'text-teal-700 dark:text-teal-400',
  Tank:    'text-blue-700 dark:text-blue-400',
  Support: 'text-pink-700 dark:text-pink-400',
};

// Same reasoning as ROLE_COLORS above, for the solid role-pill treatment used
// on match-card hero tags (Today's Matches, Awaiting Stats, Logged Today).
export const ROLE_PILL_CLASS: Record<string, string> = {
  DPS: 'bg-teal-600 border-teal-600',
  Tank: 'bg-blue-600 border-blue-600',
  Support: 'bg-pink-600 border-pink-600',
};

// Mid-match switch heroes (slots 2/3) peek out from behind the primary pill —
// indexed one shade darker per slot (index 0 = 2nd hero, index 1 = 3rd hero)
// so they read as further back in the stack instead of just a repeat of the
// primary pill's color.
export const ROLE_PILL_CLASS_DARK: Record<string, [string, string]> = {
  DPS: ['bg-teal-700 border-teal-700', 'bg-teal-900 border-teal-900'],
  Tank: ['bg-blue-700 border-blue-700', 'bg-blue-900 border-blue-900'],
  Support: ['bg-pink-700 border-pink-700', 'bg-pink-900 border-pink-900'],
};

export const TYPE_COLORS: Record<string, string> = {
  Control: 'bg-purple-500/15 text-purple-700 dark:text-purple-400',
  Hybrid: 'bg-yellow-600/15 text-yellow-800 dark:text-yellow-400',
  Escort: 'bg-orange-500/15 text-orange-800 dark:text-orange-400',
  Push: 'bg-cyan-600/15 text-cyan-800 dark:text-cyan-400',
  Flashpoint: 'bg-pink-500/15 text-pink-800 dark:text-pink-400',
  Clash: 'bg-rose-500/15 text-rose-800 dark:text-rose-400',
};

// ---------------------------------------------------------------------------
// Competitive rank ladder
// ---------------------------------------------------------------------------
// Overwatch ranks are a strict ladder, so we store them as one integer: 1-40.
// Bronze 5 = 1 (bottom), Gold 5 = 11, Champion 1 = 45 (top). Within a tier the
// divisions count DOWN as you climb — Gold 5 is worse than Gold 1 — so the
// arithmetic below inverts the division number on purpose.
//
// The reason for an integer rather than the text 'Gold 5': every question this
// data exists to answer is a distance. How wide was the lobby? Where did Sean
// sit inside it? Both are subtraction here. Neither is possible on a string.
//
// This must stay in step with the player_rank/lobby_low/lobby_high migration in
// server/src/db/schema.ts.

export const RANK_TIERS = ['Bronze', 'Silver', 'Gold', 'Platinum', 'Emerald', 'Diamond', 'Master', 'Grandmaster', 'Champion'] as const;
export type RankTier = typeof RANK_TIERS[number];

export const RANK_MIN = 1;
export const RANK_MAX = RANK_TIERS.length * 5; // 45

/** The standard lobby spread: Sean sees nobody more than 5 divisions away, ~99% of the time. */
export const DEFAULT_LOBBY_SPREAD = 5;

export const RANK_TIER_COLOR: Record<RankTier, string> = {
  Bronze:       '#a1663a',
  Silver:       '#9aa4ad',
  Gold:         '#e0a63c',
  Platinum:     '#59c3c3',
  Emerald:      '#3fb984',
  Diamond:      '#6f9dfb',
  Master:       '#d8b23a',
  Grandmaster:  '#c05b9c',
  Champion:     '#e05a4a',
};

// The same tier colours as bare RGB channels, for the --tier custom property
// the lobby slider's CSS reads. Kept beside RANK_TIER_COLOR rather than derived
// at runtime: a hex-to-rgb helper called once per pane per render is work for
// values that never change.
/**
 * Sean's four Overwatch accounts. Each one carries its own competitive rank, so
 * the rank drum and the lobby range are stored per account rather than once —
 * a single stored rank would follow him onto an account it does not belong to.
 *
 * The names are also the localStorage key suffix ('ow-player-rank:Pinx'), so
 * renaming one strands whatever that account had stored. Only the default
 * account is protected, by the legacy single-key adoption below it.
 */
export const ACCOUNTS = ['Pinx', 'Jinx', 'Winx', 'Linx'] as const;
export type Account = typeof ACCOUNTS[number];
export const DEFAULT_ACCOUNT: Account = 'Pinx';
export function isAccount(v: unknown): v is Account {
  return typeof v === 'string' && (ACCOUNTS as readonly string[]).includes(v);
}

export const RANK_TIER_RGB: Record<RankTier, string> = {
  Bronze:      '161 102 58',
  Silver:      '154 164 173',
  Gold:        '224 166 60',
  Platinum:    '89 195 195',
  Emerald:     '63 185 132',
  Diamond:     '111 157 251',
  Master:      '216 178 58',
  Grandmaster: '192 91 156',
  Champion:    '224 90 74',
};

export function rankTier(r: number): RankTier {
  return RANK_TIERS[Math.floor((clampRank(r) - 1) / 5)];
}

/** Division within the tier, 5 (lowest) down to 1 (highest). */
export function rankDivision(r: number): number {
  return 5 - ((clampRank(r) - 1) % 5);
}

export function clampRank(r: number): number {
  return Math.max(RANK_MIN, Math.min(RANK_MAX, Math.round(r)));
}

/** "Gold 5" */
export function rankLabel(r: number | null | undefined): string {
  if (r == null) return '—';
  return `${rankTier(r)} ${rankDivision(r)}`;
}

/** "G5" — for tight spaces like a match row. */
export function rankShort(r: number | null | undefined): string {
  if (r == null) return '—';
  const t = rankTier(r);
  const c = t === 'Grandmaster' ? 'GM' : t === 'Champion' ? 'C' : t[0];
  return `${c}${rankDivision(r)}`;
}

/** Turn a tier + division back into the single number. */
export function rankFromParts(tier: RankTier, division: number): number {
  return RANK_TIERS.indexOf(tier) * 5 + (5 - division) + 1;
}
