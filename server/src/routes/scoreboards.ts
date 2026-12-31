import { Router } from 'express';
import { getDb } from '../db/schema';
import { organizeBoard } from '../lib/scoreboardOrganize';
import { scoreboardDir, getUnreadCount, getSkippedCount, clearUnread, readNow, rescanNow, isReading } from '../lib/scoreboardWatcher';
import { resetCurrentMatch, resetRows } from '../lib/scoreboardReset';
import { inFlightCount } from '../lib/scoreboardStage';
import { scrubBoardNames, inSavepoint } from '../lib/scoreboardNames';
import { REMATCH_GRACE_MIN, recheckGroup, reresolveSelfErrors } from '../lib/scoreboard';
import { syncMatchHeroStats } from '../lib/matchHeroStats';
import { computeStage } from '../lib/scoreboardStage';
import { listPicks, savePick, resetPick, isSlot } from '../lib/heroTilePicks';
import { normTileLabel, clientOverrides } from '../lib/heroTileLabels';
import { buildFill, linkGroup, syncLeaverFromBoard, TEAMS_ONLY, type GroupRow } from '../lib/scoreboardPages';

/** Folder to file images into; null (SCOREBOARD_DIR unset) skips filing. */
const organize = (db: ReturnType<typeof getDb>, id: number) => { const r = scoreboardDir(); if (r) organizeBoard(db, id, r); };

// Attach and dismiss also move the file (scoreboardOrganize.ts).
// Scoreboard screenshot ingest, read side + the one manual write (attach an
// unmatched image to a logged match). Never touches the matches table.
const router = Router();

// The "scoreboard received" light. Green while the newest group is live (a Summary
// page arrived, no logged match fits it) and its last page is younger than
// REMATCH_GRACE_MIN, the same grace the unmatched list uses. `fill` is the ready
// payload for the log form: the server owns the tile map, the client only applies it.
// `stage` (+ reading, pages, reason, ignored) is the pipeline stage for the light's
// dot and text (lib/scoreboardStage.ts); it never changes `light` or `fill`.
function livePayload(db: ReturnType<typeof getDb>) {
  const cutoff = new Date(Date.now() - REMATCH_GRACE_MIN * 60_000).toISOString();
  const g = db.prepare(`SELECT * FROM scoreboard_groups WHERE state = 'live' AND last_mtime >= ? ORDER BY summary_mtime DESC, id DESC LIMIT 1`).get(cutoff) as unknown as GroupRow | undefined;
  // unread: new images the watcher counted but did not read (Read button). resettable: images "Reset all" would move to _trash.
  const dir = scoreboardDir();
  const unread = getUnreadCount();
  const resettable = unread + (dir ? resetRows(db, dir).length : 0);
  const fill = g ? buildFill(db, g.id) : null;
  const stage = computeStage(db, g ?? null, fill?.pages ? { summary: fill.pages.summary, teams: fill.pages.teams, personal: fill.pages.personal.length } : null);
  const skipped = getSkippedCount();
  if (!g) return { light: 'off', group_id: null, fill: null, unread, skipped, resettable, ...stage };
  return { light: 'green', group_id: g.id, fill, unread, skipped, resettable, ...stage };
}
router.get('/live', (_req, res) => { res.json(livePayload(getDb())); });

// "Read" button: the watcher only counts new images; this starts the vision reads now. Answers when the pass ends.
router.post('/read', async (_req, res) => {
  const dir = scoreboardDir();
  if (!dir) { res.status(409).json({ error: 'SCOREBOARD_DIR is not set' }); return; }
  const r = await readNow(getDb(), dir);
  if (!r) { res.status(409).json({ error: 'A read is already running' }); return; }
  res.json(livePayload(getDb()));
});

// "Recheck" button: rescan the share for images not yet known. Clears the watcher's skip lists, counts only, and
// never reads, moves or deletes (lib/scoreboardWatcher.ts rescanNow). Works on the dev server too, which has no timer.
router.post('/rescan', async (_req, res) => {
  const dir = scoreboardDir();
  if (!dir) { res.status(409).json({ error: 'SCOREBOARD_DIR is not set' }); return; }
  const r = await rescanNow(getDb(), dir);
  if (!r) { res.status(409).json({ error: 'A read is already running; try again in a moment' }); return; }
  if (r.error) { res.status(502).json({ error: `Cannot list the share: ${r.error}` }); return; }
  res.json(livePayload(getDb()));
});

// "Reset all" button: moves the current unsaved match's screenshots to _trash/ and dismisses their rows.
// Scope rule: lib/scoreboardReset.ts. Refused while a read runs (a vision call would write a row for a moved file).
router.post('/reset', (_req, res) => {
  const dir = scoreboardDir();
  if (!dir) { res.status(409).json({ error: 'SCOREBOARD_DIR is not set' }); return; }
  if (isReading() || inFlightCount() > 0) { res.status(409).json({ error: 'Screenshots are being read; try again in a moment' }); return; }
  const db = getDb();
  const r = resetCurrentMatch(db, dir);
  clearUnread(); // the next poll recounts
  res.json({ ...r, live: livePayload(db) });
});

// Tile picks: which Personal-page tile fills a hero's accuracy slot when the hand map does not.
// GET lists them with their form labels (every surface that shows a slot label reads this). POST saves
// one from a group's menu and returns the fresh /live payload so the form fills at once. A saved pick is
// fixed: POST on a taken slot is 409, and /reset (no UI) refuses while logged rows hold a value there.
router.get('/tile-picks', (_req, res) => { res.json({ picks: listPicks(getDb()) }); });
router.post('/tile-picks', (req, res) => {
  const db = getDb();
  const { group_id, hero, slot, tile_label } = (req.body ?? {}) as { group_id?: unknown; hero?: unknown; slot?: unknown; tile_label?: unknown };
  if (typeof hero !== 'string' || !isSlot(slot) || !(tile_label === null || typeof tile_label === 'string') || !Number.isInteger(group_id)) {
    res.status(400).json({ error: 'group_id, hero, slot and tile_label (string or null) are required' }); return;
  }
  if (clientOverrides(hero, slot)) { res.status(409).json({ error: 'The app already names that slot for this hero; it takes no pick' }); return; }
  const fill = buildFill(db, group_id as number);
  const fh = fill?.heroes.find(h => h.hero === hero);
  const options = fh?.pickable[slot];
  if (!fh || !options) { res.status(409).json({ error: 'That slot has no menu for this hero in this group' }); return; }
  if (tile_label !== null && !options.some(o => normTileLabel(o.label) === normTileLabel(tile_label))) { res.status(400).json({ error: 'That tile is not on the hero page' }); return; }
  if (!savePick(db, hero, slot, tile_label)) { res.status(409).json({ error: 'That slot already has a saved pick' }); return; }
  res.json(livePayload(db));
});
router.post('/tile-picks/reset', (req, res) => {
  const { hero, slot } = (req.body ?? {}) as { hero?: unknown; slot?: unknown };
  if (typeof hero !== 'string' || !isSlot(slot)) { res.status(400).json({ error: 'hero and slot are required' }); return; }
  const r = resetPick(getDb(), hero, slot);
  if (!r.ok) { res.status(r.status).json({ error: r.error }); return; }
  res.json({ ok: true });
});

// "Re-read the scoreboard" button. Re-decides the stored group from its saved Summary
// reading (recheckGroup, one transaction, no vision call, no backup) and returns the
// fresh /live payload. A group already linked to a logged match is refused.
router.post('/groups/:id/recheck', (req, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const g = Number.isInteger(id) ? db.prepare(`SELECT state FROM scoreboard_groups WHERE id = ?`).get(id) as { state: string } | undefined : undefined;
  if (!g) { res.status(404).json({ error: 'Group not found' }); return; }
  if (g.state === 'linked') { res.status(409).json({ error: 'That group is already linked to a logged match' }); return; }
  try { recheckGroup(db, id); } catch (e) { res.status(409).json({ error: (e as Error).message }); return; }
  res.json(livePayload(db));
});

// Re-run the self-row check on stored Teams pages that errored with "self row: ..." (a name misread by one letter).
// No vision call: it reads the saved raw_json. Pages that still fail stay as they are. Never touches the matches table.
router.post('/reresolve-self', async (_req, res) => {
  try {
    const results = await reresolveSelfErrors(getDb());
    res.json({ checked: results.length, fixed: results.filter(r => r.after !== 'error').length, results });
  } catch (e) { res.status(500).json({ error: (e as Error).message }); }
});

// Unmatched / error images plus a count of ignored non-scoreboard images, and
// per image the recent logged matches that could be picked in "attach to match".
router.get('/unmatched', (_req, res) => {
  const db = getDb();
  const items = db.prepare(`
    SELECT s.id, s.file_path, s.file_mtime, s.status, s.reason,
           (SELECT player_name FROM scoreboard_rows r WHERE r.scoreboard_id = s.id AND r.is_self = 1) AS self_name,
           (SELECT hero FROM scoreboard_rows r WHERE r.scoreboard_id = s.id AND r.is_self = 1) AS self_hero,
           (SELECT role FROM scoreboard_rows r WHERE r.scoreboard_id = s.id AND r.is_self = 1) AS self_role,
           (SELECT COUNT(*) FROM scoreboard_rows r WHERE r.scoreboard_id = s.id) AS row_count
    FROM match_scoreboards s
    WHERE s.status IN ('unmatched', 'error')
      AND NOT (s.group_id IS NOT NULL AND EXISTS (SELECT 1 FROM scoreboard_groups g WHERE g.id = s.group_id AND g.state = 'live' AND g.last_mtime >= ?))
    ORDER BY s.file_mtime DESC
  `).all(new Date(Date.now() - REMATCH_GRACE_MIN * 60_000).toISOString()) as any[];
  const matches = db.prepare(`
    SELECT m.id, m.date, m.time, m.hero, m.role, m.map, m.account, m.win
    FROM matches m
    WHERE NOT EXISTS (SELECT 1 FROM match_scoreboards s WHERE s.match_id = m.id AND ${TEAMS_ONLY})
    ORDER BY m.id DESC LIMIT 40
  `).all();
  const ignored = (db.prepare(`SELECT COUNT(*) n FROM match_scoreboards WHERE status IN ('not_scoreboard', 'dismissed')`).get() as { n: number }).n;
  res.json({
    items: items.map(i => ({ ...i, file_name: String(i.file_path).split('/').pop() })),
    matches,
    ignored,
  });
});

// Full parsed rows for one logged match (consumer for every scoreboard_rows column).
router.get('/by-match/:matchId', (req, res) => {
  const db = getDb();
  const sb = db.prepare(`SELECT id, file_mtime, status FROM match_scoreboards s WHERE s.match_id = ? AND ${TEAMS_ONLY} AND s.status = 'matched' ORDER BY s.id LIMIT 1`).get(Number(req.params.matchId)) as any;
  if (!sb) { res.status(404).json({ error: 'No scoreboard for that match' }); return; }
  const rows = db.prepare(`
    SELECT team, slot, is_self, role, hero, player_name, e, a, d, dmg, h, mit
    FROM scoreboard_rows WHERE scoreboard_id = ? ORDER BY team DESC, slot
  `).all(sb.id);
  res.json({ ...sb, rows });
});

router.post('/:id/attach', (req, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const matchId = Number((req.body ?? {}).match_id);
  if (!Number.isInteger(id) || !Number.isInteger(matchId)) { res.status(400).json({ error: 'match_id required' }); return; }
  const sb = db.prepare(`SELECT id, status, page_type, group_id FROM match_scoreboards WHERE id = ?`).get(id) as any;
  if (!sb) { res.status(404).json({ error: 'Scoreboard not found' }); return; }
  if (sb.status !== 'unmatched') { res.status(409).json({ error: `Scoreboard is ${sb.status}, not unmatched` }); return; }
  if (!db.prepare(`SELECT 1 FROM matches WHERE id = ?`).get(matchId)) { res.status(404).json({ error: 'Match not found' }); return; }
  const isTeams = sb.page_type == null || sb.page_type === 'teams';
  if ((isTeams || sb.group_id != null) && db.prepare(`SELECT 1 FROM match_scoreboards s WHERE s.match_id = ? AND ${TEAMS_ONLY}`).get(matchId)) { res.status(409).json({ error: 'That match already has a scoreboard' }); return; }
  if (sb.group_id != null) {
    // Any page of a group moves the whole group: Summary, Teams and every Personal page.
    linkGroup(db, sb.group_id, matchId, 'linked', 'attached by hand');
    const ids = db.prepare(`SELECT id FROM match_scoreboards WHERE group_id = ? AND status = 'matched'`).all(sb.group_id) as { id: number }[];
    for (const r of ids) organize(db, r.id);
    res.json({ ok: true });
    return;
  }
  db.prepare(`UPDATE match_scoreboards SET match_id = ?, status = 'matched', reason = 'attached by hand' WHERE id = ?`).run(matchId, id);
  syncMatchHeroStats(db, matchId);
  syncLeaverFromBoard(db, matchId);
  organize(db, id); // moves to the date folder; skipped (and retried by the watcher) if the file is under 60 s old
  res.json({ ok: true });
});

// Hide a duplicate / unwanted image. The row stays so the watcher (which skips
// any file_path it has a row for) never spends a vision call on it again.
router.post('/:id/dismiss', (req, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) { res.status(400).json({ error: 'bad id' }); return; }
  const sb = db.prepare(`SELECT id, status FROM match_scoreboards WHERE id = ?`).get(id) as any;
  if (!sb) { res.status(404).json({ error: 'Scoreboard not found' }); return; }
  if (sb.status !== 'unmatched' && sb.status !== 'error') { res.status(409).json({ error: `Scoreboard is ${sb.status}, only unmatched or error can be dismissed` }); return; }
  // an unresolved Teams board kept its names for a re-resolve; a dismissed board is never re-resolved. One unit: names gone and status changed together.
  inSavepoint(db, () => { scrubBoardNames(db, id); db.prepare(`UPDATE match_scoreboards SET status = 'dismissed', reason = 'dismissed by hand' WHERE id = ?`).run(id); });
  organize(db, id);
  res.json({ ok: true });
});

export default router;
