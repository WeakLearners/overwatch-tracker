import { useState, useEffect, useRef } from 'react';
import { checkSensChange } from '../components/SensChangeModal';
import { ladderFor, ladderSlotOf } from '../lib/ladder';
import { isQP as isQPMode, isOpenQueue, activeMapNames, HEROES, MAPS, ROLE_COLORS, ROLE_PILL_CLASS, ROLE_PILL_CLASS_DARK, TYPE_COLORS, QueueMode, QUEUE_MODES, QUEUE_MODE_COLORS, QUEUE_MODE_SEL_RGB, MODE_WASH_CLASS, MODE_COMPACT, OLDEST_DASH_FADE_STYLE, isAccount, rankLabel, clampRank, type PlayRole } from '../types';
import { useMatch } from '../contexts/MatchContext';
import { useDeathBuffer } from '../contexts/DeathBufferContext';
import { revalidateRec, shownAdvisorPick } from '../contexts/AdvisorContext';
import EmptyState from '../components/EmptyState';
import type { HeroFocusState } from '../components/dashboard/HeroFocusCard';
import { feelBand, FEEL_VALUE } from '../lib/feel';
import RegistryField from '../components/RegistryField';
import LeaverSliver from '../components/LeaverSliver';
import { buildRosterEditPayload } from '../lib/matchEditRoster';
import { useApi, revalidateAll } from '../hooks/useApi';
import { useTodayMapCounts, withMapCount } from '../hooks/useMapCounts';
import { useTodayHeroCounts, withHeroCount } from '../hooks/useHeroCounts';
import { useDfHeroes, dfSensForHeroName, withDfBadge } from '../hooks/useDfHeroes';
import { format } from 'date-fns';
import { useFieldConfig } from '../contexts/FieldConfigContext';
import ScoreboardLight, { ScoreboardRecheck } from '../components/ScoreboardLight';
import { fillPatch, fillSignature, rankPageSupplies, rankPageOutcome, heroMismatch, type FormFill, type LivePayload, type PickSlot } from '../lib/scoreboardFill';
import { StatFields, emptyStats, statsBody, statsTouched, statsValid, type StatFieldsT, type TileMenus } from '../components/AimStatsFields';
import ScoreInputs, { scoreOrNull } from '../components/ScoreInputs';
import type { RankOutcomeValue, RankOutcomeChange } from '../components/RankOutcomeControl';

// Shared by the two rank-outcome buttons so they cannot drift apart.
const btnSmall = 'border border-ow-border rounded-md px-2.5 py-1 text-xs font-semibold text-[var(--ink-2)] transition-colors';

interface FormState {
  date: string;
  time: string;
  hero: string;
  win: '' | '1' | '0';
  notes: string;
}

// Heroes switched to mid-match, 2nd/3rd only — slot 1 is always `form.hero`
// (pre-filled from the Pre-Match picker). Both stay optional; a match with no
// switch just sends slot 1, same as before this feature existed.
type SwitchHeroes = [string, string];

const HERO_LIST = Object.entries(HEROES).sort((a, b) => a[0].localeCompare(b[0]));
const MAP_LIST = activeMapNames();

// Same "blank means unanswered, don't parse it as 0" convention SensLog.tsx's
// backfill form (and MatchEditDrawer.tsx) use for sens fields.
const num = (s: string) => (s.trim() === '' ? null : parseFloat(s));
// Positive-number check only — same bound SensLog/blind.ts use (`> 0`), no
// invented upper cap.
const sensValid = (s: string) => { const n = num(s); return n == null || n > 0; };

interface TodayMatchRow {
  id: number;
  hero: string;
  map: string;
  win: 0 | 1;
  queue_mode: QueueMode;
  time: string | null;
  stage_index: number | null;
  sens: number | null;
  // leaver/leaver_side: /api/matches already SELECT *s these onto every row —
  // just weren't declared here until the edit form needed them 2026-09-24.
  leaver: 0 | 1 | null;
  leaver_side: 'mine' | 'theirs' | null;
  /** 1 when a short Teams board is linked but Sean saved leaver = 0 (list route, shortBoardConflicts). */
  short_board_conflict?: 0 | 1;
  // Also already on every row via SELECT *; declared 2026-09-26 for the
  // card's promotion/demotion fix.
  role: string;
  account: string | null;
  player_rank: number | null;
  player_rank_start: number | null;
  /** 1 = the game crashed: a result-only record with no hero or scoreboard stats (server lib/crashed.ts). */
  crashed?: 0 | 1;
}

type RankFixOutcome = 'promoted' | 'demoted' | 'none';

interface MatchHeroRow {
  hero: string;
  role: string;
  feel: number | null;
  sens: number | null;
  /** True when this exact (match, hero) pair has a blind_credits row — only
   *  ever slot 1 in practice (2026-09-24: only the starting hero can earn
   *  test credit), read off the server's actual join (GET /:id/heroes)
   *  rather than assumed. */
  credited: boolean;
}

// Inline editable-fields panel for a Today's Matches row — expands in place
// below the row's header block instead of opening a side drawer, matching
// the Awaiting Stats card's collapsed-row/inline-form pattern on the Sens page.
function TodayMatchEditForm({ match, heroCounts, mapCounts, onDone }: {
  match: TodayMatchRow;
  heroCounts: ReturnType<typeof useTodayHeroCounts>;
  mapCounts: ReturnType<typeof useTodayMapCounts>;
  onDone: () => void;
}) {
  const [hero, setHero] = useState(match.hero);
  const [map, setMap] = useState(match.map);
  const [win, setWin] = useState<0 | 1>(match.win);
  // Fixed 2nd/3rd hero slots, '' meaning none — same shape as the Log Match
  // form's own switch-hero dropdowns, so a mid-match switch edits the same way
  // it was originally logged.
  const [switchHeroes, setSwitchHeroes] = useState<[string, string]>(['', '']);
  const [status, setStatus] = useState<'idle' | 'saving' | 'error'>('idle');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const dfMap = useDfHeroes();

  // Slot 1 sens — prefilled straight from `match.sens` (the list row already
  // carries it, no separate fetch needed the way MatchEditDrawer needed one
  // for TrendPoint-shaped data). Original value kept alongside for the
  // credited-game diff check below.
  const [slot1Sens, setSlot1Sens] = useState(match.sens != null ? String(match.sens) : '');
  const slot1OriginalSens = match.sens;
  const [slot1Credited, setSlot1Credited] = useState(false);
  // Slots 2/3 sens, parallel to switchHeroes — populated once the heroes
  // fetch below lands.
  const [extraSens, setExtraSens] = useState<[string, string]>(['', '']);
  const [extraOriginalSens, setExtraOriginalSens] = useState<(number | null)[]>([null, null]);
  const [extraCredited, setExtraCredited] = useState<boolean[]>([false, false]);
  // The hero names slots 2/3 were loaded with — save() compares against this
  // to decide whether the roster itself changed. Only a real roster change
  // sends `heroes` (the full-replace endpoint, which can recompute an extra
  // slot's sens off its active stage); a pure sens correction sends
  // `heroSens` instead, which never touches the roster and never re-runs
  // that recompute. Same split as MatchEditDrawer.tsx's save().
  const [originalExtraHeroNames, setOriginalExtraHeroNames] = useState<string[]>([]);
  // Leaver — same sliver control LogMatch's own (top) form uses, prefilled
  // from this row's leaver/leaver_side. `leaverUnknown` covers a historical
  // row logged before leaver_side existed (leaver=1, side never recorded):
  // both slivers render unselected and the label says so, but this must NOT
  // be read as "no leaver was chosen" — Save only clears it if the user
  // actually taps a sliver.
  const [leaverSide, setLeaverSide] = useState<'mine' | 'theirs' | null>(match.leaver_side ?? null);
  const [leaverUnknown, setLeaverUnknown] = useState(!!match.leaver && match.leaver_side == null);
  // Promotion/demotion — for when it was forgotten at log time. Read off the
  // row's own start/end ranks. Saved through its own endpoint, which also
  // shifts every later game on this ladder and the live rank (matches.ts).
  const { applyRankFix } = useMatch();
  const rankStart = match.player_rank_start;
  const origOutcome: RankFixOutcome | null = rankStart == null ? null
    : (match.player_rank ?? rankStart) > rankStart ? 'promoted'
    : (match.player_rank ?? rankStart) < rankStart ? 'demoted' : 'none';
  const [rankOutcome, setRankOutcome] = useState<RankFixOutcome | null>(origOutcome);
  const showRankFix = !isQPMode(match.queue_mode) && (match.role === 'DPS' || match.role === 'Support');

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/matches/${match.id}/heroes`)
      .then(res => res.json())
      .then(data => {
        if (cancelled) return;
        const rows = (data.rows ?? []) as MatchHeroRow[];
        const extraRows = rows.slice(1);
        const extra = extraRows.map(h => h.hero);
        setSwitchHeroes([extra[0] ?? '', extra[1] ?? '']);
        setOriginalExtraHeroNames(extra);
        setExtraSens([
          extraRows[0]?.sens != null ? String(extraRows[0].sens) : '',
          extraRows[1]?.sens != null ? String(extraRows[1].sens) : '',
        ]);
        setExtraOriginalSens([extraRows[0]?.sens ?? null, extraRows[1]?.sens ?? null]);
        setExtraCredited([!!extraRows[0]?.credited, !!extraRows[1]?.credited]);
        if (rows[0]) setSlot1Credited(rows[0].credited);
      })
      .catch(() => { if (!cancelled) setSwitchHeroes(['', '']); });
    return () => { cancelled = true; };
  }, [match.id]);

  // Each switch slot excludes whichever hero the other slots already hold, so
  // picking a hero already used elsewhere in this match can't silently dupe it.
  const switchOptionsFor = (i: 0 | 1) => {
    const otherPicks = new Set([hero, switchHeroes[i === 0 ? 1 : 0]].filter(Boolean));
    return HERO_LIST.filter(([h]) => !otherPicks.has(h));
  };
  function setSwitchHero(i: 0 | 1, h: string) {
    setSwitchHeroes(prev => { const next: [string, string] = [...prev]; next[i] = h; return next; });
  }
  function setExtraSensAt(i: 0 | 1, v: string) {
    setExtraSens(prev => { const next: [string, string] = [...prev]; next[i] = v; return next; });
  }
  function toggleLeaver(side: 'mine' | 'theirs') {
    // Any tap resolves the "unknown historical side" case into a normal
    // mine/theirs pick — see the leaverUnknown state comment above.
    setLeaverUnknown(false);
    setLeaverSide(prev => (prev === side ? null : side));
  }

  const heroRole = hero ? HEROES[hero] : '';
  const mapType = map ? TYPE_COLORS[MAPS[map]] : '';
  // A crashed match is result-only: no hero, no sens, nothing scoreboard-shaped to edit.
  const crashed = !!match.crashed;

  async function save() {
    setStatus('saving');
    try {
      const body: Record<string, unknown> = {
        hero, role: heroRole, map, game_type: MAPS[map], win,
        // Slot 1's sens is always sent, current-value or not — that's what
        // lets the server's existing `sensProvided` check (matches.ts) keep
        // a hand-edited value even when this same save also changes hero/
        // queue_mode and would otherwise re-stamp it from the active stage.
        sens: num(slot1Sens),
        // 0/1, not a boolean — PUT's generic field writer only coerces
        // `win`, so a raw boolean 500s against better-sqlite3 (found while
        // building MatchEditDrawer's identical control).
        leaver: leaverUnknown ? 1 : (leaverSide !== null ? 1 : 0),
        leaver_side: leaverUnknown ? null : leaverSide,
        // heroes vs. heroSens: a real roster change (hero added/removed/
        // swapped in slots 2/3) sends `heroes`, the full-replace field; a
        // pure sens correction on the same roster sends `heroSens` instead,
        // which never touches match_heroes' hero/role and never re-runs
        // syncStageCredits' roster recompute (matches.ts) — that recompute
        // is exactly what would clobber a hand-edited slot-2/3 sens for a
        // hero under an active stage test. See matchEditRoster.ts (and its
        // test) for the decision itself, pulled out pure/framework-free so
        // it has a test that doesn't need to render this form.
        ...buildRosterEditPayload({
          slotHeroes: switchHeroes,
          slotSens: extraSens,
          originalHeroNames: originalExtraHeroNames,
          roleOf: h => HEROES[h],
        }),
      };
      const res = await fetch(`/api/matches/${match.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error('Failed');
      if (rankOutcome && rankOutcome !== origOutcome) {
        const rr = await fetch(`/api/matches/${match.id}/rank-outcome`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ outcome: rankOutcome }),
        });
        if (!rr.ok) throw new Error('Failed');
        const fix = await rr.json();
        if (isAccount(fix.account) && (fix.role === 'DPS' || fix.role === 'Support' || fix.role === 'DPS6' || fix.role === 'Support6')) {
          applyRankFix(fix.account, fix.role, fix.rank, fix.latestEnd);
        }
      }
      revalidateAll();
      void checkSensChange([match.hero, hero, ...originalExtraHeroNames, ...switchHeroes], match.queue_mode);
      onDone();
    } catch {
      setStatus('error');
    }
  }

  async function remove() {
    setStatus('saving');
    try {
      const res = await fetch(`/api/matches/${match.id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error('Failed');
      revalidateAll();
      void checkSensChange([match.hero, ...originalExtraHeroNames], match.queue_mode);
      onDone();
    } catch {
      setStatus('error');
    }
  }

  return (
    <div className="space-y-3" onClick={e => e.stopPropagation()}>
      {!crashed && (
      <div>
        <label className="block text-xs text-[var(--muted)] mb-1.5">
          Hero <span className="text-[var(--faint-2)]">— 2nd/3rd only if you switched mid-match</span>
        </label>
        <div className="grid grid-cols-3 gap-2">
          <div>
            <select value={hero} onChange={e => setHero(e.target.value)} data-inspect-id="logmatch-inline-edit-hero-select" className="w-full field px-2 py-2 text-sm">
              <option value="">— 1st hero —</option>
              {(['DPS', 'Tank', 'Support'] as const).map(role => (
                <optgroup key={role} label={role}>
                  {HERO_LIST.filter(([, r]) => r === role).map(([h]) => (
                    <option key={h} value={h}>{withDfBadge(withHeroCount(h, heroCounts), dfMap, h)}</option>
                  ))}
                </optgroup>
              ))}
            </select>
            {heroRole && <span className={`pill mt-1.5 ${ROLE_COLORS[heroRole]}`}>{heroRole}</span>}
          </div>
          {([0, 1] as const).map(i => {
            const h = switchHeroes[i];
            const r = h ? HEROES[h] : '';
            return (
              <div key={i}>
                <select
                  value={h}
                  onChange={e => setSwitchHero(i, e.target.value)}
                  data-inspect-id={`logmatch-inline-edit-hero-switch-select-${i + 2}`}
                  className="w-full field px-2 py-2 text-sm"
                >
                  <option value="">— {i === 0 ? '2nd' : '3rd'} hero —</option>
                  {(['DPS', 'Tank', 'Support'] as const).map(role => (
                    <optgroup key={role} label={role}>
                      {switchOptionsFor(i).filter(([, rl]) => rl === role).map(([hh]) => (
                        <option key={hh} value={hh}>{withDfBadge(withHeroCount(hh, heroCounts), dfMap, hh)}</option>
                      ))}
                    </optgroup>
                  ))}
                </select>
                {r && <span className={`pill mt-1.5 ${ROLE_COLORS[r]}`}>{r}</span>}
              </div>
            );
          })}
        </div>

        {/* Sens, one input per hero slot actually filled above. Editing it
            never touches test credit (blind_credits/blind_trial/
            games_on_stage) — see save()'s comment on `sens`/`heroSens`. The
            warning is informational only and never blocks Save. */}
        <div className="grid grid-cols-3 gap-2 mt-2">
          <div>
            <label className="block text-[10px] text-[var(--faint)] mb-1">Sens{hero ? ` — ${hero}` : ''}</label>
            <input
              type="number"
              step="0.01"
              min={0.01}
              value={slot1Sens}
              onChange={e => setSlot1Sens(e.target.value)}
              data-inspect-id="logmatch-inline-edit-slot1-sens-input"
              className={`w-full field px-2 py-2 text-sm ${!sensValid(slot1Sens) ? 'border-red-500' : ''}`}
            />
            {slot1Credited && slot1OriginalSens != null && num(slot1Sens) !== slot1OriginalSens && (
              <p data-inspect-id="logmatch-inline-edit-slot1-sens-credit-warning" className="text-[9px] text-ow-accent mt-0.5 leading-tight">
                Test game — credit stays on its stage.
              </p>
            )}
          </div>
          {([0, 1] as const).map(i => {
            const h = switchHeroes[i];
            return (
              <div key={i}>
                <label className="block text-[10px] text-[var(--faint)] mb-1">Sens{h ? ` — ${h}` : ''}</label>
                <input
                  type="number"
                  step="0.01"
                  min={0.01}
                  value={extraSens[i]}
                  onChange={e => setExtraSensAt(i, e.target.value)}
                  disabled={!h}
                  data-inspect-id={`logmatch-inline-edit-extra-sens-input-${i + 2}`}
                  className={`w-full field px-2 py-2 text-sm disabled:opacity-40 ${!sensValid(extraSens[i]) ? 'border-red-500' : ''}`}
                />
                {extraCredited[i] && extraOriginalSens[i] != null && num(extraSens[i]) !== extraOriginalSens[i] && (
                  <p data-inspect-id={`logmatch-inline-edit-extra-sens-credit-warning-${i + 2}`} className="text-[9px] text-ow-accent mt-0.5 leading-tight">
                    Test game — credit stays on its stage.
                  </p>
                )}
              </div>
            );
          })}
        </div>
      </div>
      )}

      <div>
        <label className="block text-xs text-[var(--muted)] mb-1.5">Map</label>
        <select value={map} onChange={e => setMap(e.target.value)} data-inspect-id="logmatch-inline-edit-map-select" className="w-full field px-3 py-2 text-sm">
          {MAP_LIST.map(m => (
            <option key={m} value={m}>{withMapCount(m, mapCounts).toUpperCase()} ({MAPS[m]})</option>
          ))}
        </select>
        {mapType && <span className={`pill mt-1.5 ${mapType}`}>{MAPS[map]}</span>}
      </div>

      <div>
        <label className="block text-xs text-[var(--muted)] mb-1.5">Result</label>
        <div className="flex gap-3">
          {[{ v: 1, label: 'Win', cls: 'border-emerald-500 bg-emerald-500/20 text-emerald-800 dark:text-emerald-600' },
            { v: 0, label: 'Loss', cls: 'border-red-500 bg-red-500/20 text-red-800 dark:text-red-600' }].map(({ v, label, cls }) => (
            <button
              key={v}
              type="button"
              onClick={() => setWin(v as 0 | 1)}
              data-inspect-id={`logmatch-inline-edit-result-${label.toLowerCase()}`}
              className={`flex-1 py-2.5 rounded-md border text-sm font-semibold transition-all ${win === v ? cls : 'border-ow-border text-[var(--faint)] hover:text-[var(--ink)]'}`}
            >
              {label}
            </button>
          ))}
        </div>
        {/* Leaver — same sliver control as the main Log Match form, rendered
            by the shared LeaverSliver.tsx component. `leaverUnknown` covers a
            row logged before leaver_side existed (see the state comment
            above) — neither sliver lights up, and the label says the side
            was never recorded rather than implying "no leaver". */}
        <LeaverSliver
          value={leaverSide}
          onToggle={toggleLeaver}
          unknown={leaverUnknown}
          dataInspectPrefix="logmatch-inline-edit-leaver-side"
          gapClass="gap-3"
        />
        {match.short_board_conflict === 1 && !leaverSide && !leaverUnknown && (
          <p data-inspect-id="logmatch-inline-edit-short-board-note" className="mt-1.5 text-[10px] text-ow-accent">
            Scoreboard shows a short team.
          </p>
        )}
      </div>

      {showRankFix && (
        <div data-inspect-id="logmatch-inline-edit-rank-outcome">
          <label className="block text-xs text-[var(--muted)] mb-1.5">
            Rank
            {rankStart != null && rankOutcome && (
              <span className="text-ow-accent">
                {' · '}{rankLabel(rankStart)} → {rankLabel(clampRank(rankStart + (rankOutcome === 'promoted' ? 1 : rankOutcome === 'demoted' ? -1 : 0)))}
              </span>
            )}
          </label>
          {rankStart == null ? (
            <p className="text-xs text-[var(--faint)]">No starting rank on this match, so there's nothing to move from.</p>
          ) : (
            <div className="grid grid-cols-3 gap-2">
              {([['demoted', 'Demoted'], ['none', 'No change'], ['promoted', 'Promoted']] as const).map(([v, label]) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setRankOutcome(v)}
                  aria-pressed={rankOutcome === v}
                  data-inspect-id={`logmatch-inline-edit-rank-outcome-${v}`}
                  className={`text-xs font-semibold py-2 rounded-md border transition-colors ${
                    rankOutcome === v ? 'is-selected text-[var(--ink)]' : 'border-ow-border text-[var(--faint)] hover:text-[var(--ink)]'
                  }`}
                >{rankOutcome === v ? <span className="lit-text">{label}</span> : label}</button>
              ))}
            </div>
          )}
          {rankOutcome !== origOutcome && (
            <p className="text-[10px] text-[var(--faint)] mt-1">Later games on {match.account ?? 'this account'} {ladderSlotOf(match.queue_mode, match.role)}, and the live rank, shift to match.</p>
          )}
        </div>
      )}

      <div className="pt-1 space-y-2">
        <button
          type="button"
          onClick={save}
          disabled={
            status === 'saving' || !hero || !map ||
            (!crashed && (slot1Sens.trim() === '' || !sensValid(slot1Sens) || extraSens.some(s => !sensValid(s))))
          }
          data-inspect-id="logmatch-inline-edit-save-button"
          className="btn-primary w-full py-2.5 text-sm"
        >
          {status === 'saving' ? 'Saving…' : 'Save Changes'}
        </button>
        {status === 'error' && <p className="text-red-600 text-xs text-center">Failed to save — is the server running?</p>}

        {confirmDelete ? (
          <div className="flex gap-2">
            <button type="button" onClick={remove} disabled={status === 'saving'} data-inspect-id="logmatch-inline-edit-confirm-delete-button" className="flex-1 py-2 rounded-md border border-red-500 bg-red-500/15 text-red-600 text-sm font-semibold hover:bg-red-500/25 transition-colors">
              Confirm delete
            </button>
            <button type="button" onClick={() => setConfirmDelete(false)} className="flex-1 py-2 rounded-md border border-ow-border text-[var(--muted)] text-sm hover:text-[var(--ink)] transition-colors">
              Cancel
            </button>
          </div>
        ) : (
          <button type="button" onClick={() => setConfirmDelete(true)} data-inspect-id="logmatch-inline-edit-delete-button" className="w-full py-2 rounded-md border border-ow-border text-xs text-[var(--faint)] hover:text-red-600 hover:border-red-500/50 transition-colors">
            Delete this match
          </button>
        )}
      </div>
    </div>
  );
}

// Perceived sens speed: Floaty (too slow) = 0, Snappy (right) = 50, Jittery
// (too fast) = 100 (OW-0009, 2026-11-12; was a 0-100 slider). Captured here,
// live, rather than backfilled later on /sens: the sensation is gone by the
// next match, so this is the only point it can honestly be logged. There is
// no default pick: an untouched control must never reach the database. 50 is
// a real answer ("Snappy") and the value the whole sens study scores against,
// so a silent 50 would be indistinguishable from a deliberate one. See the
// CUTOVER note by matches.feel in server/src/db/schema.ts.



function getDayOfWeek(dateStr: string) {
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  return days[new Date(dateStr + 'T12:00:00').getDay()];
}

const PENDING_KEY = 'ow-pending-match';
// OW-0015: the last hero and map that saved. A hidden Core field starts from these (the form's default for it).
const LAST_HERO_KEY = 'ow-last-hero';
const LAST_MAP_KEY = 'ow-last-map';
const readLast = (k: string): string => { try { return localStorage.getItem(k) ?? ''; } catch { return ''; } };
// The match in progress, saved so a page refresh does not lose it. Holds every
// field Log Match owns except date/time (they follow the clock) and the rank
// answer (reset by the result effect on mount). Cleared only on Log Match or
// Match Cancelled, which reset these fields and so write an empty draft.
// Kept under the old PENDING_KEY, which held only { hero } before.
interface MatchDraft {
  hero?: string; win?: '' | '0' | '1'; notes?: string; switchHeroes?: [string, string];
  crashedGame?: boolean; feelByHero?: Record<string, number>; teamRating?: number;
  matchQuality?: 'stomp' | 'close' | null; resultDriver?: 'me' | 'team' | null;
  leaverSide?: 'mine' | 'theirs' | null; scoreUs?: string; scoreThem?: string;
  aimOpen?: boolean; aimStats?: unknown;
}
// A draft saved while Feel was still a 0-100 slider can hold values like 37.
// Snap each to its band's button value so the control shows an answer.
const normalizeFeelDraft = (d: Record<string, number> | undefined): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const [h, v] of Object.entries(d ?? {})) {
    const b = feelBand(v);
    if (b) out[h] = FEEL_VALUE[b];
  }
  return out;
};
const readDraft = (): MatchDraft => {
  try { const v = JSON.parse(localStorage.getItem(PENDING_KEY) ?? '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
};

// Active stage-test sets, as returned by /api/blind/state — used to show the
// in-game sens this match will actually be tagged with, not the stale frozen
// value in context. Mirrors the priority `matches.ts` uses server-side: a
// hero-tagged set beats the hero-less ad-hoc one, and only Competitive
// matches ever land on a stage at all.
interface DpiTestActive {
  hero: string | null;
  in_game_sens: number;
  sens: number | null;
}
interface DpiTestState { actives: DpiTestActive[] }

// /api/blind/sets — every DPI/sens-test set ever created, tagged with its
// testing phase. Same shape/route Prematch's Select Your Hero reads to build
// the current phase's full roster; fetched independently here too (same
// pattern this file already uses for /api/blind/state) so the hero dropdowns
// below can be scoped to "heroes being tested in the selected role" rather
// than just whichever hero currently has an active run.
interface BlindSetSummary {
  set_id: number;
  hero: string | null;
  phase: string | null;
  active: boolean;
  completed: boolean;
}

const mapKey = (n: string | null | undefined) => String(n ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export default function LogMatch() {
  // Map + queue mode are shared with the Pre-Match section via context; this
  // section only owns date/time/hero/win plus the death tags.
  const { queueMode, map, setMap, mapType, sens, testRole, pendingHeroes, setPendingHeroes, setPickedHeroes, notifyMatchLogged, playerRank, setPlayerRank, rankAtLastLog, commitRankAtLastLog, refreshRanks, lobbyLow, lobbyHigh, placement, ladder, account } = useMatch();
  const { deathBuffer, removeDeathFromBuffer, toggleDeathUlt, clearDeathBuffer } = useDeathBuffer();
  const { data: dpiState } = useApi<DpiTestState>('/api/blind/state');
  const { data: controlArm } = useApi<{ on: boolean; sens: number | null }>('/api/control-arm');
  // Hero focus trial (server/src/lib/heroFocus.ts): while active, a comp match starts on a roster hero
  // or needs the explicit off-roster confirm below. The server enforces the same rule.
  const { data: focusState } = useApi<HeroFocusState>('/api/hero-focus');
  const { isFieldEnabled, fields } = useFieldConfig();
  const registryField = (id: string) => fields.find(f => f.id === id);
  // OW-0015: Core choices Settings can switch off. A field missing from the payload (still loading, or the
  // fetch failed) counts as on, so a slow or failed config never hides the hero or map controls.
  const coreOn = (id: string) => fields.find(f => f.id === id)?.enabled ?? true;
  const heroOn = coreOn('hero');
  const mapOn = coreOn('map');
  const modeOn = coreOn('queue_mode');
  // One sliver records both facts (leaver = a side was picked), so it shows only while both switches are on.
  // Off: the form default, no leaver, is what saves, whatever a draft or a scoreboard read held.
  const leaverOn = coreOn('leaver') && coreOn('leaver_side');
  const { data: blindSets } = useApi<{ sets: BlindSetSummary[] }>('/api/blind/sets');
  const dfMap = useDfHeroes();
  const mapCounts = useTodayMapCounts();
  const heroCounts = useTodayHeroCounts();
  // One feel reading per hero actually played (mirrors switchHeroes/duration_min
  // per-hero) — a mid-match switch can feel different on the hero you started
  // on than the one you switched to, especially if they're on different sens.
  // Keyed by hero name. A hero absent from this map has not answered — feelFor
  // below is a DISPLAY position only, so the slider thumb has somewhere to
  // rest before it's touched, and must never be read to decide what gets
  // saved. feelAnswered/feelValueFor are the only things submit() may read.
  const [feelByHero, setFeelByHero] = useState<Record<string, number>>(() => normalizeFeelDraft(readDraft().feelByHero));
  const feelAnswered = (h: string) => Object.prototype.hasOwnProperty.call(feelByHero, h);
  const feelValueFor = (h: string): number | null => feelAnswered(h) ? feelByHero[h] : null;
  const setFeelFor = (h: string, v: number | null) => setFeelByHero(prev => {
    if (v == null) { const { [h]: _drop, ...rest } = prev; return rest; }
    return { ...prev, [h]: v };
  });
  const [teamRating, setTeamRating] = useState(() => readDraft().teamRating ?? 0);
  // Both start unselected and stay null if untouched — no pre-selection, and
  // clicking the already-selected option deselects it back to null.
  const [matchQuality, setMatchQuality] = useState<'stomp' | 'close' | null>(() => readDraft().matchQuality ?? null);
  const [resultDriver, setResultDriver] = useState<'me' | 'team' | null>(() => readDraft().resultDriver ?? null);
  // Did somebody leave this match, and whose team. null means "nobody left" —
  // unlike matchQuality/resultDriver, an untouched control here is a true
  // answer, not a skipped question, so the submit payload derives the old
  // boolean `leaver` fact from whether a side got picked rather than
  // tracking it separately. Was a plain boolean until 2026-09-24, when which
  // team mattered enough to become its own column (schema.ts's `leaver_side`
  // comment).
  const [leaverSide, setLeaverSide] = useState<'mine' | 'theirs' | null>(() => readDraft().leaverSide ?? null);
  // Final round score, strings so blank stays blank (saves NULL).
  const [scoreUs, setScoreUs] = useState(() => readDraft().scoreUs ?? '');
  const [scoreThem, setScoreThem] = useState(() => readDraft().scoreThem ?? '');

  const [form, setForm] = useState<FormState>(() => {
    const n = new Date();
    const pending = readDraft();
    return {
      date: format(n, 'yyyy-MM-dd'),
      time: format(n, 'HH:mm'),
      hero: pending.hero ?? '',
      win: pending.win ?? '',
      notes: pending.notes ?? '',
    };
  });
  // 2nd/3rd hero played this match, if the player switched — optional, both
  // default empty. Result (win/loss) attaches to every non-empty slot.
  const [switchHeroes, setSwitchHeroes] = useState<SwitchHeroes>(() => readDraft().switchHeroes ?? ['', '']);
  // "Game crashed": the scoreboard reset on rejoin, so any stats would cover
  // only the tail of the game. Logs a result-only match (server lib/crashed.ts):
  // result + context (date/time, queue, account, role, map, rank) and nothing
  // from the scoreboard. Kept across a refresh like the rest of the draft, and
  // reset on log/cancel, so each match still decides afresh.
  const [crashedGame, setCrashedGame] = useState(() => readDraft().crashedGame ?? false);
  const setSwitchHero = (i: 0 | 1) => (e: React.ChangeEvent<HTMLSelectElement>) => {
    setSwitchHeroes(prev => {
      const next: SwitchHeroes = [...prev];
      next[i] = e.target.value;
      return next;
    });
  };

  // The in-game sens this match will actually be tagged with. Fixed
  // 2026-09-24: "what sens is this hero at" and "does this match count for
  // the study" are two different questions — isStudyQueueMode answers the
  // second one only (Competitive vs QP), and used to gate this lookup too,
  // which meant a hero under an active stage test displayed and recorded
  // the frozen fallback sens (2.5) in QP instead of its real current sens.
  // A hero under test is at that sens whichever queue it's played in; QP
  // simply never earns a credit for it (server-side gate, matches.ts's
  // findActiveStage/isCompetitive — unchanged). Checks for a set tagged to
  // the selected hero, then the hero-less ad-hoc set — same priority order
  // the server uses when it stamps the match.
  // Same lookup as activeSetSens below, generalized to any hero — used to
  // label each hero's own Feel slider with the sens it was actually played
  // at, since a mid-match switch can land on a different hero's own test.
  const sensForHero = (h: string): number | null => {
    if (!h) return null;
    // Control arm: every hero is played at the one home sens, comp and QP alike
    // (the server stamps the same value, lib/controlArm.ts). Arm off, QP keeps the trial sens.
    if (controlArm?.on && controlArm.sens != null) return controlArm.sens;
    // Designated Fallback always shows/records its own fixed sens (never the
    // 2.5 study fallback, never an ad-hoc set it was never actually part of)
    // — same priority the server enforces in matches.ts's dfSensForHero.
    const dfSens = dfSensForHeroName(h, dfMap);
    if (dfSens != null) return dfSens;
    const actives = dpiState?.actives ?? [];
    const active = actives.find(a => a.hero === h) ?? actives.find(a => a.hero === null);
    return active ? active.sens ?? active.in_game_sens : null;
  };
  const displaySensForHero = (h: string): number | null => sensForHero(h) ?? (parseFloat(sens) > 0 ? parseFloat(sens) : null);
  const activeSetSens = sensForHero(form.hero);

  // Hero dropdowns only offer heroes actually being tested — logging is meant
  // to feed the running test, not just record any match — scoped down
  // further to whichever role Role Pick has selected (Prematch's toggle,
  // shared via context), not the full DPS/Support roster class. "Being
  // tested" = the current testing phase's roster (active OR already finished
  // this phase — same phaseHeroes/currentPhase logic as Prematch's Select
  // Your Hero, so a hero clicked there always has a matching option here),
  // unioned with any currently-active test so an active ad-hoc/legacy test
  // outside the current phase still shows too. QP is the exception: no QP
  // match ever earns a stage credit (server-side gate, unrelated to
  // sensForHero above, which now labels a tested hero's real sens in QP
  // too), so restricting the list there just gets in the way — every hero
  // is offered instead.
  const isQP = isQPMode(queueMode);
  // Which outcome Sean picked for THIS match. Required before logging, the
  // same as hero and result: a match that moved the ladder and one that did
  // not are different facts, and leaving it unanswered writes "no change"
  // silently. Null means unanswered, so the button stays disabled. The
  // promote/demote/no-change render logic itself (rankMoved, rankBase,
  // rankStep) moved into RankOutcomeControl.tsx during the field-registry
  // Phase 2 conversion (2026-09-24) — this component still owns the state.
  const [rankOutcome, setRankOutcome] = useState<'moved' | 'none' | null>(null);
  // Switching the result after answering would leave a promotion standing on
  // a loss. Clear the answer and hand the rank back to where it started.
  const winValue = form.win;
  // The scoreboard fill sets the result. That change must not run the reset below, which exists for a
  // hand switch of the result and would write the drum. Set only when the fill changes win.
  const rankFillWin = useRef<string | null>(null);
  useEffect(() => {
    const keep = rankFillWin.current === winValue;
    rankFillWin.current = null;
    if (keep) return;
    setRankOutcome(null);
    if (rankAtLastLog != null && playerRank !== rankAtLastLog) setPlayerRank(rankAtLastLog);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [winValue]);
  const inTestingHeroes = new Set((dpiState?.actives ?? []).map(a => a.hero).filter((h): h is string => !!h));
  const allBlindSets = blindSets?.sets ?? [];
  const currentPhase = [...allBlindSets].reverse().find(s => s.phase)?.phase ?? null;
  const phaseHeroes = new Set(
    (currentPhase ? allBlindSets.filter(s => s.phase === currentPhase) : [])
      .map(s => s.hero).filter((h): h is string => !!h),
  );
  // OW-0003 part 1: every mode lists every hero, grouped by role (the optgroups). Comp used to list only heroes under test for the queue's role;
  // a hero outside that still saves, and the hero-mismatch marker flags a hero whose role differs from the queue's.
  const HERO_TEST_LIST = HERO_LIST;
  // In QP mode the switch dropdowns offer every hero, so without this a
  // mid-match "switch" could silently re-pick a hero already in another slot
  // — each switch slot excludes whichever hero the *other* slots hold.
  const switchOptionsFor = (i: 0 | 1) => {
    if (!isQP) return HERO_TEST_LIST;
    const otherPicks = new Set([form.hero, switchHeroes[i === 0 ? 1 : 0]].filter((h): h is string => !!h));
    return HERO_TEST_LIST.filter(([h]) => !otherPicks.has(h));
  };
  const focusTrial = focusState?.trial?.status === 'active' ? focusState.trial : null;
  const focusHold = !!focusTrial && !isQP;
  const rosterHeroes = new Set((focusTrial?.roster ?? []).map(r => r.hero));
  // Roster heroes are offered even when no sens test covers them; the rest are off-roster.
  const rosterList = focusHold ? HERO_LIST.filter(([h, r]) => rosterHeroes.has(h) && (r === testRole || isOpenQueue(queueMode))) : [];
  const offRosterPicked = focusHold && !!form.hero && !crashedGame && !rosterHeroes.has(form.hero);
  const [offRosterOk, setOffRosterOk] = useState(false);
  useEffect(() => { setOffRosterOk(false); }, [form.hero]);
  const displaySens = activeSetSens ?? (parseFloat(sens) > 0 ? parseFloat(sens) : null);
  // Every hero actually played this match, in slot order, deduped (picking
  // the same hero twice in the switch dropdowns shouldn't double its slider).
  const playedHeroes = [...new Set([form.hero, ...switchHeroes].filter((h): h is string => !!h))];

  // "Add aim stats now" fold-out. Shown only for a match the server will put
  // in the Awaiting Stats backlog — the same test matches.ts applies when it
  // credits slot 1: not Quick Play, not a Designated Fallback hero, and an
  // active test set (hero-tagged, else the hero-less ad-hoc one) covering it.
  // Closed or left blank = today's behaviour: the match waits in the backlog.
  const showAimFold = isFieldEnabled('aim_stats') && !crashedGame && !!form.hero && !isQP && dfSensForHeroName(form.hero, dfMap) == null
    && ((dpiState?.actives ?? []).some(a => a.hero === form.hero || a.hero === null)
      // Control-arm matches (home sens) are judged on accuracy, so their stats are asked for too.
      || (!!controlArm?.on && controlArm.sens != null));
  const [aimOpen, setAimOpen] = useState(() => readDraft().aimOpen ?? false);
  const [aimStats, setAimStats] = useState<StatFieldsT>(() => (readDraft().aimStats as StatFieldsT | undefined) ?? emptyStats([]));
  // One stat row per hero played, in slot order. Rebuilt when the roster
  // changes, keeping whatever was already typed for a hero still on it.
  const playedKey = playedHeroes.join('|');
  useEffect(() => {
    setAimStats(prev => ({
      ...prev,
      heroAcc: playedHeroes.map(h => prev.heroAcc.find(x => x.hero === h) ?? emptyStats([{ hero: h }]).heroAcc[0]),
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playedKey]);
  const aimHasSupport = playedHeroes.some(h => HEROES[h] === 'Support');
  // Send stats only when the section is available, open, and actually filled;
  // a touched-but-incomplete form blocks the submit rather than half-saving.
  const aimFilled = showAimFold && aimOpen && statsTouched(aimStats);
  const aimIncomplete = aimFilled && !statsValid(aimStats);

  // Scoreboard light + fill. The server reads the Summary/Teams/Personal screenshots
  // and sends a ready payload (GET /api/scoreboards/live); the form takes it into
  // BLANK fields only. Polled because nothing else tells this page a file arrived.
  const { data: live, refetch: refetchLive } = useApi<LivePayload>('/api/scoreboards/live');
  // Constant 3 s: the server holds `detected` for 15 s after a file finishes, so every poll sees it.
  useEffect(() => {
    const id = window.setInterval(refetchLive, 3_000);
    return () => window.clearInterval(id);
  }, [refetchLive]);
  const appliedSig = useRef<string | null>(null);
  const appliedGroup = useRef<number | null>(null);
  const fillFromScoreboard = (src: FormFill | null = live?.light === 'green' ? live.fill : null, overwrite = false) => {
    const fill = src;
    if (!fill) return;
    const patch = fillPatch({ hero: form.hero, switchHeroes, win: form.win, map, scoreUs, scoreThem, aimStats, leaverSide }, fill, { overwrite });
    // The scoreboard never sets the rank drum or player_ranks (the drum is the pre-match rank in the DB).
    // A win change from the fill must not trip the reset effect below, which would PUT the drum back.
    if (patch.win !== undefined && patch.win !== form.win) rankFillWin.current = patch.win;
    if (overwrite) setRankOutcome(null); // Refresh: the page's outcome shows again; no drum write
    if (patch.leaverSide) setLeaverSide(patch.leaverSide);
    if (patch.map !== undefined) setMap(patch.map);
    if (patch.hero !== undefined) setForm(f => ({ ...f, hero: patch.hero! }));
    if (patch.win !== undefined) setForm(f => ({ ...f, win: patch.win! }));
    if (patch.switchHeroes) setSwitchHeroes(patch.switchHeroes);
    if (patch.scoreUs !== undefined) { setScoreUs(patch.scoreUs); setScoreThem(patch.scoreThem ?? ''); }
    if (patch.aimStats) setAimStats(patch.aimStats);
    if (patch.aimOpen) setAimOpen(true);
    appliedGroup.current = fill.group_id;
    appliedSig.current = fillSignature(fill);
  };
  // Read button: the watcher only counts new screenshots; this starts the vision reads. The server answers when the
  // pass ends with the fresh /live payload; the existing fill effect then applies it as before.
  const [readingNow, setReadingNow] = useState(false);
  const readNow = async () => {
    if (readingNow) return;
    setReadingNow(true);
    const poll = window.setInterval(refetchLive, 1_500); // show the "Reading n" stage while the pass runs
    try {
      const res = await fetch('/api/scoreboards/read', { method: 'POST' });
      if (!res.ok) { const b = await res.json().catch(() => null); window.alert(`Not read: ${b?.error ?? `HTTP ${res.status}`}`); }
      refetchLive(); revalidateAll();
    }
    catch { window.alert('Not read: could not reach the server'); }
    finally { window.clearInterval(poll); setReadingNow(false); }
  };
  // Recheck button: rescan the share for images not yet known. Counts only; it never reads, moves or deletes.
  // A 409/502 is shown, never swallowed (a press during a running pass used to do nothing, silently).
  const [rechecking, setRechecking] = useState(false);
  const recheckShare = async () => {
    if (rechecking) return;
    setRechecking(true);
    try {
      const res = await fetch('/api/scoreboards/rescan', { method: 'POST' });
      if (!res.ok) { const b = await res.json().catch(() => null); window.alert(`Not rechecked: ${b?.error ?? `HTTP ${res.status}`}`); }
      refetchLive();
    }
    catch { window.alert('Not rechecked: could not reach the server'); }
    finally { setRechecking(false); }
  };
  // Reset all (Match Details header): clears the whole form like a finished save does, and has the server move the
  // current unsaved match's screenshots to _trash/ (scoreboardReset.ts). The lobby range survives, as after a save.
  const resetAll = async () => {
    const n = live?.resettable ?? 0;
    if (!window.confirm(`Reset the whole form and move ${n} image${n === 1 ? '' : 's'} to _trash?`)) return;
    try {
      const res = await fetch('/api/scoreboards/reset', { method: 'POST' });
      if (!res.ok) { const b = await res.json().catch(() => null); window.alert(`Not reset: ${b?.error ?? `HTTP ${res.status}`}`); return; }
    } catch { window.alert('Not reset: could not reach the server'); return; }
    setRankOutcome(null);
    if (rankAtLastLog != null) setPlayerRank(rankAtLastLog);
    clearDeathBuffer();
    setFeelByHero({}); setTeamRating(0); setMatchQuality(null); setResultDriver(null); setLeaverSide(null);
    setScoreUs(''); setScoreThem('');
    dateTouched.current = false; timeTouched.current = false;
    const n0 = new Date();
    setForm(f => ({ ...f, hero: '', win: '', notes: '', date: format(n0, 'yyyy-MM-dd'), time: format(n0, 'HH:mm') }));
    setCrashedGame(false); setSwitchHeroes(['', '']); setAimOpen(false); setAimStats(emptyStats([])); setMap('');
    appliedGroup.current = null; appliedSig.current = null;
    notifyMatchLogged();
    refetchLive(); revalidateAll();
  };
  // Tile menus for slots the scoreboard fill cannot name (new heroes; server: heroTileLabels.ts pickableTiles).
  // A pick is saved on the server, which returns the fresh fill; it fills BLANK fields only, so typed values stay.
  const tileMenus: TileMenus | undefined = live?.light === 'green' && live.fill
    ? Object.fromEntries(live.fill.heroes.filter(h => h.pickable && Object.keys(h.pickable).length).map(h => [h.hero, h.pickable!]))
    : undefined;
  const pickTile = async (hero: string, slot: PickSlot, tile: string | null) => {
    if (live?.light !== 'green' || live.group_id == null) return;
    const res = await fetch('/api/scoreboards/tile-picks', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ group_id: live.group_id, hero, slot, tile_label: tile }),
    });
    if (!res.ok) return;
    const fresh = await res.json() as LivePayload;
    if (fresh.light === 'green' && fresh.fill) fillFromScoreboard(fresh.fill, false);
    revalidateAll();
  };
  // Hero pickers vs scoreboard heroes, judged on the form as it is now.
  const heroMis = !crashedGame && live?.light === 'green' && live.fill ? heroMismatch([form.hero, ...switchHeroes], live.fill) : null;
  const heroMisTitle = heroMis ? [
    heroMis.notOnBoard.length ? `Picked but not on the scoreboard: ${heroMis.notOnBoard.join(', ')}.` : '',
    heroMis.notPicked.length ? `On the scoreboard but not picked: ${heroMis.notPicked.join(', ')}.` : '',
    'Stats were filled from the scoreboard heroes.',
  ].filter(Boolean).join(' ') : '';
  const ringFor = (h: string) => (heroMis && h && heroMis.notOnBoard.includes(h) ? ' ring-2 ring-amber-500' : '');
  // Auto-fill: whenever the green payload's signature is new (a new group, or a later
  // page of the same group) and the game is not marked crashed. fillPatch writes BLANK
  // fields only, so typed values stay. Also runs when crashedGame turns off.
  useEffect(() => {
    const fill = live?.light === 'green' ? live.fill : null;
    if (!fill || crashedGame) return;
    const sig = fillSignature(fill);
    if (appliedSig.current === sig) return;
    fillFromScoreboard();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, crashedGame]);

  // The date field defaults to the current day but stays editable for backfill.
  // Once the user manually picks a date we stop auto-advancing it so their choice
  // sticks; a successful log clears this back to "follow the clock".
  const dateTouched = useRef(false);
  // Same story for time: once the user hand-edits it (backfill), stop following
  // the clock so their choice sticks; a successful log clears this back.
  const timeTouched = useRef(false);

  // Keep the log date pinned to the current wall-clock day while the app stays
  // open. Without this, a session left running past midnight logs the new day's
  // matches under yesterday's date (and they'd stay there — the date is written
  // to the DB at log time, so a later refresh can't move them). The 60s interval
  // catches the rollover with the tab open; focus/visibility catches a return.
  useEffect(() => {
    const syncNow = () => {
      const now = new Date();
      setForm(f => {
        const today = format(now, 'yyyy-MM-dd');
        const clock = format(now, 'HH:mm');
        const nextDate = dateTouched.current ? f.date : today;
        // Keep the visible time honest too. Without this the field holds a stale
        // value across an idle gap or midnight rollover, so the first match of the
        // next session gets a fresh date but last session's time — sorting it into
        // the wrong slot in the Recent Matches bar.
        const nextTime = timeTouched.current ? f.time : clock;
        if (f.date === nextDate && f.time === nextTime) return f;
        return { ...f, date: nextDate, time: nextTime };
      });
    };
    const onVisible = () => { if (document.visibilityState === 'visible') syncNow(); };
    window.addEventListener('focus', syncNow);
    document.addEventListener('visibilitychange', onVisible);
    const id = window.setInterval(syncNow, 60_000);
    syncNow();
    return () => {
      window.removeEventListener('focus', syncNow);
      document.removeEventListener('visibilitychange', onVisible);
      clearInterval(id);
    };
  }, []);

  // Heroes tapped in the Pre-Match "Select Your Hero" list pre-fill the form
  // here, in click order — index 0 is the starting hero (form.hero), 1/2 are
  // the two switch-hero slots, mirroring that section's own click-order
  // badges exactly. Sent as the FULL current click list on every click (not
  // a delta), so this always fully re-derives all 3 slots from whatever's
  // currently clicked — including clearing a slot back out when a hero is
  // toggled off there. No scroll follows — the page stays where it is so
  // successive hero clicks land on a list that hasn't moved.
  useEffect(() => {
    if (pendingHeroes) {
      const [h1, h2, h3] = pendingHeroes;
      setForm(f => ({ ...f, hero: h1 ?? '' }));
      setSwitchHeroes([h2 ?? '', h3 ?? '']);
      setPendingHeroes(null);
    }
  }, [pendingHeroes, setPendingHeroes]);

  // Publish the three hero slots, in slot order, so Pre-Match's picker can
  // highlight them. The form is the single owner of the pick order.
  useEffect(() => {
    setPickedHeroes([form.hero, ...switchHeroes].filter(h => !!h));
  }, [form.hero, switchHeroes, setPickedHeroes]);

  // Persist the match in progress until it's logged or cancelled.
  useEffect(() => {
    const draft: MatchDraft = {
      hero: form.hero, win: form.win, notes: form.notes, switchHeroes, crashedGame, feelByHero, teamRating,
      matchQuality, resultDriver, leaverSide, scoreUs, scoreThem, aimOpen, aimStats,
    };
    const empty = !form.hero && !form.win && !form.notes && !switchHeroes.some(Boolean) && !crashedGame
      && Object.keys(feelByHero).length === 0 && !teamRating && !matchQuality && !resultDriver && !leaverSide
      && !scoreUs && !scoreThem && !aimOpen && !statsTouched(aimStats);
    try {
      if (empty) localStorage.removeItem(PENDING_KEY);
      else localStorage.setItem(PENDING_KEY, JSON.stringify(draft));
    } catch { /* ignore */ }
  }, [form.hero, form.win, form.notes, switchHeroes, crashedGame, feelByHero, teamRating, matchQuality, resultDriver, leaverSide, scoreUs, scoreThem, aimOpen, aimStats]);
  const [status, setStatus] = useState<'idle' | 'saving' | 'success' | 'error'>('idle');
  // Server's rejection reason (the 4xx/5xx JSON `error`); null = network failure.
  const [saveError, setSaveError] = useState<string | null>(null);

  // "Today's Matches" reads today's matches straight from the DB — the single
  // source of truth — so it's always accurate and resets on its own when the
  // date rolls over, since the query is scoped to the current day. This card
  // is the only place a match's queue mode can be corrected after logging —
  // consolidated here (instead of also living on the Sens page) so there's
  // one place to look, not two independent toggles that can drift.
  const today = format(new Date(), 'yyyy-MM-dd');
  const { data: todayData } = useApi<{ rows: TodayMatchRow[] }>(
    `/api/matches?from=${today}&to=${today}&limit=50`
  );
  const recent = todayData?.rows ?? [];
  const [expandedId, setExpandedId] = useState<number | null>(null);

  // Mid-match switch heroes (slots 2/3) per row — fetched separately since
  // /api/matches only returns each match's primary hero. Keyed off a stable
  // string of today's match ids so it only refires when that set changes —
  // plus a manual tick bumped after an inline edit saves, since a roster
  // change (e.g. adding/removing a switch hero) doesn't change the id set.
  const [extraHeroesByMatch, setExtraHeroesByMatch] = useState<Record<number, MatchHeroRow[]>>({});
  const [heroesTick, setHeroesTick] = useState(0);
  const recentIdsKey = recent.map(r => r.id).join(',');
  useEffect(() => {
    const ids = recentIdsKey ? recentIdsKey.split(',').map(Number) : [];
    if (ids.length === 0) { setExtraHeroesByMatch({}); return; }
    let cancelled = false;
    Promise.all(
      ids.map(id =>
        fetch(`/api/matches/${id}/heroes`)
          .then(res => res.json())
          .then((data: { rows?: MatchHeroRow[] }) => [id, (data.rows ?? []).slice(1)] as [number, MatchHeroRow[]])
      )
    )
      .then(results => { if (!cancelled) setExtraHeroesByMatch(Object.fromEntries(results)); })
      .catch(() => { if (!cancelled) setExtraHeroesByMatch({}); });
    return () => { cancelled = true; };
  }, [recentIdsKey, heroesTick]);

  // Win/mode history for the same hero's last 5 matches strictly before each
  // row — same batched-fetch-keyed-on-id-set pattern as extraHeroesByMatch
  // above, backing the colored history strip shown under the hero pill in
  // place of a plain timestamp.
  const [heroHistoryByMatch, setHeroHistoryByMatch] = useState<Record<number, { win: 0 | 1; queue_mode: QueueMode }[]>>({});
  useEffect(() => {
    const ids = recentIdsKey ? recentIdsKey.split(',').map(Number) : [];
    if (ids.length === 0) { setHeroHistoryByMatch({}); return; }
    let cancelled = false;
    Promise.all(
      ids.map(id =>
        fetch(`/api/matches/${id}/hero-history`)
          .then(res => res.json())
          .then((data: { rows?: { win: 0 | 1; queue_mode: QueueMode }[] }) => [id, data.rows ?? []] as [number, { win: 0 | 1; queue_mode: QueueMode }[]])
      )
    )
      .then(results => { if (!cancelled) setHeroHistoryByMatch(Object.fromEntries(results)); })
      .catch(() => { if (!cancelled) setHeroHistoryByMatch({}); });
    return () => { cancelled = true; };
  }, [recentIdsKey, heroesTick]);

  // Same idea, keyed on this row's map instead of its hero — backs the
  // history strip shown under the map name.
  const [mapHistoryByMatch, setMapHistoryByMatch] = useState<Record<number, { win: 0 | 1; queue_mode: QueueMode }[]>>({});
  useEffect(() => {
    const ids = recentIdsKey ? recentIdsKey.split(',').map(Number) : [];
    if (ids.length === 0) { setMapHistoryByMatch({}); return; }
    let cancelled = false;
    Promise.all(
      ids.map(id =>
        fetch(`/api/matches/${id}/map-history`)
          .then(res => res.json())
          .then((data: { rows?: { win: 0 | 1; queue_mode: QueueMode }[] }) => [id, data.rows ?? []] as [number, { win: 0 | 1; queue_mode: QueueMode }[]])
      )
    )
      .then(results => { if (!cancelled) setMapHistoryByMatch(Object.fromEntries(results)); })
      .catch(() => { if (!cancelled) setMapHistoryByMatch({}); });
    return () => { cancelled = true; };
  }, [recentIdsKey, heroesTick]);

  const set = (k: keyof FormState) => (e: React.ChangeEvent<HTMLSelectElement | HTMLInputElement | HTMLTextAreaElement>) => {
    if (k === 'date') dateTouched.current = true;
    if (k === 'time') timeTouched.current = true;
    setForm(f => ({ ...f, [k]: e.target.value }));
  };

  const heroRole = form.hero ? HEROES[form.hero] : '';
  // The leaver side that saves. Hidden sliver: no leaver.
  const leaverSaved = leaverOn ? leaverSide : null;
  // A switched-off hero or map starts from the last one saved, so the match still saves with them.
  // A pick made elsewhere on the page (Select Your Hero, the map vote, a scoreboard read) replaces the default.
  useEffect(() => {
    if (heroOn || crashedGame || form.hero) return;
    const h = readLast(LAST_HERO_KEY);
    if (h && HEROES[h]) setForm(f => (f.hero ? f : { ...f, hero: h }));
  }, [heroOn, crashedGame, form.hero]);
  useEffect(() => {
    if (mapOn || map) return;
    const m = readLast(LAST_MAP_KEY);
    if (m && MAPS[m]) setMap(m);
  }, [mapOn, map, setMap]);
  // Gate on displaySens (what the Sensitivity box actually shows — the active
  // DPI stage's value when one's running, else the raw fallback), not the raw
  // context `sens` string directly: nothing in the app ever calls setSens, so
  // that value is frozen at whatever localStorage held on load and can go
  // stale independently of what's displayed, silently failing this check.
  // The rank answer is required on a ranked match that has a rank to move.
  // With no rank set there is nothing to choose between, so it does not gate
  // — the row says to go set one instead of trapping the form.
  // Placements show no rank to move from, so nothing is asked or written.
  const isPlacement = placement && !isQP;
  // A rank page in the scoreboard group supplies this match's end and start rank when Sean has not answered by
  // hand: the form then submits NULL and the server fills them (NULL-only). The drum is never touched by it.
  // Held form-locally (never in the drum), so nothing PUTs /api/ranks before save. Sean's hand answer (rankOutcome set) wins.
  const pageRank = rankOutcome == null ? rankPageOutcome(!isQP && !isPlacement && isFieldEnabled('player_rank'), live?.light === 'green' ? live.fill : null, rankAtLastLog) : null;
  const rankFromPage = pageRank != null;
  const rankAnswered = isQP || isPlacement || !isFieldEnabled('player_rank') || playerRank == null || rankOutcome != null || rankFromPage;
  // Every hero actually played needs an explicit feel answer — an untouched
  // control must not reach the database at all (see the Feel note above).
  // Bypassed the same way rankAnswered bypasses on QP above: RegistryField
  // gates the slider itself on `isFieldEnabled('feel')` (the field-registry
  // Phase 2 conversion, 2026-09-24), so a user with sens-study turned off
  // sees no slider at all — this form must not then also refuse to let
  // them submit a match over an answer it never showed them.
  const feelsAnswered = crashedGame || !isFieldEnabled('feel') || (playedHeroes.length > 0 && playedHeroes.every(feelAnswered));
  // A crashed match needs no hero, sens, feel or stats: just the result, the map and the rank answer.
  const valid = crashedGame
    ? !!(map && form.win !== '' && form.date && rankAnswered)
    : form.hero && map && form.win !== '' && form.date && displaySens != null && rankAnswered && feelsAnswered && !aimIncomplete && (!offRosterPicked || offRosterOk);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!valid) return;
    setStatus('saving');
    setSaveError(null);
    try {
      // Unless the user hand-picked a date, stamp the log with the current day
      // as of this exact moment — guards the edge where a match is logged in the
      // first seconds after midnight, before the 60s sync tick has fired.
      const datePart = dateTouched.current ? form.date : format(new Date(), 'yyyy-MM-dd');
      // Mirror the date guard: unless hand-edited, stamp the true current time so a
      // field left stale across an idle gap can never be written to the DB.
      const timePart = timeTouched.current ? form.time : format(new Date(), 'HH:mm');
      const hour = timePart ? parseInt(timePart.split(':')[0]) : null;
      const day_of_week = getDayOfWeek(datePart);
      // Result-only: context + result, none of the scoreboard fields. Role comes
      // from the Playing As role pick since there is no hero to read it from.
      const crashedBody = {
        crashed: true,
        date: datePart,
        time: timePart ? `${datePart}T${timePart}:00` : null,
        day_of_week,
        hour,
        role: testRole,
        map,
        game_type: mapType,
        win: form.win === '1',
        queue_mode: queueMode,
        leaver: leaverSaved !== null,
        leaver_side: leaverSaved,
        player_rank: isQP || isPlacement ? null : pageRank ? pageRank.end : playerRank,
        player_rank_start: isQP || isPlacement ? null : pageRank ? pageRank.start : rankAtLastLog,
        lobby_low: isQP || isPlacement ? null : lobbyLow,
        lobby_high: isQP || isPlacement ? null : lobbyHigh,
        placement: isPlacement,
        account,
        notes: form.notes.trim() || null,
      };
      const res = await fetch('/api/matches', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: crashedGame ? JSON.stringify(crashedBody) : JSON.stringify({
          date: datePart,
          time: timePart ? `${datePart}T${timePart}:00` : null,
          day_of_week,
          hour,
          hero: form.hero,
          role: heroRole,
          heroes: switchHeroes.filter(h => h).map(h => ({ hero: h, role: HEROES[h], feel: feelValueFor(h), sens: displaySensForHero(h) })),
          map,
          game_type: mapType,
          win: form.win === '1',
          match_deaths: deathBuffer,
          queue_mode: queueMode,
          // The advisor pick on screen when the match is saved. Null when none was shown.
          advisor_hero: shownAdvisorPick(heroRole, map, queueMode),
          // Explicit confirm for an off-roster comp hero during a hero focus trial.
          ...(offRosterPicked && offRosterOk ? { off_roster: true } : {}),
          sens: displaySens,
          feel: feelValueFor(form.hero),
          team_rating: teamRating,
          match_quality: matchQuality,
          result_driver: resultDriver,
          leaver: leaverSaved !== null,
          leaver_side: leaverSaved,
          score_us: scoreOrNull(scoreUs),
          score_them: scoreOrNull(scoreThem),
          // Placement matches write no rank at all: the drum still holds last
          // season's rank, and writing it would draw a fake climb.
          player_rank: isQP || isPlacement ? null : pageRank ? pageRank.end : playerRank,
          // Where the ladder stood going in. Carried from the rank the last
          // match on this account+role ended at, so the row records the move
          // itself rather than leaving the chart to infer one by comparing
          // against whichever earlier row it can find.
          player_rank_start: isQP || isPlacement ? null : pageRank ? pageRank.start : rankAtLastLog,
          // Which ladder those two ranks belong to. The server takes the rank from the hero's own ladder when this differs.
          ...(isQP || isPlacement || pageRank ? {} : { rank_ladder: ladder }),
          lobby_low: isQP || isPlacement ? null : lobbyLow,
          lobby_high: isQP || isPlacement ? null : lobbyHigh,
          placement: isPlacement,
          // Unlike rank, the account isn't gated on isQP — who played is a
          // fact about the match regardless of whether the queue has a ladder.
          account,
          notes: form.notes.trim() || null,
          // Saved in the same server transaction as the match, which then
          // never enters the backlog. Omitted entirely when the fold-out is
          // closed or blank.
          // The scoreboard group, only while its Summary map equals the form map (accent/case folded, like the
          // server's groupMapMismatch). appliedGroup is not enough: a fill that changed nothing still set it (match 3955). The server links it inside the same transaction as the match.
          ...(live?.light === 'green' && live.fill && live.group_id != null && live.fill.map != null && mapKey(live.fill.map) === mapKey(map) ? { scoreboard_group_id: live.group_id } : {}),
          ...(aimFilled ? { aim_stats: (({ match_id: _unused, ...rest }) => rest)(statsBody(0, aimStats)) } : {}),
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        setSaveError(typeof body?.error === 'string' && body.error ? body.error : `HTTP ${res.status}`);
        setStatus('error');
        return;
      }
      const loggedMode = queueMode;
      const loggedWin = form.win === '1';
      try { if (!crashedGame && form.hero) localStorage.setItem(LAST_HERO_KEY, form.hero); if (map) localStorage.setItem(LAST_MAP_KEY, map); } catch { /* ignore */ }
      // The save may have moved a sens test to its next stage. Read the state the server
      // now holds and pop "Change sens" for any logged hero whose target differs from the sens just logged.
      void checkSensChange([form.hero, ...switchHeroes], loggedMode);
      setStatus('success');
      // This match's finishing rank is the next one's starting rank. Written
      // only after the save succeeds — a failed POST must not move the ladder.
      // After a placement game the ladder has no known rank yet, so the next
      // match must not start from last season's.
      // A rank-page match left the drum alone, so playerRank is not its end rank: leave rankAtLastLog as is.
      // Selector left on another ladder than the logged hero's (comp role queue): the server recorded the hero's own ladder.
      // The selector ladder did not play, so hand its drum back to where it stood and leave its last-log rank alone.
      const wrongLadder = !isQP && !isPlacement && !rankFromPage && (queueMode === 'comp_role' || queueMode === 'comp_role_6v6') && !!heroRole && ladderFor(queueMode, heroRole as PlayRole) !== ladder;
      if (wrongLadder) { if (rankAtLastLog != null && playerRank !== rankAtLastLog) setPlayerRank(rankAtLastLog); }
      else if (!isQP && !rankFromPage) commitRankAtLastLog(isPlacement ? null : playerRank);
      // The server wrote player_ranks (syncLadderRank), also when the rank came from the rank page. Re-read it so the
      // drum shows the DB value, and start the next match from it.
      if (!isQP && !isPlacement) void refreshRanks().then(m => { const v = m?.[`${account}|${ladder}`]; if (rankFromPage && v != null) commitRankAtLastLog(v); });
      setRankOutcome(null);
        clearDeathBuffer();
      setFeelByHero({});
      setTeamRating(0);
      setMatchQuality(null);
      setResultDriver(null); setLeaverSide(null);
      setScoreUs(''); setScoreThem('');
      // The lobby range deliberately survives the submit. It is a reading of
      // the ladder you are playing in, not a property of the match just
      // logged, and the next lobby is nearly always the same one. Wiping it
      // meant re-placing the bar from scratch every game to record something
      // that had not changed. Now it stays put and gets nudged.
      dateTouched.current = false;
      timeTouched.current = false;
      setForm(f => ({ ...f, hero: '', win: '', notes: '', date: datePart, time: format(new Date(), 'HH:mm') }));
      setCrashedGame(false);
      setSwitchHeroes(['', '']);
      setAimOpen(false);
      setAimStats(emptyStats([]));
      // Clear the carried-over match intent: the Hero Advisor map selector and
      // its dependent advisor reset so nothing lingers from the logged match.
      setMap('');
      // Back to the top of the page; the Map search is focused below.
      window.scrollTo({ top: 0, behavior: 'smooth' });
      // Flash the win/loss overlay on the logged mode's tile (the signal also
      // resets Map Voting), then refresh so its win rate rolls to the new value.
      setTimeout(() => notifyMatchLogged({ mode: loggedMode, win: loggedWin }), 550);
      setTimeout(() => {
        revalidateAll();
        revalidateRec();
      }, 1650);
      // Focus the (now reset) Map Voting search once the reset has landed, so
      // the next match's prep is one keystroke away. preventScroll keeps the
      // page at the top.
      setTimeout(() => {
        (document.getElementById('map-search') as HTMLInputElement | null)?.focus({ preventScroll: true });
      }, 700);
      setTimeout(() => setStatus('idle'), 2600);
    } catch {
      setSaveError(null);
      setStatus('error');
      setTimeout(() => setStatus('idle'), 3000);
    }
  }

  return (
    <div className="mt-6">
      {/* Capture (DeathLogger) and the buffer it fills live in the same card —
          one place for "log a death" and "what I've logged", rather than a
          corner FAB whose popover was too narrow to read at a glance mid-
          respawn. Two columns from lg up: logged history left, picker right,
          so a growing list never pushes the capture control down the screen
          mid-match. Below lg they stack, history first and picker last, which
          keeps that same "new deaths appear above the picker" reading. */}
      {isFieldEnabled('deaths') && !crashedGame && (
      <div id="notable-deaths" className="card mb-6 scroll-mt-24" data-inspect-id="logmatch-deaths-card">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-baseline gap-2 min-w-0">
            <h2 className="text-sm card-title">Deaths</h2>
            <span className="text-xs text-[var(--faint-2)]">log each death as it happens, one tap per death</span>
          </div>
          {deathBuffer.length > 0 && (
            <button
              type="button"
              onClick={clearDeathBuffer}
              data-inspect-id="logmatch-clear-all-deaths-button"
              className="text-xs text-[var(--faint)] hover:text-red-600 transition-colors"
            >
              Clear all
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
          <div data-inspect-id="logmatch-death-history-column">
          {deathBuffer.length === 0 ? null : (
            <div className="space-y-1.5" data-inspect-id="logmatch-death-buffer-list">
              {deathBuffer.map((d, i) => (
                <div key={i} className="flex items-center justify-between gap-2 py-2 px-3 chamfer-sm bg-ow-darker border border-ow-border">
                  <div>
                    <span className="text-xs text-[var(--faint-2)] mr-2 font-bold">{i + 1}</span>
                    <span className="text-sm text-[var(--ink)]">{d.killer}</span>
                    <span className="text-xs text-[var(--faint)] ml-2">{d.killer_role}</span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => toggleDeathUlt(i)}
                      data-inspect-id="logmatch-death-ult-toggle"
                      aria-label={d.ult ? 'Ult kill — tap to unmark' : 'Mark as ult kill'}
                      aria-pressed={d.ult}
                      className={`text-base leading-none transition-opacity ${d.ult ? 'opacity-100' : 'opacity-30 hover:opacity-70'}`}
                    >
                      ⚡
                    </button>
                    <button
                      type="button"
                      onClick={() => removeDeathFromBuffer(i)}
                      className="text-[var(--faint)] hover:text-red-500 transition-colors text-base leading-none px-1"
                      aria-label="Remove"
                    >
                      ×
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
          </div>

          <div data-inspect-id="logmatch-death-capture-column" className="lg:sticky lg:top-24">
            {registryField('deaths') && <RegistryField field={registryField('deaths')!} />}
          </div>
        </div>
      </div>
      )}

      <div id="match-details" className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="card" data-inspect-id="logmatch-match-details-card">
          <div className="grid grid-cols-3 gap-3 items-center mb-4">
            <div className="flex items-baseline gap-3 min-w-0">
              <h2 className="text-sm card-title">Match Details</h2>
            </div>
            <div className="col-span-2 grid grid-cols-3">
              {/* Game crashed: log the result only. The scoreboard resets on rejoin, so any
                  stats would cover just the tail of the match; this keeps the win/loss and
                  context and drops everything scoreboard-shaped. */}
              <button
                type="button"
                onClick={() => setCrashedGame(c => !c)}
                aria-pressed={crashedGame}
                title="The game crashed and the scoreboard reset: log the result only, with no hero or stats"
                data-inspect-id="logmatch-game-crashed-toggle"
                style={{ '--sel': '247 147 30' } as React.CSSProperties}
                className={`h-8 rounded-md rounded-r-none border px-3 text-xs font-semibold leading-tight transition-all ${
                  crashedGame ? 'is-selected text-ow-accent' : 'border-ow-border text-[var(--faint)] hover-sel hover:text-[var(--ink)]'
                }`}
              >
                {crashedGame ? <span className="lit-text">Game crashed</span> : 'Game crashed'}
              </button>
              <button
                type="button"
                onClick={() => {
                  if (deathBuffer.length > 0 && !window.confirm('Cancel this match? Hero, notes, map, feel, and the deaths tracked so far will all be cleared.')) return;
                  setForm(f => ({ ...f, hero: '', win: '', notes: '' }));
                  setCrashedGame(false);
                  setSwitchHeroes(['', '']);
                  setMap('');
                  setFeelByHero({});
                  setTeamRating(0);
                  setMatchQuality(null);
                  setResultDriver(null); setLeaverSide(null);
                  setScoreUs(''); setScoreThem('');
                  setAimOpen(false);
                  setAimStats(emptyStats([]));
                  clearDeathBuffer();
                  notifyMatchLogged();
                  // Back to the very top of the page, so the next match starts fresh.
                  // Map search keeps focus, without letting focus pull the scroll back down.
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                  (document.getElementById('map-search') as HTMLInputElement | null)?.focus({ preventScroll: true });
                }}
                disabled={!form.hero && !map && deathBuffer.length === 0 && !crashedGame}
                data-inspect-id="logmatch-cancel-match-button"
                className="h-8 rounded-none border border-l-0 border-ow-border px-3 text-xs font-semibold leading-tight text-[var(--faint)] transition-all hover:text-red-600 hover:border-red-600/50 disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:text-[var(--faint)] disabled:hover:border-ow-border"
              >
                Match Cancelled
              </button>
              <button
                type="button"
                onClick={resetAll}
                title="Clear the whole form and move this match's screenshots to _trash"
                data-inspect-id="logmatch-reset-all-button"
                className="h-8 rounded-md rounded-l-none border border-l-0 border-ow-border px-3 text-xs font-semibold leading-tight text-[var(--faint)] transition-all hover:text-red-600 hover:border-red-600/50"
              >
                Reset all
              </button>
            </div>
          </div>
          <form onSubmit={submit} className="space-y-4" data-inspect-id="logmatch-match-details-form">
            {/* The queue is chosen once, on the mode tiles at the top (game step
                0), and the Match Log does not re-ask it (design-language
                section 7). This line only says what will be recorded, in that
                queue's own wash; "change" scrolls back to the tiles. */}
            <div className="grid grid-cols-3 gap-3 items-center" data-inspect-id="logmatch-mode-toggle">
              {modeOn && (
              <div className="min-w-0">
              <button
                type="button"
                onClick={() => document.getElementById('sec-mode')?.scrollIntoView({ behavior: 'smooth' })}
                title="Change the queue on the mode tiles at the top"
                style={{ '--sel': QUEUE_MODE_SEL_RGB[queueMode] } as React.CSSProperties}
                className={`is-selected mode-fill border rounded-md h-8 w-full px-3 text-xs font-semibold leading-tight whitespace-nowrap focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ow-accent ${QUEUE_MODE_COLORS[queueMode].accent}`}
                data-inspect-id="logmatch-recording-as-chip"
              >
                <span className="lit-text lit-strong">{QUEUE_MODES.find(m => m.value === queueMode)?.label ?? queueMode}</span>
              </button>
              </div>
              )}
              <div className={`${modeOn ? 'col-span-2' : 'col-span-3'} grid grid-cols-3 min-w-0`}>
                <div className="col-span-2 min-w-0 flex"><ScoreboardLight live={live} onRead={readNow} reading={readingNow} /></div>
                <ScoreboardRecheck live={live} onRecheck={recheckShare} rechecking={rechecking} reading={readingNow} />
              </div>
            </div>

            <div className={`grid gap-3 ${crashedGame ? 'grid-cols-2' : 'grid-cols-3'}`}>
              <div>
                <label className="block text-xs text-[var(--muted)] mb-1.5">Date</label>
                <input
                  type="date"
                  value={form.date}
                  onChange={set('date')}
                  data-inspect-id="logmatch-date-input"
                  className="w-full field px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs text-[var(--muted)] mb-1.5">Time</label>
                <input
                  type="time"
                  value={form.time}
                  onChange={set('time')}
                  data-inspect-id="logmatch-time-input"
                  className="w-full field px-3 py-2 text-sm"
                />
              </div>
              {!crashedGame && (
              <div>
                <label className="block text-xs text-[var(--muted)] mb-1.5">Sensitivity</label>
                {/* Read-only — the in-game sens this match will actually be
                    logged at: the active stage-test's current value if one's
                    running for this hero (or the ad-hoc set), otherwise the
                    frozen fallback. Matches what matches.ts stamps server-side. */}
                <div data-inspect-id="logmatch-sensitivity-display" className="w-full field px-3 py-2 text-sm num-display text-[var(--ink)] whitespace-nowrap overflow-hidden">
                  {displaySens != null ? displaySens.toFixed(2) : '—'}
                </div>
              </div>
              )}
            </div>

            {crashedGame ? (
              <div className="flex items-center gap-2" data-inspect-id="logmatch-crashed-role-line">
                <span className="text-xs text-[var(--muted)]">Role</span>
                <span className={`pill ${ROLE_COLORS[testRole]}`}>{testRole}</span>
                <span className="text-xs text-[var(--faint-2)]">from Playing As. No hero or stats for a crashed game.</span>
              </div>
            ) : !heroOn ? (
              form.hero ? null : (
                <div className="text-xs text-[var(--faint)] italic" data-inspect-id="logmatch-hero-hidden-hint">Pick a hero in Select Your Hero above to log a result.</div>
              )
            ) : (
            <div>
              <label className="block text-xs text-[var(--muted)] mb-1.5">
                Hero <span className="text-[var(--faint-2)]">— 2nd/3rd only if you switched mid-match</span>
                {heroMis && (
                  <span className="ml-2 text-xs text-amber-500" title={heroMisTitle} data-inspect-id="logmatch-hero-mismatch-marker">
                    Scoreboard: {heroMis.board.map(b => `${b.hero} ${Math.round(b.percent)}%`).join(', ')}
                  </span>
                )}
              </label>
              {/* Three columns: 1st is the match's starting hero (pre-filled
                  from the Pre-Match picker above), 2nd/3rd are optional
                  switches made mid-match. The match's result attaches to
                  every hero filled in, not just the first. */}
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <select
                    value={form.hero}
                    onChange={set('hero')}
                    data-inspect-id="logmatch-hero-select"
                    className={`w-full field px-2 py-2 text-sm${ringFor(form.hero)}`}
                  >
                    <option value="">— 1st hero —</option>
                    {focusHold && (
                      <optgroup label="Hero focus roster">
                        {rosterList.map(([h]) => {
                          const heroSens = displaySensForHero(h);
                          return (
                            <option key={h} value={h} className="uppercase">
                              {withHeroCount(h, heroCounts)}{heroSens != null && ` @ ${heroSens.toFixed(2)}`}
                            </option>
                          );
                        })}
                      </optgroup>
                    )}
                    {(['DPS', 'Tank', 'Support'] as const).map(role => (
                      <optgroup key={role} label={focusHold ? `${role} · off-roster` : role}>
                        {HERO_TEST_LIST.filter(([h, r]) => r === role && !(focusHold && rosterHeroes.has(h))).map(([h]) => {
                          const heroSens = displaySensForHero(h);
                          return (
                            <option key={h} value={h} className="uppercase" style={focusHold ? { color: 'var(--faint-2)' } : undefined}>
                              {withDfBadge(withHeroCount(h, heroCounts), dfMap, h)}{heroSens != null && ` @ ${heroSens.toFixed(2)}`}{focusHold && ' (off-roster)'}
                            </option>
                          );
                        })}
                      </optgroup>
                    ))}
                  </select>
                  {offRosterPicked && (
                    <label className="flex items-center gap-1.5 mt-1.5 text-xs text-amber-500 cursor-pointer" data-inspect-id="logmatch-off-roster-confirm">
                      <input type="checkbox" checked={offRosterOk} onChange={e => setOffRosterOk(e.target.checked)} />
                      Off-roster hero. Tick to confirm and count it on the trial card.
                    </label>
                  )}
                  {heroRole && <span data-inspect-id="logmatch-hero-role-badge" className={`pill mt-1.5 ${ROLE_COLORS[heroRole]}`}>{heroRole}</span>}
                </div>
                {([0, 1] as const).map(i => {
                  const h = switchHeroes[i];
                  const r = h ? HEROES[h] : '';
                  return (
                    <div key={i}>
                      <select
                        value={h}
                        onChange={setSwitchHero(i)}
                        data-inspect-id={`logmatch-hero-switch-select-${i + 2}`}
                        className={`w-full field px-2 py-2 text-sm${ringFor(h)}`}
                      >
                        <option value="">— {i === 0 ? '2nd' : '3rd'} hero —</option>
                        {(['DPS', 'Tank', 'Support'] as const).map(role => (
                          <optgroup key={role} label={role}>
                            {switchOptionsFor(i).filter(([, rl]) => rl === role).map(([hh]) => {
                              const heroSens = displaySensForHero(hh);
                              return (
                                <option key={hh} value={hh} className="uppercase">
                                  {withDfBadge(withHeroCount(hh, heroCounts), dfMap, hh)}{heroSens != null && ` @ ${heroSens.toFixed(2)}`}
                                </option>
                              );
                            })}
                          </optgroup>
                        ))}
                      </select>
                      {r && <span data-inspect-id={`logmatch-hero-switch-role-badge-${i + 2}`} className={`pill mt-1.5 ${ROLE_COLORS[r]}`}>{r}</span>}
                    </div>
                  );
                })}
              </div>
            </div>
            )}

            {(mapOn || !map) && (
            <div>
              <label className="block text-xs text-[var(--muted)] mb-1.5">Map</label>
              {map ? (
                <div className="flex items-center gap-2">
                  <span className="text-2xl font-bold map-name text-[var(--ink)]">{withMapCount(map, mapCounts)}</span>
                  {mapType && <span data-inspect-id="logmatch-map-type-badge" className={`pill ${TYPE_COLORS[mapType] ?? ''}`}>{mapType}</span>}
                </div>
              ) : (
                <div data-inspect-id="logmatch-map-display" className="text-xs text-[var(--faint)] italic">Pick a map in the Pre-Match section above to log a result.</div>
              )}
            </div>
            )}

            <div>
              <label data-inspect-id="logmatch-result-toggle" className="block text-xs text-[var(--muted)] mb-1.5">Result</label>
              {/* Two plain buttons in the app's shared selected style. The
                  sliding fill and the animated chevron insignia that used to
                  live here are retired: the chevrons also collided by name with
                  the new .is-selected class, so the SVG was picking up a border
                  and a gradient meant for buttons. Win keeps teal, Loss keeps
                  pink; --sel carries the hue, .is-selected the treatment. */}
              <div className="grid grid-cols-2 gap-2" data-inspect-id="logmatch-result-buttons">
                {/* Light theme needs the dark end of each ramp: teal-300 on the
                    pale selected fill measures 1.35:1, pink-300 1.61:1 — both
                    invisible. The 700s measure 5.00:1 and 5.36:1. */}
                {[{ v: '1', label: 'Win',  sel: '45 212 191',  text: 'text-teal-700 dark:text-teal-300' },
                  { v: '0', label: 'Loss', sel: '244 114 182', text: 'text-pink-700 dark:text-pink-300' }].map(({ v, label, sel, text }) => {
                  const selected = form.win === v;
                  return (
                    <button
                      key={v}
                      type="button"
                      onClick={() => setForm(f => ({ ...f, win: f.win === v ? '' : v as '0' | '1' }))}
                      aria-pressed={selected}
                      data-inspect-id="logmatch-result-option"
                      style={{ '--sel': sel } as React.CSSProperties}
                      className={`h-[3.25rem] rounded-md border-2 font-display italic font-black text-xl uppercase tracking-wider transition-all ${
                        selected
                          ? `is-selected ${text}`
                          : 'border-ow-border text-[var(--faint)] hover-sel hover:text-[var(--ink)]'
                      }`}
                    >
                      {selected ? <span className="lit-text pr-1">{label}</span> : label}
                    </button>
                  );
                })}
              </div>
              {/* Leaver, moved 2026-09-24 from a square button beside Loss to a
                  sliver strip directly under the Win/Loss row — almost an
                  underline under it, because which team's leaver it was now
                  matters more than the old yes/no did and needed room for a
                  second choice without growing back into a full-size control.
                  Tap the selected side again to clear, same grammar as Match
                  quality / Result driver above. Each bar takes a muted Win/Loss
                  hue (see LeaverSliver's SIDE_HUES). Extracted into LeaverSliver the same
                  day MatchEditDrawer needed the identical control. */}
              {leaverOn && (
              <LeaverSliver
                value={leaverSide}
                onToggle={side => setLeaverSide(prev => (prev === side ? null : side))}
                dataInspectPrefix="logmatch-leaver-side"
              />
              )}
              {!crashedGame && (
                <div className="mt-2">
                  <ScoreInputs us={scoreUs} them={scoreThem} onChange={(u, t) => { setScoreUs(u); setScoreThem(t); }} dataInspectPrefix="logmatch" />
                </div>
              )}
            </div>

            {isFieldEnabled('notes') && (
              <div>
                <label className="block text-xs text-[var(--muted)] mb-1.5">Main Perceived Factors</label>
                <RegistryField
                  field={registryField('notes')!}
                  value={form.notes}
                  onChange={(v) => setForm(f => ({ ...f, notes: v as string }))}
                  placeholder="fatigue, warmup, just switched stage…"
                />
              </div>
            )}

            {isFieldEnabled('feel') && !crashedGame && (
            <div className="space-y-3" data-inspect-id="logmatch-feel-sliders">
              {playedHeroes.map(h => {
                const heroSens = displaySensForHero(h);
                const answered = feelAnswered(h);
                return (
                  <div key={h}>
                    <label className="block text-xs text-[var(--muted)] mb-1.5 flex items-baseline justify-between gap-2">
                      <span>
                        Feel <span className="text-[var(--ink)] font-bold">— {h}{heroSens != null ? ` @ ${heroSens.toFixed(2)}` : ''}</span>
                        <span className="text-[var(--faint-2)]"> — floaty is too slow, snappy is right, jittery is too fast</span>
                      </span>
                      {!answered && <span className="text-[10px] font-bold text-ow-accent shrink-0">required</span>}
                    </label>
                    <RegistryField
                      field={registryField('feel')!}
                      value={feelValueFor(h)}
                      onChange={(v) => setFeelFor(h, v as number | null)}
                      ariaLabel={`Feel — floaty, snappy or jittery — ${h}`}
                      dataInspectId="logmatch-feel-slider"
                    />
                    {!answered && <p className="text-[10px] text-[var(--faint-2)] mt-0.5">Not answered yet. Left alone, this match records no feel for {h} rather than a silent 50.</p>}
                  </div>
                );
              })}
            </div>
            )}

            {isFieldEnabled('team_rating') && !crashedGame && (
              <div>
                <label className="block text-xs text-[var(--muted)] mb-1.5">Team <span className="text-[var(--faint-2)]">— how was the team this match?</span></label>
                <RegistryField field={registryField('team_rating')!} value={teamRating} onChange={(v) => setTeamRating(v as number)} />
              </div>
            )}

            {!crashedGame && (
            <div className="grid grid-cols-2 gap-3">
              {isFieldEnabled('match_quality') && (
                <div>
                  <label className="block text-xs text-[var(--muted)] mb-1.5">Match quality</label>
                  <RegistryField
                    field={registryField('match_quality')!}
                    value={matchQuality}
                    onChange={(v) => setMatchQuality(v as typeof matchQuality)}
                    dataInspectId="logmatch-match-quality"
                  />
                </div>
              )}
              {isFieldEnabled('result_driver') && (
                <div>
                  <label className="block text-xs text-[var(--muted)] mb-1.5">Result driver</label>
                  <RegistryField
                    field={registryField('result_driver')!}
                    value={resultDriver}
                    onChange={(v) => setResultDriver(v as typeof resultDriver)}
                    dataInspectId="logmatch-result-driver"
                  />
                </div>
              )}
            </div>
            )}

            {/* Rank outcome — required, like hero and result.
                A match that moved the ladder and one that did not are
                different facts. Leaving it unanswered used to record "no
                change" silently, which is how a derank goes missing.
                The badge is the live server rank, so pressing a button here
                moves the Pre-Match badge too: rank is one row in
                player_ranks, not a copy per page. Hidden on quickplay. */}
            {!isQP && !isPlacement && isFieldEnabled('player_rank') && (
              <RegistryField
                field={registryField('player_rank')!}
                value={{ playerRank: pageRank ? pageRank.end : playerRank, rankAtLastLog: pageRank ? pageRank.start : rankAtLastLog, rankOutcome: pageRank ? pageRank.outcome : rankOutcome, win: form.win, account, testRole: ladder } as RankOutcomeValue}
                onChange={(v) => {
                  const { rankOutcome: ro, playerRank: pr } = v as RankOutcomeChange;
                  setRankOutcome(ro);
                                if (pr != null) setPlayerRank(pr);
                }}
              />
            )}

            {showAimFold && (
              <div className="chamfer-sm border border-ow-border bg-ow-darker" data-inspect-id="logmatch-aim-stats-fold">
                <button
                  type="button"
                  onClick={() => setAimOpen(o => !o)}
                  aria-expanded={aimOpen}
                  data-inspect-id="logmatch-aim-stats-toggle"
                  className="w-full flex items-baseline justify-between gap-2 px-3 py-2 text-left"
                >
                  <span className="text-xs text-[var(--ink)] font-semibold">Add aim stats now <span className="text-[var(--faint-2)] font-normal">(optional)</span></span>
                  <span className="text-[10px] text-[var(--faint-2)] shrink-0">{aimOpen ? 'hide' : 'skip = awaiting stats'}</span>
                </button>
                {aimOpen && (
                  <div className="border-t border-ow-border px-3 py-3 space-y-4" data-inspect-id="logmatch-aim-stats-body">
                    <StatFields
                      idPrefix="logmatch-aim"
                      s={aimStats}
                      upd={(k, v) => setAimStats(st => ({ ...st, [k]: v }))}
                      updHeroAcc={(i, k, v) => setAimStats(st => ({ ...st, heroAcc: st.heroAcc.map((h, hi) => hi === i ? { ...h, [k]: v } : h) }))}
                      showHealing={aimHasSupport}
                      heroSens={Object.fromEntries(playedHeroes.map(h => [h, String(displaySensForHero(h) ?? '')]))}
                      tileMenus={tileMenus}
                      onPickTile={pickTile}
                    />
                    {aimIncomplete && (
                      <p data-inspect-id="logmatch-aim-stats-hint" className="text-[10px] text-ow-accent">
                        Needs a duration for every hero and the first hero's accuracy. Clear the fields to send this match to Awaiting Stats instead.
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}

            <button
              type="submit"
              disabled={!valid || status === 'saving'}
              data-inspect-id="logmatch-log-match-button"
              className="btn-primary w-full py-2.5 text-sm"
            >
              {status === 'saving' ? 'Saving…' : status === 'success' ? '✓ Saved' : crashedGame ? 'Log Crashed Match' : 'Log Match'}
            </button>
            {status === 'error' && <p data-inspect-id="logmatch-save-error-banner" className="text-red-600 text-xs text-center">{saveError ? `Not saved: ${saveError}` : 'Failed to save — is the server running?'}</p>}
          </form>
        </div>

        <div className="card" data-inspect-id="logmatch-todays-matches-card">
          <div className="flex items-baseline justify-between gap-3 mb-4">
            <h2 className="text-sm card-title">Today's Matches</h2>
            {recent.length > 0 && (() => {
              const wins = recent.filter(r => r.win === 1).length;
              let run = 0;
              while (run < recent.length && recent[run].win === recent[0].win) run++;
              return (
                <span className="text-xs text-[var(--faint)]" data-inspect-id="logmatch-todays-matches-summary">
                  <b className="font-bold text-[var(--ink)]">{wins}W–{recent.length - wins}L</b>
                  {run >= 2 && <> · <b className={`font-bold ${recent[0].win === 1 ? 'text-emerald-500' : 'text-red-500'}`}>{recent[0].win === 1 ? 'W' : 'L'}{run}</b> streak</>}
                </span>
              );
            })()}
          </div>
          {recent.length > 0 ? (
            <div className="space-y-2" data-inspect-id="logmatch-recently-logged-list">
              {recent.map(r => {
                const expanded = expandedId === r.id;
                const c = QUEUE_MODE_COLORS[r.queue_mode];
                return (
                  <div
                    key={r.id}
                    data-inspect-id="logmatch-todays-matches-card-row"
                    className={`relative overflow-hidden chamfer transition-all ${expanded ? `${c.accent} ring-1 ring-inset ring-ow-accent/50` : ''}`}
                  >
                    {/* Header block gets its own relative/overflow-hidden box so the
                        absolutely-positioned watermark stays clipped to the collapsed
                        row instead of re-centering on the whole card once the form
                        expands below — same fix as the Awaiting Stats card on the Sens
                        page. */}
                    <div
                      onClick={() => setExpandedId(expanded ? null : r.id)}
                      className={`relative overflow-hidden flex items-center gap-3 min-h-16 py-2.5 px-3 cursor-pointer transition-colors hover:brightness-110 ${MODE_WASH_CLASS[r.queue_mode]}`}
                    >
                      {/* Oversized W/L result watermark + right-aligned map name — same
                          treatment as the Logged Today card on the Sens page. Queue mode
                          is signaled by this row's background wash (c.card above) instead
                          of a second big watermark glyph competing with this one. */}
                      <span
                        aria-hidden="true"
                        data-inspect-id="logmatch-todays-matches-result-watermark"
                        className={`pointer-events-none select-none absolute top-7 -translate-y-1/2 right-0 text-[7rem] font-display font-black italic leading-none tracking-[-0.07em] whitespace-nowrap opacity-15 ${r.win ? 'translate-x-[20%] text-emerald-500' : 'translate-x-[-15%] text-red-500'}`}
                      >
                        {r.win ? 'W' : 'L'}
                      </span>
                      <div className="relative z-10 flex-1 min-w-0">
                        {(() => {
                          const extra = extraHeroesByMatch[r.id] ?? [];
                          return (
                            <div className="flex items-stretch h-6 min-w-0" title={extra.length > 0 ? extra.map(h => h.hero).join(', ') : undefined}>
                              <span
                                className={`pill hero-name border-2 relative z-10 h-full box-border shadow-[3px_3px_0_rgba(0,0,0,0.7)] w-24 justify-center truncate ${
                                  r.crashed ? 'border-ow-border bg-ow-darker text-[var(--muted)]' : `text-white ${ROLE_PILL_CLASS[HEROES[r.hero]] ?? ROLE_PILL_CLASS.Support}`
                                }`}
                                title={r.crashed ? 'Game crashed: result only, no hero or stats' : undefined}
                              >
                                {r.crashed ? 'Crashed' : r.hero}
                              </span>
                              {/* Hidden mid-match switch heroes rendered as the actual right-edge
                                  slice of a pill (real chamfered corner, not an invented rectangle)
                                  peeking out from behind the primary tag — same treatment as the
                                  Logged Today card on the Sens page. */}
                              {extra.map((h, i) => (
                                <span key={h.hero} aria-hidden="true" className="relative w-3 h-full overflow-hidden ml-px" style={{ zIndex: 5 - i }}>
                                  <span
                                    className={`pill hero-name absolute inset-y-0 right-0 border-2 shadow-[3px_3px_0_rgba(0,0,0,0.7)] ${
                                      (ROLE_PILL_CLASS_DARK[h.role] ?? ROLE_PILL_CLASS_DARK.Support)[i]
                                    }`}
                                    style={{ width: '3.5rem' }}
                                  />
                                </span>
                              ))}
                            </div>
                          );
                        })()}
                        {/* Last 5 matches on this hero, including this one (heroHistoryByMatch,
                            fetched from /api/matches/:id/hero-history) — each a win/loss-colored
                            dash instead of this row's own timestamp/sens, since those already show
                            once the row is expanded. */}
                        <div className="flex items-center gap-1 mt-2 w-24" data-inspect-id="logmatch-todays-matches-hero-history">
                          {(() => {
                            const hist = [...(heroHistoryByMatch[r.id] ?? [])].reverse();
                            return hist.map((h, i) => (
                              <span
                                key={i}
                                style={i === hist.length - 1 ? OLDEST_DASH_FADE_STYLE : undefined}
                                className={`flex-1 h-[3px] rounded-full ${h.win ? 'bg-emerald-500' : 'bg-red-500'}`}
                                title={`${h.win ? 'Win' : 'Loss'} · ${MODE_COMPACT[h.queue_mode]?.top ?? h.queue_mode} ${MODE_COMPACT[h.queue_mode]?.bot ?? ''}`.trim()}
                              />
                            ));
                          })()}
                        </div>
                      </div>
                      {/* Fixed to the card, not the hero column's flow — anchored by absolute
                          left/right offsets (padding + hero pill width on the left, padding +
                          map column width on the right) so it holds its position regardless of
                          how wide the hero column's mid-match-switch peek slices make it. */}
                      <div
                        className="absolute inset-y-0 left-[6.75rem] right-[8.625rem] z-10 flex flex-col items-center justify-center gap-0.5 text-center pointer-events-none"
                        data-inspect-id="logmatch-todays-matches-time-sens"
                      >
                        <span className="text-xs text-[var(--faint)]">{r.time ? format(new Date(r.time), 'MMM d, h:mm a') : today}</span>
                        <span className="text-xs text-[var(--faint)]">{r.crashed ? 'result only' : r.stage_index != null ? <>stage <b className="font-bold">{r.stage_index}</b> · sens <b className="font-bold">{r.sens}</b></> : r.sens != null ? <>sens <b className="font-bold">{r.sens}</b></> : 'no sens'}</span>
                      </div>
                      <div className="relative z-10 flex flex-col items-end shrink-0 self-center mr-1.5 w-[7.5rem]">
                        <span className="text-xs map-name text-[var(--ink)] text-right leading-tight whitespace-normal break-words">{r.map}</span>
                        {/* Last 5 matches on this map, including this one (mapHistoryByMatch,
                            fetched from /api/matches/:id/map-history) — same win/loss-colored
                            dash treatment as the hero history strip above. */}
                        <div className="flex items-center gap-1 mt-2 w-24" data-inspect-id="logmatch-todays-matches-map-history">
                          {(() => {
                            const hist = [...(mapHistoryByMatch[r.id] ?? [])].reverse();
                            return hist.map((h, i) => (
                              <span
                                key={i}
                                style={i === hist.length - 1 ? OLDEST_DASH_FADE_STYLE : undefined}
                                className={`flex-1 h-[3px] rounded-full ${h.win ? 'bg-emerald-500' : 'bg-red-500'}`}
                                title={`${h.win ? 'Win' : 'Loss'} · ${MODE_COMPACT[h.queue_mode]?.top ?? h.queue_mode} ${MODE_COMPACT[h.queue_mode]?.bot ?? ''}`.trim()}
                              />
                            ));
                          })()}
                        </div>
                      </div>
                    </div>
                    {expanded && (
                      <div className={`border-t border-ow-border px-3 py-3 ${c.card}`} data-inspect-id="logmatch-inline-edit-form">
                        <TodayMatchEditForm
                          key={r.id}
                          match={r}
                          heroCounts={heroCounts}
                          mapCounts={mapCounts}
                          onDone={() => { setExpandedId(null); setHeroesTick(t => t + 1); }}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <EmptyState
              dataInspectId="logmatch-nothing-logged-empty-state"
              icon="✎"
              title="Nothing logged today"
              hint="Today's matches show here with each map's recent record, and reset when the day rolls over."
            />
          )}
        </div>
      </div>
    </div>
  );
}
