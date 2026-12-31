# Scoreboard OCR reader

Screenshots of the post-match pages are read on this Mac with Apple Vision. The Claude plan reader (`claude -p`) is the fallback. The paid API is never used.

## How it works

1. `tools/scoreboard-ocr/main.swift` is a small Swift helper (Apple Vision `VNRecognizeTextRequest`, accurate level). It finds the game picture inside the screenshot (at most 2560 px wide at the left edge, from the first non-black row) and ignores the other desktop windows. It can crop and upscale a rectangle, binarise the near-white digits, return the mean colour of a rectangle and return digit-shaped blobs.
2. `server/src/lib/scoreboardOcr/` holds the parsers. Each parser finds values next to their label words, snaps names to the hero, map and tile-label lists, and checks arithmetic (a total against its average per 10 minutes, a hero percent against its play time, a game mode against its map). A check that fails is a decline, not a guess.
3. `detect.ts` takes the page type from the LIT tab (colour) and the words only that page holds.
4. `reader.ts` is the `ocr` reader. It uses OCR for page types listed in `OCR_PASSED_PAGES` (`index.ts`, the one place) and the plan reader for every other page, for any decline, for a missing helper and for a helper that fails or times out (15 s for one helper call and 30 s in all for one image: each helper call gets only the time that is left of the 30 s, so the worst case is 30 s, then the plan reader starts).

`SCOREBOARD_READER`: `ocr` (default), `cli` (plan reader only), `api` (ignored unless `SCOREBOARD_ALLOW_API=1`).

## Build and deploy

    tools/scoreboard-ocr/build.sh        # about 40 s, needs swiftc (Xcode command line tools); output tools/scoreboard-ocr/bin/ (not committed)

The prod checkout (`~/Code/overwatch-prod`, port 3001) needs its own build after a deploy: run `tools/scoreboard-ocr/build.sh` there once. Until it exists the reader logs one line (`OCR helper not available`) and uses the plan reader, so a missing binary never breaks a read. `OCR_BIN` pins another path.

## Rank page (live: in `OCR_PASSED_PAGES`)

`rank.ts` reads both layouts (October: RANK PROGRESS bar with chips; December: DRIVE SCORE or FAME SCORE and an n/30 PROGRESS line). Placement pages ("PREDICTED RANK") and any page without the RANK PROGRESS line decline. This page fills `player_rank`, so a wrong value is worse than a decline:

- Rank name, progress, percentile, reward line, bar change chip, points total and points tag are each read twice (whole panel and a crop of their own) and must agree. The division digit in the emblem is a third read. Modifier chips are read in four passes and a chip counts only when two saw it. Chip text that is not a known chip declines.
- The hero SR list: labels are found in three passes, every SR number needs a label, and the SR digits are counted as blobs (a glare over the number declines). The count must equal the digits read, or be one more when that extra blob is the rank icon. The icon is the leftmost blob at 0 px from the crop's left edge, 13 to 18 px wide and 23 to 25 px tall (measured on all 166 read boards, white and grey heroes: always at 0 px, 23 to 24 px tall); a blob counts as the icon only at 2 px or less. The first digit of a 4-digit value sits at 3 to 9 px (a "2" at 3 to 5 px, a "1" at 5 to 9 px), and of a 3-digit value at 20 px or more, so the narrowest gap between the two groups is 3 px, and no leading digit sits at 2 px or less. What the guard covers: a digit that BOTH reads dropped, when the lost digit is the first digit of a 4-digit value (1133 read as 133, 2461 read as 461), makes one blob too many with no icon shape, and declines. What it does not cover: a dropped digit that leaves the blob count equal to the digits read (for example a middle digit lost together with a merged pair of blobs), and a hero whose blobs cannot be seen at all, where only the two Vision reads stand. A grey hero (not played) has no near-white blobs; its blobs come from a lower cut-off, and there only MORE blobs than digits decline (digits can merge at that cut-off). Limit: a grey hero with no blob even at the lower cut-off has only the two Vision reads. On the 224 stored boards this check declines no board that the earlier check read (166 read, 58 declined, both before and after). The change number is read by digit shape (`rankDigitTemplates.json`) and by Vision twice; the sign comes from the colour (green gain, red loss) and is checked against the arrow shape and against the result (a gain on a lost match declines).
- The points tag names its cause ("VICTORY: +10", "NEW MAP: +10", "PROGRESS COMPLETION: +100"). A defeat has no tag: `points_change` is then empty (the stored readings invented "-100" there; the small "100" under the total is a fixed number).
- A DEMOTION PROTECTION banner has no change chip: `change_text` is empty (the stored readings copied the progress value there).

## Teams page (live: in `OCR_PASSED_PAGES`)

`teams.ts` finds every row by its role icon (one icon per player row; shield = tank, three bullets = damage, plus = support), so a missed name or number cannot drop a row. The role comes from the icon shape (size rule and a bitmap match against `roleTemplates.json`, which must agree), never from the row position: stored readings that assume the 1-2-2 / 2-2-2 position pattern are wrong on open-queue boards. The table has two sizes (5v5 and 6v6, found from the header words DMG, H, MIT) and its icon column is found from the icons themselves. The six numbers are read by digit shape (nearest labelled sample, `digitTemplatesLow.json`, cut-off 150) and cross-checked with Vision.

**Other players' names are not read and not stored** (owner decision, 2026-12-31: the app has no use for them). The parser returns `player_name: ''` for every row except the player's own. The own row is the brightest row of the top team AND its name, read four ways (whole panel, a crop at 4x, two de-slanted crops; two must agree, and one read of another account declines), is one of the known account names. That name is written as the exact account name, because the match to a logged match needs it. No name read runs on any other row, which also made the page about twice as fast (see "Accuracy"). The old guard "two top-team rows read as account names" is gone: it needed the other names. The guard now is the highlight: the own row must be clearly the brightest row of the top team (a margin of 6%), and the name of that row must read as an account. A teammate can have a name equal to an account name (one stored board, a dismissed hand-saved board, has exactly that): with a clear highlight the own row is still the right one, with an unclear highlight the page declines (both cases are tested). `compare.ts` does not compare other names (the parser does not return them); the own name and `is_self` stay compared.

The same rule holds for the Claude plan reader. It must still read names, because it finds the own row by name (its highlight guess is not trusted). `scoreboardNames.ts` (`scrubOtherNames`) removes every other name in `processTeams`, right after the own row is resolved and before anything is stored, so both readers pass the same place. `scoreboard_rows.player_name` is `''` for other rows (the column is NOT NULL) and `raw_json` holds no other name.

What later steps do with blank names:

- `rematchRecent` (late linking) uses the stored own row (`is_self`) and its name: no change.
- `recomputeScoreboards` finds the own row again by name: the own name is still stored, so it works. An old board that still has every name works as before.
- Copy check (`findCopyOf`) compares numbers only.
- `reresolveSelfErrors` replays `raw_json` of a board whose own row was NOT resolved (a new or misread account name). That board has no stored rows, and its `raw_json` keeps the names until it resolves, because the replay needs them. Names then remain only on a board that is still an unresolved `error`.
- Every way the names of such a board are removed (all call `scrubBoardNames` in `scoreboardNames.ts`, the one function for a board that leaves status `error`, in the same savepoint as the status change, so the names and the status change together or not at all; each path has a test):
  1. the board resolves (the replay stores the scrubbed copy);
  2. Dismiss by hand (`POST /api/scoreboards/:id/dismiss`);
  3. Reset all (`resetCurrentMatch`);
  4. a match is saved by hand and its failed pages are settled (`settleFailedPages`);
  5. the old layout migration script (`scripts/migrateScoreboardLayout.ts`), when it dismisses a board with a missing file.
  A board that fails the row-count check stores no name at all (nothing re-resolves it). Any other code that moves a board out of `error` must call `scrubBoardNames`.
- Names already in the database are NOT deleted by this change. Removing them is a separate data decision.

Accuracy of the Teams reading (held-out part, fixed split, 79 boards; 4th use of this part, said here and in the queue item): 74 boards read, 5 declined (6.3%). 7411 fields compared, 7352 equal to the stored readings (99.2%). Differences: role 45, own name 13, one `mit`. After the image check the OCR is wrong on none of them: all 45 role rows were viewed one by one (icon strips at 4x, labels hidden) and the icon agreed with the OCR every time, never with the stored reading (stored readings follow the position pattern); the 13 own-name differences are stored typos of an account name (LINK for LINX, PINK for PINX, WIMX or WINK for WINX), the OCR returns the exact account name; the `mit` value was viewed (18,280, stored 10,280). `is_self` equals the stored rows on all 74 boards. Time on a cold cache with 4 processes (tune part, 198 boards): 3.7 s per image before, 1.7 s after. Re-run `trainTeams.ts` after a game update that changes the table.

## Checks that decline

A check that fails is a decline, never a guess. In particular:

- A Summary total (elims, assists, deaths) is stored only when its AVG PER 10 MIN line is read and fits it. No average line: decline.
- A Summary score must agree with its result word (more points for us = victory, fewer = defeat, equal = draw).
- A Personal tile is stored only with its average line read and consistent with the value and the shared play time. Ratio tiles (`NOT_PER_TIME` in `personal.ts`) are the exception by design.
- Some percent tiles are drawn WITHOUT an average line (seen on the images: AIRTIME PERCENTAGE, DIRECT HIT ACCURACY, the helix rocket, binding chain and sleep dart accuracies, and CRITICAL HIT ACCURACY for Cassidy, Reaper, Soldier: 76 and Ashe only; list `NO_AVG_BY_DESIGN`, hero list `CRIT_NO_AVG_HEROES` from the stored readings: those four never have the line, Kiriko, Shion, Sombra and Tracer always do. Another hero, or the ALL HEROES page, with no line declines). They are proven by a second read of the value at another scale and a 0 to 100 percent range.
- PERCENT PLAYED and PLAY TIME of the hero tile have no average line. They are read twice (two crops), must agree, must have the strict format (`NN%` from 0 to 100, `mm:ss`), and PLAY TIME must also fit every count tile (value x 600 / average). Both are returned as the first two tiles, in the stored format, and reach `match_hero_stats` (`play_time`, `percent_played`).

## Go live and rewind

Every reading by the OCR reader carries `"reader":"ocr"` in `raw_json` (Claude readings carry no marker). Nothing else reads the key.

Two servers open the SAME database file: the prod server (port 3001, launchd job `com.overwatch.prod`, set by `OVERWATCH_DB_PATH` in its plist) and the dev server (launchd job `com.overwatch.dev`, whose default path is the same file). In every command below, `DB` is that file. Set it in the shell first (it works in any folder, and needs no path written here):

    DB=$(/usr/libexec/PlistBuddy -c 'Print :EnvironmentVariables:OVERWATCH_DB_PATH' ~/Library/LaunchAgents/com.overwatch.prod.plist)

Go live, in this order. Each step names its folder.

1. Back up the database just before go-live, with SQLite and not a file copy (a copy of `.db`, `-wal` and `-shm` can be out of step while the server writes). The name holds the date AND the time, and the command stops if the name exists, so it can never overwrite an earlier rewind point. Folder: any.

        BK="$(dirname "$DB")/backups/overwatch-pre-ocr-$(date +%Y-%m-%d-%H%M%S).db"
        mkdir -p "$(dirname "$BK")" && test ! -e "$BK" && sqlite3 "$DB" ".backup '$BK'" && echo "$BK"

   Write down the printed name. It is the data rewind point.
2. Deploy the code first (the normal deploy of the prod checkout). `SCOREBOARD_READER` stays unset or `ocr`.
3. Build the helper in the prod checkout, after the deploy (the build needs the deployed `main.swift` and `build.sh`). Folder: the prod checkout (the `WorkingDirectory` of `com.overwatch.prod`): `tools/scoreboard-ocr/build.sh`. Until it exists every image goes to the plan reader, which is safe. No restart is needed after this step, because the helper is checked on each image.
4. Prove OCR is live. After the next screenshot is processed, run in any folder. It shows the Teams rows OCR wrote and their names: the own row has the account name, every other row has an empty `player_name`.

        sqlite3 -readonly "$DB" "SELECT s.id, s.page_type, s.status, r.team, r.is_self, r.player_name FROM match_scoreboards s LEFT JOIN scoreboard_rows r ON r.scoreboard_id = s.id WHERE s.raw_json LIKE '%\"reader\":\"ocr\"%' AND s.page_type = 'teams' ORDER BY s.id DESC, r.team DESC, r.slot LIMIT 12"

   No row with the marker on a new image means the plan reader read it (see the server log line `OCR declined` or `OCR helper not available`).

What can be undone, and how. OCR Summary, Rank and Teams rows can be undone ONLY by restoring the backup of step 1: the re-read script skips them (a Summary re-read would open a new group, and Rank and Teams rows are not covered by it). The restore loses every row written after the backup. Only Personal rows can be re-read with the plan reader. Names that the change removed from new rows cannot come back (that is its purpose).

Fastest stop, no code change, no data change. Folder: the prod checkout. Set `SCOREBOARD_READER=cli` in `server/.env`, then restart `com.overwatch.prod`. New images go to the plan reader. Rows already written stay.

### Restore the backup (data rewind)

`BK` is the backup file printed in step 1. Folder: any. Check that both variables are set before step 1 (`echo "$DB" "$BK"`).

1. Stop both servers, because both hold the file open: `launchctl bootout gui/$(id -u)/com.overwatch.prod` and `launchctl bootout gui/$(id -u)/com.overwatch.dev`.
2. Fold the old `-wal` file into the present database, so the copy you keep is complete: `sqlite3 "$DB" "PRAGMA wal_checkpoint(TRUNCATE)"`. It prints three numbers. The FIRST must be `0`. Do not go on to step 3 until it is `0`. If the first number is `1`, a process still holds the file: run the command again after every process that uses the file has stopped (check with `lsof "$DB"`), and do not go on to step 4 before it prints `0`.
3. Keep the present database under a dated name. Do not delete it: `mv "$DB" "$DB.before-restore-$(date +%Y-%m-%d-%H%M%S)"`.
4. Only now remove the old `-wal` and `-shm` files of the moved database: `rm -f "$DB-wal" "$DB-shm"`.
5. Copy the backup in place: `cp "$BK" "$DB"`.
6. Check it. The first line must print `ok`; the two counts must equal the counts of the backup: `sqlite3 "$DB" "PRAGMA integrity_check; SELECT COUNT(*) FROM matches; SELECT COUNT(*) FROM match_scoreboards;"` and the same query on `"$BK"`.
7. Start both servers: `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.overwatch.prod.plist` and `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.overwatch.dev.plist`.
8. Check one known row: `sqlite3 -readonly "$DB" "SELECT COUNT(*) FROM match_scoreboards WHERE raw_json LIKE '%\"reader\":\"ocr\"%'"` must print the same number as for the backup (0 for a backup made before go-live).

### Re-read Personal rows with the plan reader (optional)

- List the rows OCR wrote (read-only; the script opens the file read-only and refuses a missing path). Folder: `server` of the prod checkout: `OVERWATCH_DB_PATH="$DB" npx tsx --experimental-sqlite src/scripts/reparseScoreboards.ts --ocr-marked`.
- Re-read them, Personal pages only. Run it on a COPY of the database first and compare. Folder: `server`: `OVERWATCH_DB_PATH=/path/to/COPY.db npx tsx --experimental-sqlite src/scripts/reparseScoreboards.ts --ocr-marked --apply`. It refuses to run unless `OVERWATCH_DB_PATH` is set, so it never reaches the live database by default.
  - Summary rows (and every other page type) are skipped, and each skipped id is printed with the reason.
  - A Personal row is re-read in its own group and match. The match's `match_hero_stats` rows are rebuilt from the new reading.
  - It does NOT replace values that were already copied into `aim_stats` (the copy only fills empty columns). Only the restore above removes those.

## Accuracy harness

`server/src/lib/scoreboardOcr/harness.ts` compares a parser with the stored readings of a COPY of the database (it refuses the live path). The split is fixed: a board is held out when `hash(group id or board id) mod 10 < 3`. Never tune on the held-out part. Stored readings came from a Claude model and are a reference, not ground truth: disagreements are checked against the image.

The comparison skips nothing. For Summary every field of the stored shape is compared twice: `raw:<field>` (the exact stored text, trimmed) and `<field>` (the value the app uses, after `normSummary`). For Personal every tile is matched by label (nothing reads tile order) and compared on label, value, per10 (the words "AVG PER 10 MIN:" cut off, because older stored readings keep them), career best, and as the `match_hero_stats` row that `tilesToRows` builds. Known format differences are listed, not hidden: the OCR writes map names without accents (PARAISO, stored PARAÍSO; the app folds both), and an older stored per10 with the words in it gives a NULL per10 in the app while the OCR gives the number (`row_per10_stored_has_prefix`).

## Tests

`ocr.test.ts` runs the parsers and the reader choice on synthetic OCR JSON. It makes no Vision call.

## Live-path check

`liveCheck.ts` runs the real reader (detection, parser, fallback) over every stored image of a database copy, with the helper's own engine and cache (`cachedEngine`, so tint and glyph jobs are cached like the live ones), the account names, and the passed pages (Teams included once it is in the list; `LIVE_TEAMS=1` adds it for a trial before it is listed). It also flags a Teams reading that returns any other player's name. Result of 2026-12-31 (database copy, 1,616 stored images, 69 image files no longer on disk, 4 helper processes, no reader error): no board came back with a wrong page type. Ten boards differ from the stored page type, and the OCR is right on all ten: eight old Teams boards stored without a page type (matched or dismissed), and two Personal pages stored as "not a scoreboard" (viewed). No Teams reading returned another player's name. Of the 277 boards stored as Teams, 239 were read by OCR and 38 went to the plan reader (a decline). Of the 224 stored as Rank, 166 were read by OCR and 58 went to the plan reader.

## Prod note

`update-prod.sh` fast-forwards and rolls back with `git reset --hard`; neither removes the ignored `tools/scoreboard-ocr/bin/`. Build it once in the prod checkout. Rebuild when `main.swift` changes (the deploy does not).
