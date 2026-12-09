// Which queue modes count toward the sensitivity study. Neutral on purpose:
// the tracker (routes/blind.ts, experiments/controller.ts) and the lab readers
// (routes/aimAnalysis.ts, scripts/nightlyAnalysis.ts) both import it, so it
// must not live in lib/blind.ts, which is study-side. See the import-boundary
// test in lab/importBan.test.ts.

// ── Queue-mode study eligibility ────────────────────────────────────────────
// Switched off 2026-09-23 at Sean's request: from now on ONLY Competitive
// matches earn a stage-test credit, for every role. Support briefly had a QP
// exception (added while support data was still thin, retired 2026-08-23 via
// commit 7d80e90 once support was on the same comp-only phase DPS already
// was) — before that, both DPS and Support QP matches credited a stage.
// matches.ts's insert and roster-recompute paths both call this at write
// time to decide whether to look up an active stage at all.
//
// The same condition also has to run at READ time: 469 blind_credits rows
// (2026-07-14 -> 2026-08-21, spanning both the pre-retirement DPS-only era
// and the brief Support-QP-exception era) were written under the old rule
// and are QP. Never delete or modify those rows — every analysis surface
// that reads blind_credits (SensAnalysis/byScale, curve fit, per-stage
// accuracy, findings/sweep, nightly report's bracket reads) calls this same
// function, joined to the match's queue_mode, to exclude them from the
// numbers without touching the rows themselves. Sean's decision 2026-09-23;
// reverse by removing the call sites that apply this filter to a read.
export function isStudyQueueMode(queueMode: string | null | undefined): boolean {
  return isComp(queueMode ?? 'comp_role');
}

// OW-0019: the old test was `!= 'qp_role'`, which counts the new qp_open as competitive.
// Same condition as isStudyQueueMode above, as a raw SQL fragment for the
// read-path queries that filter blind_credits in SQL rather than in JS
// (an in-process filter can't call a JS function from inside a prepared
// statement). Every query that interpolates this must alias the joined
// matches row as `m`. Kept textually identical to isStudyQueueMode on
// purpose — if one changes, the other must too.
export const IS_COMP_SQL = "COALESCE(m.queue_mode, 'comp_role') IN ('comp_role', 'comp_role_6v6', 'comp_open')";

// ── Queue-mode families (OW-0019) ───────────────────────────────────────────
// Five modes: Quickplay Role/Open 6v6, Competitive Role/Role 6v6/Open 6v6. Every "is this QP?"
// test goes through isQP/isComp: a bare `!== 'qp_role'` counts a Quickplay
// Open match as competitive. Mirrored on the client (client/src/types/index.ts).
export const ALL_QUEUE_MODES = ['qp_role', 'qp_open', 'comp_role', 'comp_role_6v6', 'comp_open'] as const;
export type QueueMode = (typeof ALL_QUEUE_MODES)[number];
export const isQP = (m: string | null | undefined): boolean => m === 'qp_role' || m === 'qp_open';
export const isComp = (m: string | null | undefined): boolean => m === 'comp_role' || m === 'comp_role_6v6' || m === 'comp_open';
/** Open queue: no role lock, so no role pick. */
export const isOpenQueue = (m: string | null | undefined): boolean => m === 'qp_open' || m === 'comp_open';
/** SQL for "competitive", on an unaliased matches row. */
export const COMP_SQL = "queue_mode IN ('comp_role', 'comp_role_6v6', 'comp_open')";
/** SQL for "Quickplay", on an unaliased matches row. */
export const QP_SQL = "queue_mode IN ('qp_role', 'qp_open')";
/** Player roles, in the fixed display order everywhere (OW-0019). */
export const ALL_ROLES = ['Tank', 'DPS', 'Support'] as const;
