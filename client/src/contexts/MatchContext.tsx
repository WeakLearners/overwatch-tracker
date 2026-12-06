import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, ReactNode } from 'react';
import { MAPS, QUEUE_MODES, QueueMode, PlayRole, isOpenQueue, RANK_MIN, RANK_MAX, clampRank, Account, ACCOUNTS, DEFAULT_ACCOUNT, isAccount } from '../types';

// rec/recLoading/recError (the advisor fetch) moved to AdvisorContext.tsx,
// 2026-09-26 — see that file's header comment for why.

const QUEUE_MODE_KEY = 'ow-last-queue-mode';
// Role Pick's chosen role — lifted here (from a Prematch-local state) so both
// Prematch (the toggle + recommendation) and Log Match (the hero-dropdown
// role filter) read the same value instead of drifting independently.
const TEST_ROLE_KEY = 'ow-test-role';
// Last sensitivity used, carried across matches so it only changes when Sean
// deliberately changes it (the crux of the sens study). Shared here because the
// input lives in the Pre-Match row while the log form reads it on submit.
const SENS_KEY = 'ow-last-sens';
// The map picked for the match in progress. Kept across a page refresh; cleared
// only when the match is logged or cancelled (both call setMap('')).
const MATCH_MAP_KEY = 'ow-match-map';
// deathBuffer (and its localStorage key) moved to DeathBufferContext.tsx,
// 2026-09-26 — see that file's header comment for why.

// Competitive rank. Sean's own rank changes only when he ranks up, so it
// persists like sens does. The LOBBY range is different: it is a reading taken
// off the scoreboard at the start of one specific match, and it is only
// visible there — by the time the match ends and gets logged, the scoreboard
// is gone. So it is captured in Pre-Match and has to survive the match itself,
// including a page reload mid-game, which is why it lives in localStorage and
// not in component state.
//
// It also survives the log. The bar used to be wiped on submit, on Reset and
// on Match Cancelled, which meant re-placing it from scratch before every
// game. Consecutive matches are nearly always the same lobby, so that was
// re-entering an unchanged reading. It now holds until Sean moves it or
// presses the slider's own "clear".
//
// Both are stored PER ACCOUNT. Sean plays four, each sitting at its own rank,
// so one shared value would follow him onto an account it does not describe —
// and the lobby track is drawn around whatever rank is current, so a wrong
// rank quietly produces a wrong track. The legacy single-key values are
// adopted once, by the default account, so nothing is lost on first load.
const RANK_KEY = 'ow-player-rank';
const LOBBY_KEY = 'ow-lobby-range';
const ACCOUNT_KEY = 'ow-account';

// Rank is keyed by account AND role — eight slots, not four. Overwatch ranks
// each role separately, so "Sean's rank" is not a thing that exists; only
// "Linx's support rank" is. The lobby range follows the same key because a
// lobby is something you are in on one account in one role, and the track it
// sits on is drawn around that pairing's rank.
// 'Open' is the one combined ladder per account in Open Queue (6v6): it has no
// roles, so it is its own slot beside the role ones. Role-queue slots are
// never touched while Open is selected.
type RankRole = 'Tank' | 'DPS' | 'Support' | 'Open';
// Quickplay has no ladder; the role slot it returns is only a placeholder that nothing reads (the rank drum hides on QP).
const ladderFor = (q: QueueMode, r: PlayRole): RankRole => (q === 'comp_open' ? 'Open' : r);
// The two ladders Sean actually plays. Listed so the one-time seed below can
// walk every account/role slot the browser might still be holding a rank for.
const RANK_ROLES: readonly PlayRole[] = ['DPS', 'Support', 'Tank'];
const rankKeyFor = (a: Account, r: RankRole) => `${RANK_KEY}:${a}:${r}`;
const lobbyKeyFor = (a: Account, r: RankRole) => `${LOBBY_KEY}:${a}:${r}`;

// The rank the LAST logged match on this ladder ended at. It becomes the next
// match's player_rank_start, so a row can say "went in at Gold 1, came out at
// Gold 2" on its own instead of the chart inferring it by comparing two rows.
// Per account+role, same as the rank drum, because each ladder moves alone.
const PLACEMENT_KEY = 'ow-placement';
const placementKeyFor = (a: Account, r: RankRole) => `${PLACEMENT_KEY}:${a}:${r}`;
function readPlacement(a: Account, r: RankRole): boolean {
  try { return localStorage.getItem(placementKeyFor(a, r)) === '1'; } catch { return false; }
}
const RANK_AT_LAST_LOG_KEY = 'ow-rank-at-last-log';
const rankAtLastLogKeyFor = (a: Account, r: RankRole) => `${RANK_AT_LAST_LOG_KEY}:${a}:${r}`;

// One-time move of everything that came before the per-role split. The value
// stored back when there was a single rank is Linx's support rank — Sean said
// so directly on 2026-09-19 — so it is written there rather than to whichever
// slot happens to be selected first. Runs once and leaves a marker; without
// the marker it would re-run after Sean legitimately cleared that slot and
// silently put the old rank back.
const MIGRATED_KEY = 'ow-rank-migrated-to-role-slots';
function migrateLegacyRank() {
  try {
    if (localStorage.getItem(MIGRATED_KEY)) return;
    const legacyRank =
      localStorage.getItem(`${RANK_KEY}:Linx`) ?? localStorage.getItem(RANK_KEY);
    const legacyLobby =
      localStorage.getItem(`${LOBBY_KEY}:Linx`) ?? localStorage.getItem(LOBBY_KEY);
    if (legacyRank && !localStorage.getItem(rankKeyFor('Linx', 'Support'))) {
      localStorage.setItem(rankKeyFor('Linx', 'Support'), legacyRank);
    }
    if (legacyLobby && !localStorage.getItem(lobbyKeyFor('Linx', 'Support'))) {
      localStorage.setItem(lobbyKeyFor('Linx', 'Support'), legacyLobby);
    }
    localStorage.setItem(MIGRATED_KEY, '1');
  } catch { /* ignore */ }
}
migrateLegacyRank();

function readRankAtLastLog(a: Account, r: RankRole): number | null {
  try {
    const v = Number(localStorage.getItem(rankAtLastLogKeyFor(a, r)));
    if (v >= RANK_MIN && v <= RANK_MAX) return v;
    // No entry yet. This key is newer than the rank drum, so on every ladder
    // Sean has already been playing it is simply missing, and reading null
    // would make the next match record no starting rank — the one match he
    // wants marked. The drum is where the ladder stands right now, which is
    // exactly where the next match starts, so fall back to it. Only ever a
    // read: the key gets written for real when a match is logged.
    return readRank(a, r);
  } catch { return null; }
}

function readRank(a: Account, r: RankRole): number | null {
  try {
    const v = Number(localStorage.getItem(rankKeyFor(a, r)));
    return v >= RANK_MIN && v <= RANK_MAX ? v : null;
  } catch { return null; }
}
function readLobby(a: Account, r: RankRole): { low: number; high: number } | null {
  try {
    const v = JSON.parse(localStorage.getItem(lobbyKeyFor(a, r)) ?? 'null');
    if (v && typeof v.low === 'number' && typeof v.high === 'number') return v;
    return null;
  } catch { return null; }
}

// The shared "current match" intent for the single-page Dashboard: one queue
// mode, one selected map, one advisor recommendation, consumed by both the
// Pre-Match and Log Match sections. `pendingHeroes` lets the Pre-Match hero
// picker pre-fill the Log Match form's hero slots (in click order) without a
// page navigation — index 0 is the starting hero, 1/2 are mid-match switches,
// mirroring Log Match's own form.hero + switchHeroes[2] shape exactly (was a
// single `pendingHero: string | null` before Select Your Hero supported
// ordered multi-hero picks).
interface MatchContextValue {
  queueMode: QueueMode;
  setQueueMode: (q: QueueMode) => void;
  map: string;
  setMap: (m: string) => void;
  mapType: string;
  // In-game sensitivity for the next logged match (kept as the raw input string).
  sens: string;
  setSens: (s: string) => void;
  // Role Pick's chosen role (DPS/Support) — set in Prematch's Role Pick
  // toggle, read there for the map+hero recommendation and in Log Match to
  // scope the hero dropdowns to heroes being tested in that role.
  testRole: PlayRole;
  setTestRole: (r: PlayRole) => void;
  /** OW-0019: the modes and roles the player chose (from Settings). A pick or an automatic follow outside them is ignored. */
  setAllowedPlay: (modes: readonly QueueMode[], roles: readonly PlayRole[]) => void;
  // Competitive rank, on the 1-45 division ladder (see RANK_TIERS in types).
  // Entered in Pre-Match before the match starts, read by Log Match on submit.
  // Same shape as sens: the input and the consumer are in different sections.
  /**
   * Which of Sean's four accounts is in play. Rank and lobby range are stored
   * per account AND per role — eight slots — because Overwatch ranks each role
   * separately. Changing either one reloads the drum and the lobby track.
   */
  account: Account;
  setAccount: (a: Account) => void;
  playerRank: number | null;
  /** Rank the last logged match on this ladder ended at — the next match's start rank. */
  rankAtLastLog: number | null;
  commitRankAtLastLog: (r: number | null) => void;
  /** Re-read /api/ranks (the one source of truth) into the drum; resolves with the map, or null when offline. */
  refreshRanks: () => Promise<Record<string, number> | null>;
  /** After a Today's Matches rank-outcome fix: mirror what the server moved
   *  (live rank and/or the ladder's latest end rank) for any account+role. */
  applyRankFix: (a: Account, r: RankRole, rank: number | null, latestEnd: number | null) => void;
  setPlayerRank: (r: number | null) => void;
  /** Which rank slot is live per account: a role, or 'Open' in Open Queue. */
  ladder: 'Tank' | 'DPS' | 'Support' | 'Open';
  /** This ladder is in placements: the game shows no rank or lobby range, so
   *  matches log none (and are flagged) instead of a stale last-season rank. */
  placement: boolean;
  setPlacement: (on: boolean) => void;
  lobbyLow: number | null;
  lobbyHigh: number | null;
  /** Set both ends at once — what the lobby range slider writes. */
  setLobbyRange: (low: number, high: number) => void;
  /** Fill both ends at +/-n around Sean's own rank. */
  applyLobbySpread: (n: number) => void;
  /** Move one end by d divisions, never past the other end. */
  nudgeLobby: (end: 'low' | 'high', d: number) => void;
  clearLobbyRange: () => void;
  // rec/recLoading/recError + refreshRec/revalidateRec moved to
  // AdvisorContext (useAdvisor() for the state, plain imports for the two
  // functions) — see that file's header comment for why.
  pendingHeroes: string[] | null;
  setPendingHeroes: (h: string[] | null) => void;
  // The heroes currently in the Log Match form's three slots, in slot order.
  // Owned by the log form (it publishes them); Pre-Match only reads them to
  // highlight its picker rows, so there is one copy of the pick order.
  pickedHeroes: string[];
  setPickedHeroes: (h: string[]) => void;
  // The up-to-3 maps offered on the vote screen (the Map card's chips). Empty
  // means none picked. Written by Pre-Match's Map card. The Pre-Match map
  // dropdown narrows itself from its own local copy; the Log Match form shows
  // the map read-only and no longer reads this.
  mapCandidates: string[];
  setMapCandidates: (m: string[]) => void;
  // Bumped each time a match is logged, so sections can reset (e.g. Map Voting).
  matchLoggedSignal: number;
  // The most recent logged result, used to play the win/loss flash on the
  // matching mode tile. `seq` rises each log so a repeat result re-triggers.
  lastLog: { mode: QueueMode; win: boolean; seq: number } | null;
  notifyMatchLogged: (info?: { mode: QueueMode; win: boolean }) => void;
  // deathBuffer + its mutators moved to DeathBufferContext (useDeathBuffer()),
  // 2026-09-26 — a death tap no longer needs to re-render this context's
  // other consumers (Dashboard, Prematch).
}

const MatchContext = createContext<MatchContextValue | null>(null);

export function MatchProvider({ children }: { children: ReactNode }) {
  const [queueMode, setQueueModeState] = useState<QueueMode>(() => {
    const saved = localStorage.getItem(QUEUE_MODE_KEY) as QueueMode | null;
    return saved && QUEUE_MODES.some(q => q.value === saved) ? saved : 'comp_role';
  });
  useEffect(() => {
    localStorage.setItem(QUEUE_MODE_KEY, queueMode);
  }, [queueMode]);

  const [map, setMap] = useState(() => {
    try { return localStorage.getItem(MATCH_MAP_KEY) ?? ''; } catch { return ''; }
  });
  useEffect(() => {
    try { if (map) localStorage.setItem(MATCH_MAP_KEY, map); else localStorage.removeItem(MATCH_MAP_KEY); } catch { /* ignore */ }
  }, [map]);
  const [sens, setSens] = useState<string>(() => {
    try { return localStorage.getItem(SENS_KEY) ?? '2.5'; } catch { return '2.5'; }
  });
  useEffect(() => { if (sens) localStorage.setItem(SENS_KEY, sens); }, [sens]);
  const [testRole, setTestRoleState] = useState<PlayRole>(() => {
    try { const v = localStorage.getItem(TEST_ROLE_KEY); return v === 'Support' || v === 'Tank' ? v : 'DPS'; } catch { return 'DPS'; }
  });
  useEffect(() => {
    try { localStorage.setItem(TEST_ROLE_KEY, testRole); } catch { /* ignore */ }
  }, [testRole]);
  const [account, setAccountState] = useState<Account>(() => {
    try {
      const v = localStorage.getItem(ACCOUNT_KEY);
      return isAccount(v) ? v : DEFAULT_ACCOUNT;
    } catch { return DEFAULT_ACCOUNT; }
  });

  // Rank is server-backed as of 2026-09-20. Two surfaces now change it — the
  // Pre-Match drum and the log page's promote/demote row — and a value living
  // in one browser's localStorage would give each of them a private copy. The
  // badge would then disagree with the rank being written onto a match.
  //
  // localStorage is still read, but only as a seed: on first load, any slot
  // the server does not know about is pushed up from whatever the browser was
  // holding. It is still written too, so the drum renders instantly on reload
  // instead of flashing empty while the fetch lands.
  const ladder: RankRole = ladderFor(queueMode, testRole);
  const [rankMap, setRankMap] = useState<Record<string, number> | null>(null);
  const rankSlotKey = useCallback((a: Account, r: RankRole) => `${a}|${r}`, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/ranks');
        if (!res.ok) return;
        const server: Record<string, number> = await res.json();
        // Seed anything the server has never been told about.
        for (const a of ACCOUNTS) {
          for (const r of RANK_ROLES) {
            const key = `${a}|${r}`;
            if (server[key] != null) continue;
            const local = readRank(a, r);
            if (local == null) continue;
            await fetch('/api/ranks', {
              method: 'PUT', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ account: a, role: r, rank: local }),
            });
            server[key] = local;
          }
        }
        if (!cancelled) setRankMap(server);
      } catch { /* offline: the localStorage mirror below still renders */ }
    })();
    return () => { cancelled = true; };
  }, []);

  // Every account / role / queue swap re-reads player_ranks, so the drum shows the DB value for the new slot
  // (localStorage only paints first). The mount fetch above covers the first load.
  const swapSeen = useRef(false);
  useEffect(() => {
    if (!swapSeen.current) { swapSeen.current = true; return; }
    let cancelled = false;
    fetch('/api/ranks').then(r => r.ok ? r.json() : null).then((server: Record<string, number> | null) => {
      if (!cancelled && server) setRankMap(server);
    }).catch(() => { /* offline: the rankMap already held applies */ });
    return () => { cancelled = true; };
  }, [account, ladder]);

  const refreshRanks = useCallback(async () => {
    try {
      const res = await fetch('/api/ranks');
      if (!res.ok) return null;
      const server: Record<string, number> = await res.json();
      setRankMap(server);
      return server;
    } catch { return null; }
  }, []);

  // The server can move player_ranks while no save happens here (a rank page arriving after the match was
  // logged links and fills it), so re-read when the tab regains focus.
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === 'visible') void refreshRanks(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [refreshRanks]);

  const [playerRank, setPlayerRankState] = useState<number | null>(() => readRank(account, ladder));
  // Once the server's map arrives it wins, for the slot currently selected.
  useEffect(() => {
    if (!rankMap) return;
    const v = rankMap[rankSlotKey(account, ladder)];
    setPlayerRankState(v ?? null);
  }, [rankMap, account, ladder, rankSlotKey]);

  const setPlayerRank = useCallback((r: number | null) => {
    setPlayerRankState(r);
    const key = rankSlotKey(account, ladder);
    setRankMap(prev => {
      const next = { ...(prev ?? {}) };
      if (r == null) delete next[key]; else next[key] = r;
      return next;
    });
    // Mirror locally so a reload paints before the fetch returns.
    try {
      if (r == null) localStorage.removeItem(rankKeyFor(account, ladder));
      else localStorage.setItem(rankKeyFor(account, ladder), String(r));
    } catch { /* ignore */ }
    fetch('/api/ranks', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account, role: ladder, rank: r }),
    }).catch(() => { /* the local mirror keeps the UI honest until next load */ });
  }, [account, ladder, rankSlotKey]);

  // Where this ladder stood when its last match was logged. Read on mount and
  // on every account/role swap, the same as the drum itself.
  const [rankAtLastLog, setRankAtLastLogState] = useState<number | null>(() => readRankAtLastLog(account, ladder));
  // Called by LogMatch after a match saves, with the rank that match ended at.
  // That rank is the next one's starting point.
  const commitRankAtLastLog = useCallback((r: number | null) => {
    setRankAtLastLogState(r);
    try {
      if (r == null) localStorage.removeItem(rankAtLastLogKeyFor(account, ladder));
      else localStorage.setItem(rankAtLastLogKeyFor(account, ladder), String(r));
    } catch { /* ignore */ }
  }, [account, ladder]);

  // The server already wrote player_ranks; this only brings the in-memory
  // copies (and the localStorage mirrors) in line, for whichever ladder the
  // fix touched — not necessarily the one currently selected.
  const applyRankFix = useCallback((a: Account, r: RankRole, rank: number | null, latestEnd: number | null) => {
    const current = a === account && r === ladder;
    if (rank != null) {
      setRankMap(prev => ({ ...(prev ?? {}), [rankSlotKey(a, r)]: rank }));
      try { localStorage.setItem(rankKeyFor(a, r), String(rank)); } catch { /* ignore */ }
      if (current) setPlayerRankState(rank);
    }
    if (latestEnd != null) {
      try { localStorage.setItem(rankAtLastLogKeyFor(a, r), String(latestEnd)); } catch { /* ignore */ }
      if (current) setRankAtLastLogState(latestEnd);
    }
  }, [account, ladder, rankSlotKey]);

  const [lobbyRange, setLobbyRange] = useState<{ low: number; high: number } | null>(() => readLobby(account, ladder));
  const [placement, setPlacementState] = useState<boolean>(() => readPlacement(account, ladder));
  // Turning placements on drops any lobby range: it belongs to the old rank
  // and the game shows none now. Turning off leaves rank for Sean to set from
  // the revealed value.
  const setPlacement = useCallback((on: boolean) => {
    setPlacementState(on);
    try {
      if (on) localStorage.setItem(placementKeyFor(account, ladder), '1');
      else localStorage.removeItem(placementKeyFor(account, ladder));
    } catch { /* ignore */ }
    if (on) setLobbyRange(null);
  }, [account, ladder]);

  // Account and role each swap the whole rank context in one move: the drum's
  // rank and the lobby track both reload from the new slot's storage. Read,
  // never cleared — every slot keeps what it was last left at, so moving
  // between them is free.
  //
  // Both swaps happen inside the setter rather than in an effect on the
  // changed value. An effect would run AFTER the lobby-persist effect below,
  // which would have already written the outgoing slot's range under the
  // incoming slot's key — quietly copying one role's reading onto another.
  const setAccount = useCallback((a: Account) => {
    setAccountState(prev => {
      if (prev === a) return prev;
      try { localStorage.setItem(ACCOUNT_KEY, a); } catch { /* ignore */ }
      setPlayerRankState(readRank(a, ladder));
      setRankAtLastLogState(readRankAtLastLog(a, ladder));
      setLobbyRange(readLobby(a, ladder));
      setPlacementState(readPlacement(a, ladder));
      return a;
    });
  }, [ladder]);

  const allowedModes = useRef<readonly QueueMode[] | null>(null);
  const allowedRoles = useRef<readonly PlayRole[] | null>(null);
  const setAllowedPlay = useCallback((modes: readonly QueueMode[], roles: readonly PlayRole[]) => {
    allowedModes.current = modes;
    allowedRoles.current = roles;
  }, []);

  const setTestRole = useCallback((r: PlayRole) => {
    if (allowedRoles.current && !allowedRoles.current.includes(r)) return; // a role the player did not choose: the selector does not move
    setTestRoleState(prev => {
      if (prev === r) return prev;
      if (isOpenQueue(queueMode)) return r; // Open has one slot, no role to swap
      setPlayerRankState(readRank(account, r));
      setRankAtLastLogState(readRankAtLastLog(account, r));
      setLobbyRange(readLobby(account, r));
      setPlacementState(readPlacement(account, r));
      return r;
    });
  }, [account, queueMode]);

  // Switching between Open and a role queue swaps the whole rank context in
  // one move, like account and role do: Open's slot and the role slots are
  // separate, each keeps what it was left at.
  const setQueueMode = useCallback((q: QueueMode) => {
    if (allowedModes.current && !allowedModes.current.includes(q)) return;
    setQueueModeState(prev => {
      if (prev === q) return prev;
      const next = ladderFor(q, testRole);
      if (next !== ladderFor(prev, testRole)) {
        setPlayerRankState(readRank(account, next));
        setRankAtLastLogState(readRankAtLastLog(account, next));
        setLobbyRange(readLobby(account, next));
        setPlacementState(readPlacement(account, next));
      }
      return q;
    });
  }, [account, testRole]);
  // Persisted the same way sens is — an effect on the value, not a write
  // buried inside a setState updater. React calls updaters twice in dev, so a
  // write in there runs twice for every one real change.
  useEffect(() => {
    try {
      if (lobbyRange == null) localStorage.removeItem(lobbyKeyFor(account, ladder));
      else localStorage.setItem(lobbyKeyFor(account, ladder), JSON.stringify(lobbyRange));
    } catch { /* ignore */ }
  }, [lobbyRange, account, ladder]);

  const applyLobbySpread = useCallback((n: number) => {
    if (playerRank == null) return;
    setLobbyRange({ low: clampRank(playerRank - n), high: clampRank(playerRank + n) });
  }, [playerRank]);

  // An end never crosses the other end: the floor can rise only to the
  // ceiling, and the ceiling can fall only to the floor.
  const nudgeLobby = useCallback((end: 'low' | 'high', d: number) => {
    setLobbyRange(cur => {
      if (!cur) return cur;
      return end === 'low'
        ? { ...cur, low: Math.min(clampRank(cur.low + d), cur.high) }
        : { ...cur, high: Math.max(clampRank(cur.high + d), cur.low) };
    });
  }, []);

  const clearLobbyRange = useCallback(() => setLobbyRange(null), []);

  const setLobbyRangeValues = useCallback((low: number, high: number) => {
    setLobbyRange({ low: clampRank(Math.min(low, high)), high: clampRank(Math.max(low, high)) });
  }, []);

  const [pendingHeroes, setPendingHeroes] = useState<string[] | null>(null);
  const [pickedHeroes, setPickedHeroes] = useState<string[]>([]);
  const [mapCandidates, setMapCandidates] = useState<string[]>([]);
  const [matchLoggedSignal, setMatchLoggedSignal] = useState(0);
  const [lastLog, setLastLog] = useState<{ mode: QueueMode; win: boolean; seq: number } | null>(null);

  const notifyMatchLogged = useCallback((info?: { mode: QueueMode; win: boolean }) => {
    setMatchLoggedSignal(s => s + 1);
    if (info) setLastLog(prev => ({ mode: info.mode, win: info.win, seq: (prev?.seq ?? 0) + 1 }));
  }, []);

  // OW-0017: the role selector always follows the role of the newest competitive match. It runs on load and
  // after every logged match, so the cards that read the queue role (Your Heroes, Select Your Hero, Home sens)
  // switch to the role just played. A hand-picked role holds until the next logged match.
  const followRole = useRef(setTestRole);
  followRole.current = setTestRole;
  useEffect(() => {
    let cancelled = false;
    fetch('/api/matches/newest-comp-role').then(r => r.ok ? r.json() : null).then((d: { role: string | null } | null) => {
      if (!cancelled && (d?.role === 'DPS' || d?.role === 'Support')) followRole.current(d.role);
    }).catch(() => { /* offline: the saved role stays */ });
    return () => { cancelled = true; };
  }, [matchLoggedSignal]);

  const mapType = map ? MAPS[map] : '';
  const lobbyLow = lobbyRange?.low ?? null;
  const lobbyHigh = lobbyRange?.high ?? null;

  // The Provider's own re-renders are driven entirely by the state above —
  // this component takes no props of its own besides `children` — so this
  // object's identity changing here always reflects a real change in one of
  // its listed fields. What useMemo buys is everything ELSE: a parent
  // re-render that hands MatchProvider a new `children` reference (e.g. the
  // dark-mode toggle in App.tsx re-rendering the whole tree) used to
  // recreate this object with byte-identical data but a new identity, which
  // is enough on its own to force every context consumer (Prematch, LogMatch,
  // ModeComparisonCard) to re-render. Now that only happens when a listed
  // field's value actually changed.
  const value = useMemo<MatchContextValue>(() => ({
    queueMode, setQueueMode,
    map, setMap,
    sens, setSens,
    testRole, setTestRole, setAllowedPlay,
    mapType,
    account, setAccount,
    playerRank, setPlayerRank, rankAtLastLog, commitRankAtLastLog, applyRankFix, refreshRanks,
    ladder, placement, setPlacement,
    lobbyLow, lobbyHigh,
    setLobbyRange: setLobbyRangeValues, applyLobbySpread, nudgeLobby, clearLobbyRange,
    pendingHeroes, setPendingHeroes, pickedHeroes, setPickedHeroes, mapCandidates, setMapCandidates,
    matchLoggedSignal,
    lastLog,
    notifyMatchLogged,
  }), [
    queueMode, setQueueMode, map, setMap, sens, setSens, testRole, setTestRole, setAllowedPlay, mapType,
    account, setAccount, playerRank, setPlayerRank, rankAtLastLog, commitRankAtLastLog, applyRankFix, refreshRanks,
    ladder, placement, setPlacement, lobbyLow, lobbyHigh, setLobbyRangeValues, applyLobbySpread, nudgeLobby, clearLobbyRange,
    pendingHeroes, pickedHeroes, mapCandidates, matchLoggedSignal, lastLog, notifyMatchLogged,
  ]);

  return (
    <MatchContext.Provider value={value}>
      {children}
    </MatchContext.Provider>
  );
}

export function useMatch() {
  const ctx = useContext(MatchContext);
  if (!ctx) throw new Error('useMatch must be used within MatchProvider');
  return ctx;
}
