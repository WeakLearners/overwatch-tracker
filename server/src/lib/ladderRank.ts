// One source of truth for a ladder's live rank (player_ranks).
//
// A ladder is account + slot, where slot is the role in Role Queue and 'Open'
// in Open Queue, and the role plus '6' (Tank6) in 6v6 Role Queue (the same key the client's ladderFor builds). Only competitive
// matches (comp_role, comp_role_6v6, comp_open) belong to a ladder. The live rank is the
// player_rank of the newest comp match on the slot, so every path that can
// set matches.player_rank calls this afterwards. It never moves the rank from
// an older match, and it leaves the hand-set drum alone when the newest
// match has no rank (placements, rank-less saves).
import type { DatabaseSync } from 'node:sqlite';
import { isComp, COMP_SQL } from './queueMode';

/** SQL for a match's ladder slot. Matches share this with the rank-outcome walk. */
export const LADDER_SLOT_SQL = ladderSlotSql('queue_mode', 'role');

/** Slot of a ladder, in JS. Mirrors ladderSlotSql: 'Open', a role ('Tank'), or a 6v6 Role Queue role ('Tank6'). */
export function ladderSlot(queueMode: string | null | undefined, role: string): string {
  return queueMode === 'comp_open' ? 'Open' : queueMode === 'comp_role_6v6' ? `${role}6` : role;
}
/** SQL for a match's ladder slot. Pass the column expressions ('m.queue_mode', 'm.role') when the row is aliased. */
export function ladderSlotSql(queueCol: string, roleCol: string): string {
  return `CASE WHEN ${queueCol} = 'comp_open' THEN 'Open' WHEN ${queueCol} = 'comp_role_6v6' THEN ${roleCol} || '6' ELSE ${roleCol} END`;
}

/** Move player_ranks to this match's player_rank when it is the newest comp match on its ladder. Returns true when player_ranks changed. */
export function syncLadderRank(db: DatabaseSync, matchId: number | bigint | string): boolean {
  const m = db.prepare(`
    SELECT id, COALESCE(account, '') AS account, ${LADDER_SLOT_SQL} AS slot, queue_mode, date, COALESCE(time, '') AS time, player_rank
    FROM matches WHERE id = ?
  `).get(Number(matchId)) as { id: number; account: string; slot: string; queue_mode: string | null; date: string; time: string; player_rank: number | null } | undefined;
  if (!m || m.player_rank == null || !isComp(m.queue_mode)) return false;
  const newer = db.prepare(`
    SELECT 1 FROM matches
    WHERE ${COMP_SQL} AND COALESCE(account, '') = :account AND ${LADDER_SLOT_SQL} = :slot
      AND (date, COALESCE(time, ''), id) > (:date, :time, :id)
    LIMIT 1
  `).get({ account: m.account, slot: m.slot, date: m.date, time: m.time, id: m.id });
  if (newer) return false;
  return db.prepare(`
    INSERT INTO player_ranks (account, role, rank) VALUES (:account, :slot, :rank)
    ON CONFLICT(account, role) DO UPDATE SET rank = :rank WHERE rank IS NOT :rank
  `).run({ account: m.account, slot: m.slot, rank: m.player_rank }).changes > 0;
}

/** The ladder a match sits on, read before a delete or an edit can move it. Null when the match is missing or not competitive. */
export function ladderOf(db: DatabaseSync, matchId: number | bigint | string): { account: string; slot: string } | null {
  const m = db.prepare(`
    SELECT COALESCE(account, '') AS account, ${LADDER_SLOT_SQL} AS slot, queue_mode FROM matches WHERE id = ?
  `).get(Number(matchId)) as { account: string; slot: string; queue_mode: string | null } | undefined;
  if (!m || !isComp(m.queue_mode)) return null;
  return { account: m.account, slot: m.slot };
}

/** Re-sync a slot after its newest match was deleted or moved away. player_ranks follows the newest comp match left on the slot. A newest match with no rank leaves the stored rank alone. Returns true when player_ranks changed. */
export function resyncLadderSlot(db: DatabaseSync, ladder: { account: string; slot: string } | null): boolean {
  if (!ladder) return false;
  const newest = db.prepare(`
    SELECT id FROM matches
    WHERE ${COMP_SQL} AND COALESCE(account, '') = :account AND ${LADDER_SLOT_SQL} = :slot
    ORDER BY date DESC, COALESCE(time, '') DESC, id DESC
    LIMIT 1
  `).get(ladder) as { id: number } | undefined;
  return newest ? syncLadderRank(db, newest.id) : false;
}

/**
 * The rank a new match records, taken from the ladder the match was really played on.
 * The log form sends the rank of the ladder its selector showed (`rank_ladder`). When the hero logged
 * belongs to another ladder (selector left on Support, hero is DPS), those numbers are the wrong ladder's.
 * Then the start rank is the stored current rank of (account, the hero's role), and the end rank is that
 * plus the move Sean entered on the form (end - start), clamped to 1-45. A ladder with no stored rank
 * records no rank. Without `rank_ladder`, or on a matching ladder, the sent values pass through unchanged.
 */
export function resolveMatchRank(db: DatabaseSync, m: {
  queue_mode?: string | null; role?: string | null; account?: string | null; placement?: unknown;
  rank_ladder?: unknown; player_rank?: number | null; player_rank_start?: number | null;
}): { player_rank: number | null; player_rank_start: number | null; corrected: boolean } {
  const sent = { player_rank: m.player_rank ?? null, player_rank_start: m.player_rank_start ?? null, corrected: false };
  const qm = m.queue_mode ?? 'comp_role';
  if (typeof m.rank_ladder !== 'string' || m.placement || !isComp(qm) || !m.role) return sent;
  const slot = ladderSlot(qm, m.role);
  if (m.rank_ladder === slot) return sent;
  const cur = (db.prepare('SELECT rank FROM player_ranks WHERE account = ? AND role = ?').get(m.account ?? '', slot) as { rank: number | null } | undefined)?.rank ?? null;
  if (cur == null) return { player_rank: null, player_rank_start: null, corrected: true };
  const move = sent.player_rank != null && sent.player_rank_start != null ? sent.player_rank - sent.player_rank_start : 0;
  return { player_rank: Math.min(45, Math.max(1, cur + move)), player_rank_start: cur, corrected: true };
}
