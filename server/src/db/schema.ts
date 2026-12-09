import { DatabaseSync } from 'node:sqlite';
import path from 'path';
import fs from 'fs';

// Default DB path — overridable via OVERWATCH_DB_PATH (tests point this at a
// throwaway temp file so nothing ever touches the real, irreplaceable match
// history). Read once at module load, same as before the override existed,
// so production behavior when the env var is unset is unchanged.
const DEFAULT_DB_PATH = path.join(__dirname, '../../../data/overwatch.db');
export const DB_PATH = process.env.OVERWATCH_DB_PATH || DEFAULT_DB_PATH;

let _db: DatabaseSync | null = null;
let _dbPath: string | null = null;

// dbPath: explicit override for this call only (doesn't touch the module-level
// default) — lets a test open a fresh temp DB without env-var juggling. Once a
// singleton exists, later calls (with or without a path) keep returning it —
// same as the original singleton behavior — until resetDb()/closeDb() clears it.
export function getDb(dbPath?: string): DatabaseSync {
  if (!_db) {
    const targetPath = dbPath || DB_PATH;
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    _db = new DatabaseSync(targetPath);
    _dbPath = targetPath;
    initSchema(_db);
  }
  return _db;
}

// Closes the current singleton connection and clears it so the next getDb()
// call opens fresh (at whatever path it's given). Test-only in practice, but
// harmless in production — nothing currently calls it there.
export function closeDb(): void {
  if (_db) {
    _db.close();
    _db = null;
    _dbPath = null;
  }
}

// Alias for closeDb() — reads more naturally at the top of a test's
// beforeEach/afterEach when the point is "start the next test with no
// leftover singleton," not "shut the connection down."
export const resetDb = closeDb;

function initSchema(db: DatabaseSync) {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
  `);

  // Everything below is schema setup + one-time data migrations, run on every
  // startup. Wrapped in a single transaction so a crash/restart partway
  // through can't leave things partially applied — e.g. a column ALTERed in
  // but its one-time backfill UPDATE never run (the guard below only checks
  // column presence, so a skipped backfill would otherwise be silently
  // abandoned forever), or the feel ×10 rescale (guarded by PRAGMA
  // user_version) committing its UPDATEs without the version bump and
  // re-applying a second time on the next start. SQLite's DDL (CREATE TABLE,
  // ALTER TABLE, CREATE INDEX) and PRAGMA user_version are both transactional,
  // so this is safe to wrap as a whole.
  db.exec('BEGIN');
  try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS matches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date TEXT NOT NULL,
      time TEXT,
      day_of_week TEXT,
      hour INTEGER,
      hero TEXT NOT NULL,
      role TEXT NOT NULL,
      map TEXT NOT NULL,
      game_type TEXT NOT NULL,
      win INTEGER NOT NULL CHECK(win IN (0, 1)),
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_matches_date ON matches(date);
    CREATE INDEX IF NOT EXISTS idx_matches_hero ON matches(hero);
    CREATE INDEX IF NOT EXISTS idx_matches_map ON matches(map);
  `);

  // Safe migration: add deaths column if it doesn't exist yet
  const cols = db.prepare(`PRAGMA table_info(matches)`).all() as { name: string }[];
  if (!cols.find(c => c.name === 'deaths')) {
    db.exec(`ALTER TABLE matches ADD COLUMN deaths TEXT`);
  }

  // queue_mode: 'qp_role' | 'qp_open' | 'comp_role' | 'comp_role_6v6' | 'comp_open' (qp_open added OW-0019).
  // Backfill existing rows as 'comp_role' — that was the only mode played before this column existed.
  if (!cols.find(c => c.name === 'queue_mode')) {
    db.exec(`ALTER TABLE matches ADD COLUMN queue_mode TEXT`);
    db.exec(`UPDATE matches SET queue_mode = 'comp_role' WHERE queue_mode IS NULL`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_matches_queue_mode ON matches(queue_mode)`);
  }

  // sens: in-game mouse sensitivity used for the match (one value per match).
  // Written by the match logger; DPI is a fixed 1600 constant (see lib/aim.ts),
  // so sens alone determines eDPI and cm/360.
  if (!cols.find(c => c.name === 'sens')) {
    db.exec(`ALTER TABLE matches ADD COLUMN sens REAL`);
  }

  // dpi: per-match mouse DPI. Historically a fixed 1600 constant (see lib/aim.ts),
  // but blind-trial mode varies DPI while holding in-game sens frozen, so DPI is
  // now real per-match data. Legacy rows backfill to 1600 so eDPI/cm360 stay
  // identical for everything logged before blind mode existed.
  if (!cols.find(c => c.name === 'dpi')) {
    db.exec(`ALTER TABLE matches ADD COLUMN dpi INTEGER`);
    db.exec(`UPDATE matches SET dpi = 1600 WHERE dpi IS NULL`);
  }

  // curve_growth_rate / curve_midpoint / curve_motivity: Rawaccel curve params
  // active when the match was played (see lib/curveParams.ts's getCurveParams
  // — editable in-app since 2026-09-01, was hardcoded constants before that).
  // Originally a Motivity (sigmoid) curve — growth_rate/midpoint/motivity;
  // switched to Rawaccel's Jump (step) curve on 2026-09-01, whose real params
  // are Smooth/Input/Output, stored in these same three columns (renaming a
  // live SQLite column isn't worth the risk, and the columns were never
  // exposed outside this app). Rows logged 2026-08-25 through 2026-08-31 hold
  // real Motivity values; rows from 2026-09-01 on hold Jump values instead —
  // treat this column's meaning as dependent on when the row was logged. Null
  // on every row logged before the mouse-acceleration testing phase started —
  // no backfill, since flat per-hero sens (no curve at all) isn't a curve
  // value of "0", it's the absence of one.
  if (!cols.find(c => c.name === 'curve_growth_rate')) {
    db.exec(`ALTER TABLE matches ADD COLUMN curve_growth_rate REAL`);
  }
  if (!cols.find(c => c.name === 'curve_midpoint')) {
    db.exec(`ALTER TABLE matches ADD COLUMN curve_midpoint REAL`);
  }
  if (!cols.find(c => c.name === 'curve_motivity')) {
    db.exec(`ALTER TABLE matches ADD COLUMN curve_motivity REAL`);
  }

  // curve_lut: the Look Up Table this match actually ran under, as a JSON
  // array of [x, y] pairs — added 2026-09-20 when Sean moved his real
  // Rawaccel config off the Jump curve onto a LUT. This is the THIRD era of
  // the three columns above: Motivity values (2026-08-25 to 08-31), Jump
  // values (09-01 to 09-20), and from 09-20 a LUT recorded here while those
  // three go null.
  //
  // Stamped ONLY when curve_params.lut_points holds a real table Sean has
  // entered. It is never filled from the seeded approximation the card
  // pre-fills its editor with. A generated table that merely resembles the
  // real one is exactly the confound the 2026-09-17 finding was about — a
  // column that looks like a record of what ran and is not one. Null here
  // means "no table on file for this match," which is true and checkable.
  if (!cols.find(c => c.name === 'curve_lut')) {
    db.exec(`ALTER TABLE matches ADD COLUMN curve_lut TEXT`);
  }

  // player_rank_start: the rank going INTO this match, where player_rank is
  // the rank coming out of it. Added 2026-09-20.
  //
  // A rank change belongs to the match that caused it. Before this the app
  // inferred changes by comparing one row's player_rank against an earlier
  // row's, which is fragile in every direction: a gap in play, a corrected
  // row, or a match logged with no account all shift what "the earlier row"
  // means, and the comparison silently answers a different question. Two
  // columns on one row answer it once and keep answering it after an edit.
  //
  // Null on every row logged before this column existed, and on quickplay,
  // which has no rank at all. No backfill: the ranks those rows went into
  // are not recorded anywhere, and inventing them is how a confound starts.
  if (!cols.find(c => c.name === 'player_rank_start')) {
    db.exec(`ALTER TABLE matches ADD COLUMN player_rank_start INTEGER`);
  }

  // curve_enabled: whether mouse acceleration was actually active for this
  // match — ground truth, distinct from curve_growth_rate/curve_midpoint
  // above. Those two got stamped with the same constant on every match
  // logged from 2026-08-25 onward regardless of whether acceleration was
  // really on, which made them useless as a signal. Column added here
  // (matches table is defined this early); one-time backfill deferred until
  // after blind_stage_sets/blind_credits exist — see below, near the end of
  // this function.
  const needsCurveEnabledBackfill = !cols.find(c => c.name === 'curve_enabled');
  if (needsCurveEnabledBackfill) {
    db.exec(`ALTER TABLE matches ADD COLUMN curve_enabled INTEGER NOT NULL DEFAULT 0`);
  }

  // DPI stage-trial bookkeeping. blind_trial flags a match logged while a
  // stage-trial set was active for its hero; blind_set_id + stage_index say
  // which set/stage. The stage's DPI is shown on screen the whole time — there
  // is no hiding or reveal step. rel_pos and revealed are unused leftovers from
  // an earlier hidden-DPI design and are kept only because dropping columns
  // from a live SQLite DB isn't worth the risk; nothing reads or writes them
  // meaningfully anymore.
  for (const [col, ddl] of [
    ['blind_trial', `ALTER TABLE matches ADD COLUMN blind_trial INTEGER DEFAULT 0`],
    ['blind_set_id', `ALTER TABLE matches ADD COLUMN blind_set_id INTEGER`],
    ['rel_pos', `ALTER TABLE matches ADD COLUMN rel_pos INTEGER`],
    ['stage_index', `ALTER TABLE matches ADD COLUMN stage_index INTEGER`],
    ['revealed', `ALTER TABLE matches ADD COLUMN revealed INTEGER DEFAULT 0`],
  ] as const) {
    if (!cols.find(c => c.name === col)) db.exec(ddl);
  }
  // No startup backfill for revealed — it's a confirmed-dead leftover from
  // an earlier hidden-DPI design (nothing reads it), so there's no reason to
  // scan and rewrite the whole matches table on every app start to keep it
  // "correct."

  // Per-match aim stats for the sensitivity study. One-to-one with a match,
  // entered separately at match end via the /sens app.
  db.exec(`
    CREATE TABLE IF NOT EXISTS aim_stats (
      match_id INTEGER PRIMARY KEY REFERENCES matches(id) ON DELETE CASCADE,
      overall_acc REAL,
      crit_acc REAL,
      hero_stat_label TEXT,
      hero_stat_value REAL,
      feel INTEGER,
      notes TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      elims INTEGER,
      final_blows INTEGER,
      deaths INTEGER,
      damage INTEGER,
      duration_min INTEGER
    )
  `);

  // Combat-output columns (endgame scoreboard) — added to existing aim_stats
  // tables. elims/final_blows/damage measure output; deaths and duration_min
  // (whole minutes) let us normalize them into length-robust per-death and
  // per-minute rates for the sens→output→win chain.
  const aimCols = db.prepare(`PRAGMA table_info(aim_stats)`).all() as { name: string }[];
  for (const col of ['elims', 'final_blows', 'deaths', 'damage', 'duration_min']) {
    if (!aimCols.find(c => c.name === col)) {
      db.exec(`ALTER TABLE aim_stats ADD COLUMN ${col} INTEGER`);
    }
  }

  // healing: endgame scoreboard total, support heroes only (2026-08-08, added
  // alongside per-hero accuracy below). Sits with the other combat-output
  // columns above rather than per-hero — it's one match-level scoreboard
  // number, same as elims/deaths/damage.
  if (!aimCols.find(c => c.name === 'healing')) {
    db.exec(`ALTER TABLE aim_stats ADD COLUMN healing INTEGER`);
  }

  // assists: endgame scoreboard total, support heroes only (same rationale as
  // healing above) — sits alongside it as another match-level combat-output number.
  if (!aimCols.find(c => c.name === 'assists')) {
    db.exec(`ALTER TABLE aim_stats ADD COLUMN assists INTEGER`);
  }

  // aim_stats_heroes: one accuracy reading per hero actually played in the
  // match (mirrors match_heroes — see there for why a match can have more
  // than one hero). aim_stats.overall_acc/crit_acc above are kept for
  // existing rows (harmless, additive-only) but are no longer written to —
  // this table is the column of record for accuracy going forward, entered
  // once per hero rather than once per match. hero_stat_label/value and the
  // combat totals stay match-level on aim_stats; those are the endgame
  // scoreboard, not per-hero.
  db.exec(`
    CREATE TABLE IF NOT EXISTS aim_stats_heroes (
      match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      hero TEXT NOT NULL,
      overall_acc REAL,
      crit_acc REAL,
      PRIMARY KEY (match_id, hero)
    )
  `);

  // duration_min: how long THIS hero was actually played, entered per hero
  // row in the Aim Stats form (a mid-match switch can leave one hero on
  // screen for 2 minutes and another for 15 — a single match-wide duration
  // hid that). aim_stats.duration_min stays the column of record for the
  // match-total rate stats (damage/elims/final_blows per 10 min are still
  // match-level scoreboard totals) — it's kept in sync as the sum of the
  // per-hero durations below, not replaced by them.
  const heroCols = db.prepare(`PRAGMA table_info(aim_stats_heroes)`).all() as { name: string }[];
  if (!heroCols.find(c => c.name === 'duration_min')) {
    db.exec(`ALTER TABLE aim_stats_heroes ADD COLUMN duration_min INTEGER`);
  }

  // extra_acc: optional 4th accuracy reading for heroes whose kit needs more
  // than overall/crit to describe (Sojourn's Charged Shot Crit %, Soldier: 76's
  // Helix Rocket %, ...) — the label is chosen per hero in the form, this
  // column just holds whatever number that hero's 4th field produced.
  if (heroCols.find(c => c.name === 'charged_crit_acc') && !heroCols.find(c => c.name === 'extra_acc')) {
    db.exec(`ALTER TABLE aim_stats_heroes RENAME COLUMN charged_crit_acc TO extra_acc`);
  } else if (!heroCols.find(c => c.name === 'extra_acc')) {
    db.exec(`ALTER TABLE aim_stats_heroes ADD COLUMN extra_acc REAL`);
  }

  // torpedo_damage / torpedo_healing: Juno-specific raw scoreboard counts (not
  // percentages), kept in their own columns rather than folded into the
  // accuracy slots — crit_acc is averaged across heroes elsewhere, so a raw
  // damage number living there would poison those aggregates.
  for (const col of ['torpedo_damage', 'torpedo_healing']) {
    if (!heroCols.find(c => c.name === col)) {
      db.exec(`ALTER TABLE aim_stats_heroes ADD COLUMN ${col} REAL`);
    }
  }

  db.exec(`
    INSERT INTO aim_stats_heroes (match_id, hero, overall_acc, crit_acc, duration_min)
    SELECT a.match_id, m.hero, a.overall_acc, a.crit_acc, a.duration_min
    FROM aim_stats a JOIN matches m ON m.id = a.match_id
    WHERE a.match_id NOT IN (SELECT match_id FROM aim_stats_heroes)
  `);
  // One-time carry-forward for rows already backfilled above (before this
  // column existed) — only safe for single-hero matches, where the old
  // match-total duration unambiguously belongs to that one hero.
  db.exec(`
    UPDATE aim_stats_heroes SET duration_min = (
      SELECT a.duration_min FROM aim_stats a WHERE a.match_id = aim_stats_heroes.match_id
    )
    WHERE duration_min IS NULL
      AND match_id IN (SELECT match_id FROM aim_stats_heroes GROUP BY match_id HAVING COUNT(*) = 1)
      AND EXISTS (SELECT 1 FROM aim_stats a WHERE a.match_id = aim_stats_heroes.match_id AND a.duration_min IS NOT NULL)
  `);

  // feel: perceived sens speed, 0 (felt slow) to 100 (felt fast) — not a quality
  // rating. Captured live in the Match Log at log time (moved 2026-07-17 from a
  // combat-detail backfilled at /sens; that flow lost the sensation by the time
  // the next match started). Lives on the match itself, like sens/dpi, not on
  // aim_stats — it's an immediate perception, not a post-hoc combat stat. The
  // old aim_stats.feel column above is kept (harmless, additive-only migrations)
  // but no longer written to — this is the column of record going forward.
  //
  // CUTOVER, 2026-09-21: until this date, an untouched feel slider silently
  // wrote FEEL_MID (50) — see client/src/pages/LogMatch.tsx. 50 is also the
  // fulcrum the sens study scores against (|feel - 50|, minimised), so a
  // never-answered slider and a deliberate "just right" rating were stored
  // identically. 287 of 1,171 rows as of the fix are exactly 50 and are
  // permanently ambiguous — left untouched on purpose, not backfilled or
  // nulled, since destroying them would destroy the evidence the defect
  // existed. LogMatch.tsx now requires an explicit answer per hero before a
  // match can be logged, and sends NULL (never a number) for a hero that
  // wasn't touched. Rows logged 2026-09-21 or later: NULL means unanswered,
  // 50 means Sean chose 50. Rows before: 50 means either. Any analysis
  // reading `feel` should filter or weight on `matches.date < '2026-09-21'`
  // accordingly rather than treating the column as uniformly trustworthy.
  if (!cols.find(c => c.name === 'feel')) {
    db.exec(`ALTER TABLE matches ADD COLUMN feel INTEGER`);
    // One-time carry-forward of anything already captured under the old flow.
    db.exec(`
      UPDATE matches SET feel = (SELECT feel FROM aim_stats WHERE aim_stats.match_id = matches.id)
      WHERE feel IS NULL AND EXISTS (
        SELECT 1 FROM aim_stats WHERE aim_stats.match_id = matches.id AND aim_stats.feel IS NOT NULL
      )
    `);
  }

  // Slider widened 0–10 → 0–100 (2026-07-31). Rescale every feel value already
  // on disk (both the column of record and the legacy aim_stats copy) ×10 so
  // old and new matches sit on the same scale for averages/analysis. Guarded
  // by PRAGMA user_version, not column presence, since the feel column already
  // exists by this point — this runs exactly once.
  const feelScaleVersion = (db.prepare(`PRAGMA user_version`).get() as { user_version: number }).user_version;
  if (feelScaleVersion < 1) {
    db.exec(`UPDATE matches SET feel = feel * 10 WHERE feel IS NOT NULL`);
    db.exec(`UPDATE aim_stats SET feel = feel * 10 WHERE feel IS NOT NULL`);
    db.exec(`PRAGMA user_version = 1`);
  }

  // team_rating: perceived teammate quality, 0–5 stars in half-star steps.
  // Captured live in the Match Log alongside feel, same rationale: the
  // impression fades fast, so it has to be logged in the moment.
  if (!cols.find(c => c.name === 'team_rating')) {
    db.exec(`ALTER TABLE matches ADD COLUMN team_rating REAL`);
  }

  // notes: freeform per-match note (fatigue, warmup, just switched stage, etc).
  // Captured live in the Match Log at log time (moved 2026-07-19 from a
  // combat-detail backfilled at /sens, same rationale as feel above — the
  // context is gone by the time aim stats get backfilled). Lives on the match
  // itself, like feel/sens/dpi, not on aim_stats. The old aim_stats.notes
  // column is kept (harmless, additive-only migrations) but no longer written
  // to — this is the column of record going forward.
  if (!cols.find(c => c.name === 'notes')) {
    db.exec(`ALTER TABLE matches ADD COLUMN notes TEXT`);
    // One-time carry-forward of anything already captured under the old flow.
    db.exec(`
      UPDATE matches SET notes = (SELECT notes FROM aim_stats WHERE aim_stats.match_id = matches.id)
      WHERE notes IS NULL AND EXISTS (
        SELECT 1 FROM aim_stats WHERE aim_stats.match_id = matches.id AND aim_stats.notes IS NOT NULL
      )
    `);
  }

  // match_quality: 'stomp' | 'close' — a fact about how decisive the score
  // was, not a judgment call. Nullable with NO default (see result_driver
  // below for why a default would be actively harmful here) — untouched
  // stays null forever rather than silently reading as a false answer.
  if (!cols.find(c => c.name === 'match_quality')) {
    db.exec(`ALTER TABLE matches ADD COLUMN match_quality TEXT`);
  }

  // result_driver: 'me' | 'team' — whether the match's result was driven by
  // Sean's own individual play or by the team's collective play. "Team"
  // includes Sean himself here — this is collective-effort vs.
  // individually-decided, NOT a rating of teammates. That distinction is the
  // whole point of the field and is easy to lose without this comment.
  // Nullable, no default — same design rule as match_deaths below: this
  // replaces the per-death axis sliders (matches.deaths) that decayed
  // because they demanded a judgment call at every death. A once-per-match
  // judgment call is cheap enough to survive, but only if skipping it is a
  // real option — a default here would poison the data exactly the way the
  // old death axes did.
  //
  // Planned (not yet built) calibration check, once enough result_driver
  // data accumulates: does result_driver='me' correlate with
  // worse-than-baseline personal aim_stats (deaths/10min, damage) on losses,
  // and better-than-baseline on wins? An asymmetry there — claiming credit
  // on wins, deflecting blame on losses — would indicate self-serving bias
  // in how this field gets answered. Do not implement until there's enough
  // data to check against; recorded here so the intent isn't lost.
  if (!cols.find(c => c.name === 'result_driver')) {
    db.exec(`ALTER TABLE matches ADD COLUMN result_driver TEXT`);
  }

  // leaver: 1 | 0 | NULL — did somebody leave the match. Added 2026-09-23.
  // A fact about the game, not a judgment call, so unlike match_quality and
  // result_driver a checkbox with a default answer is safe here: leaving the
  // box alone genuinely means "nobody left."
  //
  // NULL means something different from 0, and the difference matters. Every
  // row logged before today is NULL — the question was never put. Rows logged
  // from now on are 0 or 1, because the form always sends an answer. Any rate
  // computed off this column MUST divide by the rows where leaver IS NOT NULL.
  // Divide by every match instead and the answer is ~0% across 3,489 games,
  // which is the same small-sample lie that retired the map and hour patterns.
  if (!cols.find(c => c.name === 'leaver')) {
    db.exec(`ALTER TABLE matches ADD COLUMN leaver INTEGER`);
  }

  // leaver_side: 'mine' | 'theirs' | NULL. Added 2026-09-24 — which team the
  // leaver was on matters a lot more than the bare yes/no `leaver` answers.
  // Additive and nullable on purpose: every row with leaver=1 logged before
  // this column existed has an unknown side, and stays unknown rather than
  // being guessed at. `leaver` keeps meaning exactly what it always meant —
  // "a leaver happened" — so every existing `leaver` consumer (leaver rate,
  // stats, tests) is unaffected by this column's addition. A rate broken out
  // by side must divide by rows where leaver_side IS NOT NULL, same rule as
  // the `leaver` column's own NULL-means-unasked convention above.
  if (!cols.find(c => c.name === 'leaver_side')) {
    db.exec(`ALTER TABLE matches ADD COLUMN leaver_side TEXT`);
  }

  // advisor_hero / sens_kind: added 2026-11-08 (play-trial story S4). Both are set
  // by the server at save time, with no new input. advisor_hero is the advisor
  // pick that was shown when the match was saved (hero name, NULL when no pick
  // was shown). sens_kind is 'trial' (a blind-trial match), 'home' (control arm,
  // one game-wide sens) or NULL. NULL on every row logged before this column
  // existed means unknown, and those rows are never backfilled or guessed at.
  if (!cols.find(c => c.name === 'advisor_hero')) {
    db.exec(`ALTER TABLE matches ADD COLUMN advisor_hero TEXT`);
  }
  if (!cols.find(c => c.name === 'sens_kind')) {
    db.exec(`ALTER TABLE matches ADD COLUMN sens_kind TEXT`);
  }

  // off_roster: added 2026-11-08 (hero focus trial). Set by the server at save, only for a
  // competitive match logged while a hero focus trial is active: 1 = the starting hero was
  // not on the trial roster (Sean confirmed it), 0 = it was. NULL = no trial was running,
  // and for every older row. Never backfilled.
  if (!cols.find(c => c.name === 'off_roster')) {
    db.exec(`ALTER TABLE matches ADD COLUMN off_roster INTEGER`);
  }

  // score_us / score_them: final round score from the end screen (2026-10-04),
  // typed by hand, integers 0-10. Objective close/stomp signal that does not
  // depend on match_quality. Additive and nullable: every earlier row stays
  // NULL (never asked), and a blank entry saves NULL. Push has no rounds, so
  // it may be blank. Any rate off these columns must divide by rows where
  // score_us IS NOT NULL AND score_them IS NOT NULL.
  if (!cols.find(c => c.name === 'score_us')) {
    db.exec(`ALTER TABLE matches ADD COLUMN score_us INTEGER`);
  }
  if (!cols.find(c => c.name === 'score_them')) {
    db.exec(`ALTER TABLE matches ADD COLUMN score_them INTEGER`);
  }

  // player_rank / lobby_low / lobby_high: competitive rank captured as a
  // single integer on a 1-45 division ladder — Bronze 5 = 1, Gold 5 = 11,
  // Champion 1 = 45. Nine tiers of five divisions, Emerald included (it sits
  // between Platinum and Diamond). See RANK_TIERS in client/src/types/index.ts
  // for the canonical mapping; the two must stay in step. A tier inserted in
  // the MIDDLE shifts every number above it, so any future tier change needs a
  // data migration unless these columns are still entirely null.
  //
  // Why an integer and not 'Gold 5' as text: the whole question this data
  // answers is about DISTANCE. How wide was the lobby (high - low), and where
  // did Sean sit inside it (rank - midpoint). Both are subtraction on this
  // scale and neither is expressible on a text label without a lookup table
  // at every call site.
  //
  // player_rank is Sean's own division at match time. lobby_low / lobby_high
  // are the lowest and highest ranks he saw in that lobby. The standard case
  // is +/-5 around his own rank, which is what the one-tap button in
  // LogMatch fills in; the nudgers exist for the lobbies that aren't shaped
  // that way.
  //
  // Nullable with NO default, same rule as match_quality above. Quickplay has
  // no rank at all, and a backfilled guess would read as a real observation.
  // Untouched stays null forever.
  for (const c of ['player_rank', 'lobby_low', 'lobby_high']) {
    if (!cols.find(x => x.name === c)) {
      db.exec(`ALTER TABLE matches ADD COLUMN ${c} INTEGER`);
    }
  }

  // placement: 1 when the match was a placement game. The game shows no rank
  // and no lobby range during placements, so those rows carry null for
  // player_rank / player_rank_start / lobby_low / lobby_high rather than a
  // stale last-season rank. Nullable, no default: null = not flagged. Added
  // 2026-10-01; no backfill (past placements were never marked).
  if (!cols.find(c => c.name === 'placement')) {
    db.exec(`ALTER TABLE matches ADD COLUMN placement INTEGER`);
  }

  // account: which of Sean's four accounts played this match — 'Pinx' |
  // 'Jinx' | 'Winx' | 'Linx'. See ACCOUNTS in client/src/types/index.ts for
  // the canonical list; the two must stay in step. Overwatch ranks each
  // account separately, so player_rank without this is a number with no
  // ladder attached to it — the bug this column exists to fix let a
  // Support rank on one account and a DPS rank on another get compared as
  // one continuous climb.
  //
  // Nullable with NO default, same rule as player_rank above: a guessed
  // account reads as a real observation. The 7 existing ranked rows are
  // left null on purpose — no backfill, no guessing which account they were.
  if (!cols.find(c => c.name === 'account')) {
    db.exec(`ALTER TABLE matches ADD COLUMN account TEXT`);
  }

  // crashed: 1 = the game crashed mid-match and Sean rejoined, so the
  // scoreboard reset and any stats would cover only the tail of the game
  // (2026-10-02). A crashed row is a RESULT-ONLY record: win/loss plus the
  // facts that are not scoreboard data (date/time, queue, account, role, map,
  // rank/lobby). It deliberately has NO match_heroes row, NO blind_credits
  // row, NO aim_stats, NO deaths — which is what keeps it out of every
  // by-hero view (matches_by_hero joins match_heroes) and out of the sens
  // study (credits). Anything that reads `matches` directly for hero- or
  // stat-shaped questions must also add `crashed = 0`; the rest (overall W/L,
  // streaks, form chart, map/hour breakdowns, role timer) counts it on purpose.
  // matches.hero is NOT NULL, so the row carries the CRASHED_HERO placeholder
  // (lib/crashed.ts) — never a real hero, never credited.
  if (!cols.find(c => c.name === 'crashed')) {
    db.exec(`ALTER TABLE matches ADD COLUMN crashed INTEGER NOT NULL DEFAULT 0`);
  }

  // aim_stats_skipped: 1 = the match was saved while the Aim stats item was off
  // in Settings, so it never joins the Awaiting Stats backlog (2026-11-22).
  // Matches saved before the switch keep 0 and stay in the list.
  if (!cols.find(c => c.name === 'aim_stats_skipped')) {
    db.exec(`ALTER TABLE matches ADD COLUMN aim_stats_skipped INTEGER NOT NULL DEFAULT 0`);
  }

  // match_deaths: one row per death, FACT only — who killed Sean and whether
  // it was an ult. Replaces the old matches.deaths JSON column's per-death
  // capture (that column stays frozen, untouched, as historical v1/v2/v3
  // data — see its own comment above). The lesson that produced this table:
  // per-event judgment calls (the old trade/timing/grouping/awareness axis
  // sliders) decayed because they were slow and subjective; team_rating, a
  // once-per-match rating, sits at 100% coverage. So per-death capture has
  // to be pure objective fact and fast enough for a ~10-second respawn
  // window — see the client capture UI in DeathLogger.tsx/LogMatch.tsx.
  db.exec(`
    CREATE TABLE IF NOT EXISTS match_deaths (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      match_id    INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      seq         INTEGER NOT NULL,
      killer      TEXT    NOT NULL,
      killer_role TEXT    NOT NULL,
      ult         INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_match_deaths_match  ON match_deaths(match_id);
    CREATE INDEX IF NOT EXISTS idx_match_deaths_killer ON match_deaths(killer);
  `);

  // owner_id: added 2026-09-23 for the field registry's killer-frequency
  // query (see modular-tracking-roadmap.md's Phase 1 requirement 3 —
  // "every new query takes an owner id as a parameter, even though it's
  // always 1 today"). Defaults to 1, so the 494 existing death rows and
  // every INSERT already in matches.ts (which doesn't name this column)
  // pick it up for free — nothing else changes.
  const matchDeathsCols = db.prepare(`PRAGMA table_info(match_deaths)`).all() as { name: string }[];
  if (!matchDeathsCols.find(c => c.name === 'owner_id')) {
    db.exec(`ALTER TABLE match_deaths ADD COLUMN owner_id INTEGER NOT NULL DEFAULT 1`);
  }

  // match_heroes: which hero(es) were actually played during a match, in
  // order (slot 1 = the hero the match started on, 2/3 = switches made
  // mid-match). matches.hero/role stay the column of record for slot 1 (every
  // existing query keeps working unchanged); this table is additive-only and
  // exists so by-hero stats can attribute a match's win/loss to every hero
  // played, not just the first. Backfilled once per hero-less legacy row below
  // — the WHERE NOT IN guard makes this a no-op on every later start.
  db.exec(`
    CREATE TABLE IF NOT EXISTS match_heroes (
      match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      slot INTEGER NOT NULL CHECK(slot IN (1, 2, 3)),
      hero TEXT NOT NULL,
      role TEXT NOT NULL,
      PRIMARY KEY (match_id, slot)
    );
    CREATE INDEX IF NOT EXISTS idx_match_heroes_hero ON match_heroes(hero);
  `);
  db.exec(`
    INSERT INTO match_heroes (match_id, slot, hero, role)
    SELECT id, 1, hero, role FROM matches
    WHERE id NOT IN (SELECT match_id FROM match_heroes WHERE slot = 1)
      AND crashed = 0
  `);

  // feel: same per-hero split as aim_stats_heroes.duration_min above, for the
  // same reason — a mid-match switch means the sens felt a certain way on one
  // hero and possibly differently on another, so one match-wide value hid
  // that. Captured once per hero actually played (LogMatch's Feel slider),
  // rather than once per match. matches.feel stays the column of record for
  // the *tested* hero specifically (slot 1 — the hero a stage-test set's
  // hero lookup in matches.ts is always keyed on) since blind.ts's per-stage
  // feelMean/feelVar reads it directly; this table is what per-hero analysis
  // (aim.ts /analysis) reads instead of duplicating matches.feel across every
  // hero in a switch match.
  const mhCols = db.prepare(`PRAGMA table_info(match_heroes)`).all() as { name: string }[];
  if (!mhCols.find(c => c.name === 'feel')) {
    db.exec(`ALTER TABLE match_heroes ADD COLUMN feel INTEGER`);
    db.exec(`
      UPDATE match_heroes SET feel = (
        SELECT m.feel FROM matches m WHERE m.id = match_heroes.match_id
      )
      WHERE slot = 1 AND feel IS NULL
        AND EXISTS (SELECT 1 FROM matches m WHERE m.id = match_heroes.match_id AND m.feel IS NOT NULL)
    `);
  }

  // sens: per-hero, same split as feel above and for a sharper reason — in
  // Overwatch, sensitivity is a genuinely independent per-hero setting (unlike
  // DPI, which is a single hardware value), so a mid-match switch really was
  // played at two different sens values, not just perceived differently at
  // one. matches.sens stays the column of record for slot 1 (the hero a
  // stage-test's lookup is keyed on — see findActiveStage in matches.ts),
  // since blind.ts/aim.ts's legacy per-match reads still key off it; this
  // column is what per-hero analysis (aim.ts /analysis) and matches_by_hero
  // read instead of duplicating matches.sens across every hero in a switch.
  // Backfilled for slot 1 only (that value was always correct); slots 2/3 on
  // existing rows are backfilled separately, once, by a one-off script
  // (scripts/backfill-hero-sens — see its header) that reconstructs each
  // historical switch-hero's real sens from the surrounding credited matches
  // for that same hero, rather than guessing here. Left NULL where that
  // reconstruction couldn't resolve one confidently — NULL correctly drops
  // those rows out of per-hero sens analysis instead of attributing them to
  // a sens they were never confirmed to have been played at.
  if (!mhCols.find(c => c.name === 'sens')) {
    db.exec(`ALTER TABLE match_heroes ADD COLUMN sens REAL`);
    db.exec(`
      UPDATE match_heroes SET sens = (
        SELECT m.sens FROM matches m WHERE m.id = match_heroes.match_id
      )
      WHERE slot = 1 AND sens IS NULL
        AND EXISTS (SELECT 1 FROM matches m WHERE m.id = match_heroes.match_id AND m.sens IS NOT NULL)
    `);
  }

  // matches_by_hero: one row per (match, hero played) — the hero-attribution
  // view every by-hero stats query reads from instead of `matches` directly,
  // so a match with a mid-match switch counts toward every hero that played
  // at least one third of it (share rule, below).
  // Recreated on every start (cheap) rather than migrated, so it always
  // reflects whatever columns `matches` currently has. sens comes from
  // match_heroes (per hero), not matches (primary hero only) — see the sens
  // column comment above.
  db.exec(`DROP VIEW IF EXISTS matches_by_hero`);
  db.exec(`
    CREATE VIEW matches_by_hero AS
    SELECT m.id, m.date, m.time, m.day_of_week, m.hour, mh.hero, mh.role, m.map, m.game_type, m.win,
           m.created_at, m.deaths, m.queue_mode, mh.sens, m.dpi, m.blind_trial, m.blind_set_id,
           m.rel_pos, m.stage_index, m.revealed, m.feel, m.team_rating, m.notes, mh.slot
    FROM matches m JOIN match_heroes mh ON mh.match_id = m.id
    LEFT JOIN aim_stats_heroes ash ON ash.match_id = m.id AND ash.hero = mh.hero
    -- Share rule (2026-10-01, replaces the 2026-09-24 20% cameo rule): every
    -- hero that played at least one third of the match takes the match's
    -- win/loss; a hero on for less takes none. Only applies when this hero's
    -- minutes are on file. A match with no minutes, or a hero with no minutes
    -- entered, keeps its row: unknown play time is not evidence of a cameo.
    -- Integer compare (minutes * 3 >= total), same reason as creditFlagsFor
    -- in lib/credits.ts — the two must stay textually the same rule.
    WHERE ash.duration_min IS NULL
       OR ash.duration_min * 3 >= (
         SELECT SUM(a2.duration_min) FROM aim_stats_heroes a2 WHERE a2.match_id = m.id
       )
  `);

  // DPI stage-trial sets. Each set is N DPI values (blind_stages: stage_index →
  // dpi) shown plainly on screen — no hiding, no shuffle. The player types
  // those values into the mouse in order, plays batch_size games per stage,
  // then advances cur_rel to the next stage. Several sets can be active at
  // once (one per hero, plus at most one ad-hoc set) so heroes can be tested
  // in parallel. scramble_done, resolved, revealed_slot, last_click_count are
  // unused leftovers from an earlier hidden-DPI design, kept only because
  // dropping columns from a live SQLite DB isn't worth the risk. games_on_stage
  // is likewise dead — it used to be a hand-maintained running counter with
  // its own increment/decrement call sites in matches.ts, which could drift
  // from the live blind_credits count and show contradictory numbers (e.g.
  // "0 matches left in test" alongside "1 game left in this stage"). Both
  // per-stage and whole-test counts are now derived live from blind_credits
  // (blind.ts's gamesOnStageOf/totalGamesOf) so they can't disagree.
  db.exec(`
    CREATE TABLE IF NOT EXISTS blind_stage_sets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      in_game_sens REAL NOT NULL,
      base_dpi INTEGER NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      note TEXT,
      batch_size INTEGER NOT NULL DEFAULT 10,
      cur_rel INTEGER NOT NULL DEFAULT 0,
      games_on_stage INTEGER NOT NULL DEFAULT 0,
      scramble_done INTEGER NOT NULL DEFAULT 0,
      resolved INTEGER NOT NULL DEFAULT 0,
      revealed_slot INTEGER,
      last_click_count INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS blind_stages (
      set_id INTEGER NOT NULL REFERENCES blind_stage_sets(id) ON DELETE CASCADE,
      stage_index INTEGER NOT NULL,
      dpi INTEGER NOT NULL,
      pct_delta REAL,
      PRIMARY KEY (set_id, stage_index)
    );
  `);

  // blind_credits: one row per (match, hero) that actually counted toward a
  // DPI/sens stage-test — the single source of truth for both per-stage and
  // whole-test game counts, instead of matches.blind_set_id. matches.blind_set_id only ever tracked
  // slot 1 (the hero the match started on), so a hero played only as a
  // mid-match switch (match_heroes slot 2/3) never credited its own active
  // test even though it was genuinely played at that hero's current stage.
  // matches.blind_set_id/stage_index/sens/dpi/blind_trial stay as-is (still
  // slot 1's credit, read directly by other code); this table adds the
  // credits those columns structurally can't hold — one match can now credit
  // more than one hero's set at once.
  db.exec(`
    CREATE TABLE IF NOT EXISTS blind_credits (
      match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      hero TEXT NOT NULL,
      blind_set_id INTEGER NOT NULL REFERENCES blind_stage_sets(id) ON DELETE CASCADE,
      stage_index INTEGER NOT NULL,
      PRIMARY KEY (match_id, hero)
    );
    CREATE INDEX IF NOT EXISTS idx_blind_credits_set ON blind_credits(blind_set_id);
  `);
  // counts_result / counts_minutes (2026-10-01): the two things a credit row can
  // mean. counts_result = the match's win/loss is one game on this hero's set
  // (hero played >= 1/3 of the match); counts_minutes = this hero's minutes
  // feed its set's 60-minute block clock (hero played >= 1 minute). A row can
  // be either or both. Existing rows are both: they were each a full credit
  // (game AND minutes) under the old rule. Every reader that counts GAMES
  // (games on a stage, win%, accuracy per stage) must filter counts_result = 1;
  // only the block clock reads counts_minutes. lib/credits.ts owns the rule.
  {
    const bcCols = db.prepare(`PRAGMA table_info(blind_credits)`).all() as { name: string }[];
    if (!bcCols.find(c => c.name === 'counts_result')) {
      db.exec(`ALTER TABLE blind_credits ADD COLUMN counts_result INTEGER NOT NULL DEFAULT 1`);
    }
    if (!bcCols.find(c => c.name === 'counts_minutes')) {
      db.exec(`ALTER TABLE blind_credits ADD COLUMN counts_minutes INTEGER NOT NULL DEFAULT 1`);
    }
  }
  // Backfill slot-1 credits for every match logged before this table existed,
  // so existing sets' totalGames/games_on_stage counts don't shift under
  // them the moment this ships — same 1:1 primary-hero attribution as today.
  db.exec(`
    INSERT OR IGNORE INTO blind_credits (match_id, hero, blind_set_id, stage_index)
    SELECT id, hero, blind_set_id, stage_index FROM matches
    WHERE blind_set_id IS NOT NULL AND stage_index IS NOT NULL
  `);

  // sens: per-stage varying in-game sensitivity, added when mouse DPI was
  // locked at 1600 permanently (2026-08-08) in favor of testing finer sens
  // increments instead (the mouse config app floored DPI at 50-unit steps).
  // Null on stages from sets created before the lock (those vary dpi instead,
  // with sens frozen at blind_stage_sets.in_game_sens); populated on stages
  // from sets created after — dpi on those rows is just the fixed 1600
  // constant. Which axis a set varies is inferred per-stage from whether this
  // column is null, not stored as a separate flag.
  const stageCols = db.prepare(`PRAGMA table_info(blind_stages)`).all() as { name: string }[];
  if (!stageCols.find(c => c.name === 'sens')) {
    db.exec(`ALTER TABLE blind_stages ADD COLUMN sens REAL`);
  }

  // abandoned: this stage was deliberately left short via the force path on
  // POST /api/blind/advance (bad session, stage set up wrong). Completion is
  // now per stage, so without this flag a forced short stage would make its
  // set permanently incompletable — and since an incomplete set stays active
  // and a hero may only have one active set, it would block that hero from
  // ever starting another test. Marking the stage instead lets the set finish
  // while keeping the shortfall on the record: the stage still reports its
  // real game count everywhere, and analysis can see it was cut short rather
  // than inferring it from a suspiciously small n.
  if (!stageCols.find(c => c.name === 'abandoned')) {
    db.exec(`ALTER TABLE blind_stages ADD COLUMN abandoned INTEGER NOT NULL DEFAULT 0`);
  }

  // sens_low / sens_high (2026-08-31 through 2026-09-01 only): a short-lived
  // "ranged" Motivity-curve stage design — floor/ceiling instead of one flat
  // sens value. Superseded the same day by a switch to Rawaccel's Jump curve,
  // which needs no derived range at all (Jump's two settings ARE two flat
  // sens values, tested the normal way). No real games were ever logged
  // against a ranged stage (only a smoketest set, deleted). Left as dead,
  // always-null columns on any DB that already ran the old migration —
  // dropping columns from a live SQLite table isn't worth the risk for
  // columns nothing reads anymore.

  // Migrate blind_stage_sets created before the guided-loop columns existed.
  const setCols = db.prepare(`PRAGMA table_info(blind_stage_sets)`).all() as { name: string }[];
  for (const [col, ddl] of [
    ['batch_size', `ALTER TABLE blind_stage_sets ADD COLUMN batch_size INTEGER NOT NULL DEFAULT 10`],
    ['cur_rel', `ALTER TABLE blind_stage_sets ADD COLUMN cur_rel INTEGER NOT NULL DEFAULT 0`],
    ['games_on_stage', `ALTER TABLE blind_stage_sets ADD COLUMN games_on_stage INTEGER NOT NULL DEFAULT 0`],
    ['scramble_done', `ALTER TABLE blind_stage_sets ADD COLUMN scramble_done INTEGER NOT NULL DEFAULT 0`],
    ['resolved', `ALTER TABLE blind_stage_sets ADD COLUMN resolved INTEGER NOT NULL DEFAULT 0`],
    ['revealed_slot', `ALTER TABLE blind_stage_sets ADD COLUMN revealed_slot INTEGER`],
    ['last_click_count', `ALTER TABLE blind_stage_sets ADD COLUMN last_click_count INTEGER NOT NULL DEFAULT 0`],
    // Optional hero tag: which hero's dedicated block this set represents
    // (e.g. a Phase 2 per-hero card). Null for sets created ad hoc.
    ['hero', `ALTER TABLE blind_stage_sets ADD COLUMN hero TEXT`],
    // Optional phase tag: which SensLog.tsx plan tab (PlanTab.key) this set
    // was created from — e.g. 'phase2' or a generated 'custom-<timestamp>'.
    // Null for ad-hoc sets (CreateTestCard) and for every set created before
    // this column existed. Lets statusForHero scope a set to its own phase
    // instead of matching any historical set with the same hero/values,
    // which let an unrelated completed round from an earlier phase read as
    // "already completed" for a brand-new phase that reused the same
    // bracket (see 2026-08-26 log). Sets from before this column existed
    // are intentionally left untagged rather than backfilled — the four
    // legacy PLAN_TABS reference phases keep matching by shape alone.
    ['phase', `ALTER TABLE blind_stage_sets ADD COLUMN phase TEXT`],
    // curve_enabled: whether mouse acceleration (Rawaccel's Motivity curve)
    // was on for this ENTIRE set — a phase-wide constant chosen when the set
    // is created, same as in_game_sens defaulting the fallback value, not a
    // per-match toggle. Matches credited to an active set with this flag set
    // get curve_enabled/curve_growth_rate/curve_midpoint auto-stamped from
    // it server-side (routes/matches.ts findActiveStage), the same way
    // dpi/sens already are — LogMatch's manual toggle only matters when no
    // active set governs the match at all. Default 0 (existing sets/phases
    // predate this and were never accel-tested, except Phase 7 below).
    ['curve_enabled', `ALTER TABLE blind_stage_sets ADD COLUMN curve_enabled INTEGER NOT NULL DEFAULT 0`],
    // legacy_closed: this set was retired under the OLD rule, which fired on
    // the total credit count (batch_size * n_stages) rather than on every
    // stage individually. Completion is now derived per stage and recomputed
    // in both directions (blind.ts isSetComplete/syncSetActive), so without
    // this marker the four historically uneven sets — 15, 16, 85 Cassidy,
    // 86 Reaper — would spring back to active and start asking for more games.
    // Sean chose on 2026-09-12 to grandfather them closed: they're already
    // filtered out of bracket reads by nightlyAnalysis's MIN_GAMES_PER_STAGE,
    // so reopening them would cost real playtime for accuracy nothing reads.
    // isSetComplete treats a legacy_closed set as complete unconditionally,
    // which keeps them retired, uncancellable, and labelled "completed" in
    // the UI exactly as they are today. The new per-stage rule governs every
    // set from here on.
    ['legacy_closed', `ALTER TABLE blind_stage_sets ADD COLUMN legacy_closed INTEGER NOT NULL DEFAULT 0`],
    // chunk_size: added 2026-09-23 for ABBA alternation (see blind.ts's
    // abbaStageFor). NULL means "old contiguous behavior" — all
    // batch_size games on stage 1, then all on stage 2 — which is what
    // every historical/legacy set keeps getting from this default, with
    // no UPDATE needed. A set with chunk_size set instead alternates its
    // two stages in blocks of that size (Sean's live sets use 10).
    // Meaningless outside exactly 2 stages — the code falls back to
    // legacy behavior rather than guessing at an ABBA pattern for 3+.
    ['chunk_size', `ALTER TABLE blind_stage_sets ADD COLUMN chunk_size INTEGER`],
    // paused_at (2026-10-03): the hero was REMOVED from the tested pool without
    // deleting anything. A paused set is also active = 0 (so findActiveStage,
    // the config lock, the advisor and the nightly report all skip it with no
    // new filter), but unlike a finished set it is never reopened by
    // syncSetActive, is left out of heroProgressForPhase (so computeNextTest
    // never ranks it), and can be resumed. Stages and credits stay intact.
    ['paused_at', `ALTER TABLE blind_stage_sets ADD COLUMN paused_at TEXT`],
  ] as const) {
    if (!setCols.find(c => c.name === col)) db.exec(ddl);
  }
  // Backfill, once: whatever was already retired at the moment this column
  // landed was retired by the old total-count rule. Guarded on the column
  // having been absent a moment ago, so a set legitimately retired by the new
  // per-stage rule later never gets stamped as legacy and locked shut.
  if (!setCols.find(c => c.name === 'legacy_closed')) {
    db.exec(`UPDATE blind_stage_sets SET legacy_closed = 1 WHERE active = 0`);
  }
  // One-time retroactive fix: Phase 7 (phase key 'custom-1787763963436') was
  // genuinely played with acceleration on for its entire run (confirmed
  // 2026-08-31 — see the curve_enabled backfill on matches above), so its
  // sets should read as accel-on too, not just the individual matches.
  db.exec(`UPDATE blind_stage_sets SET curve_enabled = 1 WHERE phase = 'custom-1787763963436' AND curve_enabled = 0`);

  // One-time curve_enabled backfill on matches. Must run AFTER the
  // blind_stage_sets ALTER loop above: it joins on bss.phase, which that loop
  // is what adds. It used to sit further up, which worked on every DB that
  // already had `phase` but crashed initSchema outright on a genuinely fresh
  // one ("no such column: bss.phase") — moved down 2026-09-12. Phase 7
  // (2026-08-26 to 2026-08-31, phase key 'custom-1787763963436') was played
  // with mouse acceleration genuinely on — confirmed 2026-08-31 — and is the
  // only window it's ever been on, so its credited matches are the only rows
  // that get curve_enabled=1; everything else defaults to 0 from the ALTER
  // TABLE and needs no explicit UPDATE.
  if (needsCurveEnabledBackfill) {
    db.exec(`
      UPDATE matches SET curve_enabled = 1
      WHERE id IN (
        SELECT bc.match_id FROM blind_credits bc
        JOIN blind_stage_sets bss ON bss.id = bc.blind_set_id
        WHERE bss.phase = 'custom-1787763963436'
      )
    `);
  }

  // Custom DPI/sens test-plan phases, built through SensLog.tsx's "+ Add new
  // phase" form. Previously persisted to browser localStorage (session-only,
  // never synced across devices) — moved server-side 2026-08-30 so a phase
  // built on one device shows up everywhere, same as the hardcoded PLAN_TABS
  // phases already do. `key` matches the `phase` tag on blind_stage_sets
  // (e.g. 'custom-1787763963436'); `plan` is the PlanHero[] array as JSON.
  db.exec(`
    CREATE TABLE IF NOT EXISTS custom_phases (
      key TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      description TEXT NOT NULL,
      plan TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);

  // curve_enabled: same phase-wide "was acceleration on" flag as
  // blind_stage_sets above, mirrored here so the "+ Add new phase" form and
  // phase-tab display can show/set it without needing to inspect a set that
  // may not exist yet. The two flags are set together whenever this skill's
  // phase-builder creates sets for a phase's roster (setBodyFor in
  // SensLog.tsx passes the phase's curve_enabled into every hero's set).
  const customPhaseCols = db.prepare(`PRAGMA table_info(custom_phases)`).all() as { name: string }[];
  if (!customPhaseCols.find(c => c.name === 'curve_enabled')) {
    db.exec(`ALTER TABLE custom_phases ADD COLUMN curve_enabled INTEGER NOT NULL DEFAULT 0`);
    db.exec(`UPDATE custom_phases SET curve_enabled = 1 WHERE key = 'custom-1787763963436'`);
  }

  // curve_params: the Rawaccel Jump-curve settings Sean is actually running
  // right now — Smooth/Input/Output, editable from the "Mouse acceleration
  // curve" card on the testing page (GET/PUT /api/aim/curve, lib/curveParams.ts)
  // instead of being hardcoded constants. Single row, id fixed at 1. No row
  // yet (fresh install, or before this table existed) falls back to
  // lib/curveParams.ts's DEFAULT_CURVE_* — see getCurveParams there.
  db.exec(`
    CREATE TABLE IF NOT EXISTS curve_params (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      smooth REAL NOT NULL,
      input REAL NOT NULL,
      output REAL NOT NULL
    )
  `);

  // lut_steps / lut_max_speed / lut_points: added 2026-09-20 when Sean moved
  // Rawaccel from the Jump curve to a Look Up Table (see aim.ts's comment on
  // PUT /curve for why the lock above it came off the same day). smooth/
  // input/output above are kept — they're now just the SHAPE the LUT's
  // points get seeded from, not the live config — and these three describe
  // the LUT itself: how many points, how far out the x-axis (counts/ms)
  // goes, and the points themselves once Sean has hand-adjusted any of them
  // (JSON array of [x, y] pairs). lut_points starts NULL, meaning "not
  // edited yet — seed from the curve," same nullable-with-no-default
  // convention as result_driver above.
  const curveParamsCols = db.prepare(`PRAGMA table_info(curve_params)`).all() as { name: string }[];
  if (!curveParamsCols.find(c => c.name === 'lut_steps')) {
    db.exec(`ALTER TABLE curve_params ADD COLUMN lut_steps INTEGER`);
  }
  if (!curveParamsCols.find(c => c.name === 'lut_max_speed')) {
    db.exec(`ALTER TABLE curve_params ADD COLUMN lut_max_speed REAL`);
  }
  if (!curveParamsCols.find(c => c.name === 'lut_points')) {
    db.exec(`ALTER TABLE curve_params ADD COLUMN lut_points TEXT`);
  }

  // The live rank of each ladder (account + role), server-side so every
  // surface reads the same number. Added 2026-09-20 when the log page gained
  // its own promote/demote control: two surfaces editing a value that lived
  // in one browser's localStorage would each hold a private copy, and the
  // rank badge would disagree with the rank being written onto a match.
  //
  // rank is nullable so "this ladder exists but has no rank yet" stays
  // distinct from any real rank. account is '' when unknown, matching the
  // drum key the dashboard already groups by.
  db.exec(`
    CREATE TABLE IF NOT EXISTS player_ranks (
      account TEXT NOT NULL,
      role    TEXT NOT NULL,
      rank    INTEGER,
      PRIMARY KEY (account, role)
    )
  `);

  // Cache for LLM-generated tactical recommendations, keyed by map+queue_mode.
  db.exec(`
    CREATE TABLE IF NOT EXISTS advisor_cache (
      map TEXT NOT NULL,
      queue_mode TEXT NOT NULL,
      primary_hero TEXT NOT NULL,
      stretch_hero TEXT,
      focus_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (map, queue_mode)
    )
  `);

  // user_config: field-registry Phase 1 (modular-tracking-roadmap.md).
  // One row per user, holding which non-core CATEGORIES they've turned on
  // (JSON array of category ids, same style as curve_lut's JSON blob
  // elsewhere in this schema). 'core' is never stored here — it's always
  // on and has no disable control. user_id defaults to 1 and is threaded
  // through from day one even though exactly one row will ever exist
  // under Branch A — see the roadmap's "shaped for Branch B" requirements.
  // Brand-new table, additive only: doesn't touch any existing row.
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_config (
      user_id            INTEGER PRIMARY KEY DEFAULT 1,
      enabled_categories TEXT NOT NULL DEFAULT '[]'
    )
  `);
  // OW-0014 (2026-11-21): sub-items a user switched OFF inside an enabled
  // category (JSON array of field ids). Additive and nullable-by-default: a
  // row saved before this change reads '[]', which means every sub-item on.
  const ucCols = db.prepare(`PRAGMA table_info(user_config)`).all() as { name: string }[];
  // OW-0019: the modes and roles the player chose (JSON arrays). NULL = no choice stored; routes/config.ts supplies the default.
  if (!ucCols.find(c => c.name === 'play_modes')) db.exec(`ALTER TABLE user_config ADD COLUMN play_modes TEXT`);
  if (!ucCols.find(c => c.name === 'play_roles')) db.exec(`ALTER TABLE user_config ADD COLUMN play_roles TEXT`);
  if (!ucCols.find(c => c.name === 'disabled_fields')) {
    db.exec(`ALTER TABLE user_config ADD COLUMN disabled_fields TEXT NOT NULL DEFAULT '[]'`);
  }

  // Designated Fallback (DF) heroes — added 2026-09-24, mid-match-switch
  // build. A DF is a role's "safe pick when nothing else fits": it never
  // earns test credit, can never have a test set opened on it, and always
  // shows up in hero pickers even in Competitive (where lists are otherwise
  // restricted to heroes under test — see matches.ts/LogMatch.tsx). One row
  // per role; a role with no row has no DF (Supports get none today). Server
  // state, like player_ranks above, not localStorage — a fallback hero has
  // to agree across every surface that lists heroes. sens is the DF hero's
  // own fixed recorded sens, NOT the 2.5 study fallback.
  db.exec(`
    CREATE TABLE IF NOT EXISTS df_heroes (
      role TEXT PRIMARY KEY,
      hero TEXT NOT NULL,
      sens REAL NOT NULL
    )
  `);
  // Seeded ONE TIME EVER — Soldier: 76 at 2.645, his last tested sens (set
  // 135, 2026-09-15). Guarded by PRAGMA user_version (< 2), not INSERT OR
  // IGNORE alone, because this migration runs on every server start: a bare
  // INSERT OR IGNORE would resurrect the row after it is cleared. Clearing a
  // role's DF via PUT /api/df {role, hero: null} is therefore permanent
  // (Sean removed Soldier from DF 2026-10-11).
  const dfSeedVersion = (db.prepare(`PRAGMA user_version`).get() as { user_version: number }).user_version;
  if (dfSeedVersion < 2) {
    db.exec(`
      INSERT OR IGNORE INTO df_heroes (role, hero, sens) VALUES ('DPS', 'Soldier: 76', 2.645)
    `);
    db.exec(`PRAGMA user_version = 2`);
  }

  // Scoreboard screenshot ingest (2026-10-09). One row per image file seen in
  // the Drive "OW Game Logs" folder (lib/scoreboard.ts). match_id is NULL
  // until a logged match is attached; the app never creates or edits matches
  // rows from here. file_path is UNIQUE so a file is processed exactly once.
  // reason is not in the spec's column list: it carries the plain-words cause
  // shown in the unmatched list (the spec asks for a reason column in the UI).
  db.exec(`
    CREATE TABLE IF NOT EXISTS match_scoreboards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      match_id INTEGER REFERENCES matches(id),
      file_path TEXT NOT NULL UNIQUE,
      file_mtime TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('matched','unmatched','not_scoreboard','error','dismissed')),
      reason TEXT,
      raw_json TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_match_scoreboards_match ON match_scoreboards(match_id);
    CREATE TABLE IF NOT EXISTS scoreboard_rows (
      scoreboard_id INTEGER NOT NULL REFERENCES match_scoreboards(id),
      team TEXT NOT NULL CHECK(team IN ('us','them')),
      slot INTEGER NOT NULL,
      is_self INTEGER NOT NULL CHECK(is_self IN (0,1)),
      role TEXT NOT NULL,
      hero TEXT,
      player_name TEXT NOT NULL,
      e INTEGER NOT NULL, a INTEGER NOT NULL, d INTEGER NOT NULL,
      dmg INTEGER NOT NULL, h INTEGER NOT NULL, mit INTEGER NOT NULL,
      PRIMARY KEY (scoreboard_id, team, slot)
    );
  `);

  // 'dismissed' status (2026-10-09): Sean hides duplicate images by hand. The row
  // stays (file_path UNIQUE) so the watcher never re-processes the file. SQLite
  // cannot alter a CHECK, so rebuild the table keeping every row and id.
  // scoreboard_rows points at this table and FKs are on inside this transaction,
  // so park its rows in a temp table while the parent is swapped, then restore.
  const sbSql = (db.prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name='match_scoreboards'`).get() as { sql: string }).sql;
  if (!sbSql.includes("'dismissed'")) {
    db.exec(`
      CREATE TEMP TABLE sr_bak AS SELECT * FROM scoreboard_rows;
      DELETE FROM scoreboard_rows;
      CREATE TABLE match_scoreboards_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        match_id INTEGER REFERENCES matches(id),
        file_path TEXT NOT NULL UNIQUE,
        file_mtime TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('matched','unmatched','not_scoreboard','error','dismissed')),
        reason TEXT,
        raw_json TEXT,
        created_at TEXT DEFAULT (datetime('now'))
      );
      INSERT INTO match_scoreboards_new (id, match_id, file_path, file_mtime, status, reason, raw_json, created_at)
        SELECT id, match_id, file_path, file_mtime, status, reason, raw_json, created_at FROM match_scoreboards;
      DROP TABLE match_scoreboards;
      ALTER TABLE match_scoreboards_new RENAME TO match_scoreboards;
      CREATE INDEX IF NOT EXISTS idx_match_scoreboards_match ON match_scoreboards(match_id);
      INSERT INTO scoreboard_rows SELECT * FROM sr_bak;
      DROP TABLE sr_bak;
    `);
  }

  // Three page types (Addendum 2, 2026-10-09). page_type: summary | teams | personal | other;
  // NULL on rows from before this change, which count as teams. group_id: the
  // scoreboard_groups row a page belongs to. page_hero: the hero a Personal page shows.
  const sbCols = (db.prepare(`PRAGMA table_info(match_scoreboards)`).all() as { name: string }[]).map(c => c.name);
  if (!sbCols.includes('page_type')) db.exec(`ALTER TABLE match_scoreboards ADD COLUMN page_type TEXT`);
  if (!sbCols.includes('group_id')) db.exec(`ALTER TABLE match_scoreboards ADD COLUMN group_id INTEGER`);
  if (!sbCols.includes('page_hero')) db.exec(`ALTER TABLE match_scoreboards ADD COLUMN page_hero TEXT`);
  // short: 1 when a Teams board has unequal sides or a side under 5 (comp leaver; the game removes the row). Added 2026-10-12.
  if (!sbCols.includes('short')) db.exec(`ALTER TABLE match_scoreboards ADD COLUMN short INTEGER NOT NULL DEFAULT 0`);
  // One group per Summary page. state: live (no logged match, waits for the log form),
  // linked (the form linked it at submit), recovery (linked at ingest to a match that
  // was already logged), ambiguous (2+ logged matches fit the Summary DATE; never lights the form).
  // filled_at: when the empty-field fill ran for this group.
  db.exec(`
    CREATE TABLE IF NOT EXISTS scoreboard_groups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      state TEXT NOT NULL CHECK(state IN ('live','linked','recovery','ambiguous')),
      match_id INTEGER REFERENCES matches(id),
      summary_mtime TEXT NOT NULL,
      last_mtime TEXT NOT NULL,
      filled_at TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_match_scoreboards_group ON match_scoreboards(group_id);
  `);

  // Addendum 3 (2026-10-09): one row per Personal-page tile, written whenever a Personal
  // page links to a match (lib/matchHeroStats.ts). stat = normalised snake_case label;
  // label as shown; unit pct | count | amount; per10 = Blizzard's "AVG PER 10 MIN"
  // (NULL when not shown); career_best = the green badge. A tile not on the page has
  // NO row; 0 is never stored for a missing tile. aim_stats_heroes slots stay as they are.
  db.exec(`
    CREATE TABLE IF NOT EXISTS match_hero_stats (
      match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      hero TEXT NOT NULL,
      stat TEXT NOT NULL,
      label TEXT NOT NULL,
      value REAL NOT NULL,
      unit TEXT NOT NULL CHECK(unit IN ('pct','count','amount')),
      per10 REAL,
      career_best INTEGER NOT NULL DEFAULT 0,
      scoreboard_id INTEGER REFERENCES match_scoreboards(id),
      PRIMARY KEY (match_id, hero, stat)
    );
  `);

  // Rank progress page (2026-10-11, Phase 1 of the rank system). The screen Overwatch shows right after
  // a competitive match, before the Summary (lib/scoreboardPages.ts normRank). One row per rank page,
  // keyed by the page id like scoreboard_rows, so the data exists before a match is linked. rank_int is
  // the 1-45 ladder of matches.player_rank AFTER the match; progress_pct is the progress inside that
  // division after the match; delta_pct is the change bar (negative on a loss), NULL when none is shown.
  // cp_* are competitive points, reward_* the "n/30" reward track, modifiers a JSON array of chip names.
  // Any value the model could not read is NULL, never 0. Heroes: one row per SR entry in the right
  // column; hero is the roster name or NULL, raw_name the text as read; sr_delta NULL = no change shown.
  // No migration: both tables are new, so CREATE IF NOT EXISTS needs no user_version step.
  db.exec(`
    CREATE TABLE IF NOT EXISTS scoreboard_ranks (
      scoreboard_id INTEGER PRIMARY KEY REFERENCES match_scoreboards(id),
      rank_int INTEGER, tier TEXT, division INTEGER,
      progress_pct INTEGER, delta_pct INTEGER,
      result TEXT CHECK(result IN ('victory','defeat','draw')),
      percentile INTEGER,
      cp_total INTEGER, cp_delta INTEGER,
      reward_progress INTEGER, reward_total INTEGER,
      modifiers TEXT NOT NULL DEFAULT '[]'
    );
    CREATE TABLE IF NOT EXISTS scoreboard_rank_heroes (
      scoreboard_id INTEGER NOT NULL REFERENCES match_scoreboards(id),
      slot INTEGER NOT NULL,
      hero TEXT,
      raw_name TEXT NOT NULL,
      sr INTEGER NOT NULL,
      sr_delta INTEGER,
      PRIMARY KEY (scoreboard_id, slot)
    );
  `);

  // Hero tile picks (2026-10-13): which Personal-page tile fills a hero's accuracy slot when the hand map
  // (HERO_TILE_MAP) does not. One row per (hero, slot); tile_label is a lowercase tile label, or NULL =
  // "None for this hero" (saved so the menu does not come back). Fixed once saved: only
  // POST /api/scoreboards/tile-picks/reset removes a row, and that refuses while the slot holds data.
  // picked_at is audit only (when Sean chose); nothing reads it. New table, no migration step.
  db.exec(`
    CREATE TABLE IF NOT EXISTS hero_tile_picks (
      hero TEXT NOT NULL,
      slot TEXT NOT NULL CHECK(slot IN ('overall','crit','extra')),
      tile_label TEXT,
      picked_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (hero, slot)
    );
  `);

  // app_settings (2026-11-08): a small key/value table for on/off switches and
  // single values that belong to no other table (the comp control arm, the hero
  // focus trial's mode flags). New table, no migration step. Values are text.
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    -- First start with matches.sens_kind in place. Rows created before this stamp keep
    -- sens_kind NULL for good (no backfill, even through an edit).
    INSERT OR IGNORE INTO app_settings (key, value) VALUES ('sens_kind_since', datetime('now'));
  `);

  // Hero focus trial (2026-11-08). One row per trial. The roster is chosen by the server at
  // start (lib/heroFocus.ts) and snapshotted in hero_focus_roster with the numbers that
  // ranked it; nothing edits it afterwards. anchor_match_id is max(matches.id) at start:
  // progress is counted by id > anchor, never by date (dates come from the client).
  // end_match_id, ended_at and end_reason are set only by an early end. New tables.
  db.exec(`
    CREATE TABLE IF NOT EXISTS hero_focus_trials (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      started_at TEXT NOT NULL DEFAULT (datetime('now')),
      anchor_match_id INTEGER NOT NULL,
      target INTEGER NOT NULL,
      block_size INTEGER NOT NULL,
      overall_wr REAL,
      ended_at TEXT,
      end_match_id INTEGER,
      end_reason TEXT
    );
    CREATE TABLE IF NOT EXISTS hero_focus_roster (
      trial_id INTEGER NOT NULL REFERENCES hero_focus_trials(id),
      role TEXT NOT NULL,
      hero TEXT NOT NULL,
      rank INTEGER NOT NULL,
      basis TEXT NOT NULL CHECK(basis IN ('rank','fill')),
      n INTEGER NOT NULL,
      win_rate REAL,
      shrunk_wr REAL,
      PRIMARY KEY (trial_id, role, hero)
    );
  `);

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
