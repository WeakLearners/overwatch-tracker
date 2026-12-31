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
- The hero SR list: labels are found in three passes, every SR number needs a label, and the SR digits are counted as near-white blobs (a glare over the number declines). The change number is read by digit shape (`rankDigitTemplates.json`) and by Vision twice; the sign comes from the colour (green gain, red loss) and is checked against the arrow shape and against the result (a gain on a lost match declines).
- The points tag names its cause ("VICTORY: +10", "NEW MAP: +10", "PROGRESS COMPLETION: +100"). A defeat has no tag: `points_change` is then empty (the stored readings invented "-100" there; the small "100" under the total is a fixed number).
- A DEMOTION PROTECTION banner has no change chip: `change_text` is empty (the stored readings copied the progress value there).

## Teams page (live: in `OCR_PASSED_PAGES`)

`teams.ts` finds every row by its role icon (one icon per player row; shield = tank, three bullets = damage, plus = support), so a missed name or number cannot drop a row. The role comes from the icon shape (size rule and a bitmap match against `roleTemplates.json`, which must agree), never from the row position: stored readings that assume the 1-2-2 / 2-2-2 position pattern are wrong on open-queue boards. The table has two sizes (5v5 and 6v6, found from the header words DMG, H, MIT) and its icon column is found from the icons themselves. The six numbers are read by digit shape (nearest labelled sample, `digitTemplatesLow.json`, cut-off 150) and cross-checked with Vision.

**Other players' names are not read and not stored** (owner decision, 2026-12-31: the app has no use for them). The parser returns `player_name: ''` for every row except the player's own. The own row is the brightest row of the top team AND its name, read four ways (whole panel, a crop at 4x, two de-slanted crops; two must agree, no other account in any read), is one of the known account names. That name is written as the exact account name, because the match to a logged match needs it. No name read runs on any other row, which also made the page about twice as fast (see "Accuracy"). The old guard "two top-team rows read as account names" is gone: it needed the other names. It is not needed, because only the highlighted row is named; on the 294 stored boards no other top-team row has a name within one letter of an account name. `compare.ts` does not compare other names (the parser does not return them); the own name and `is_self` stay compared.

The same rule holds for the Claude plan reader. It must still read names, because it finds the own row by name (its highlight guess is not trusted). `scoreboardNames.ts` (`scrubOtherNames`) removes every other name in `processTeams`, right after the own row is resolved and before anything is stored, so both readers pass the same place. `scoreboard_rows.player_name` is `''` for other rows (the column is NOT NULL) and `raw_json` holds no other name.

What later steps do with blank names:

- `rematchRecent` (late linking) uses the stored own row (`is_self`) and its name: no change.
- `recomputeScoreboards` finds the own row again by name: the own name is still stored, so it works. An old board that still has every name works as before.
- Copy check (`findCopyOf`) compares numbers only.
- `reresolveSelfErrors` replays `raw_json` of a board whose own row was NOT resolved (a new or misread account name). That board has no stored rows, and its `raw_json` keeps the names until it resolves, because the replay needs them. They are removed when the board resolves, and when the board is settled or dismissed (`settleFailedPages`). So names remain only on a board that is still an unresolved `error`.
- A board that fails the row-count check stores no name at all (nothing re-resolves it).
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

Go live, in this order. Each command names the folder it runs in. The prod server (port 3001, launchd job `com.overwatch.prod`) runs from the prod checkout and opens the database file named in its `OVERWATCH_DB_PATH` setting (the plist sets an absolute path; the prod checkout has no `data/overwatch.db` of its own). Back up THAT file.

1. Back up the database just before go-live, with SQLite and not a file copy (a copy of `.db`, `-wal` and `-shm` can be out of step while the server writes). Folder: any, with the path of the file from `OVERWATCH_DB_PATH`: `sqlite3 <that file> ".backup '<folder of that file>/backups/overwatch-pre-ocr-YYYY-MM-DD.db'"`. This is the data rewind point.
2. Deploy the code first (the normal deploy of the prod checkout). Folder: the repo that is deployed from. `SCOREBOARD_READER` stays unset or `ocr`.
3. Then build the helper in the prod checkout. Folder: the prod checkout (the folder named by the `WorkingDirectory` of `com.overwatch.prod`): `tools/scoreboard-ocr/build.sh`. Until it exists every image goes to the plan reader, which is safe. No restart is needed after this step, because the helper is checked on each image. The order is deploy first, then build: the build needs the deployed `main.swift` and `build.sh`.
4. Prove OCR is live. After the next screenshot is processed, run in any folder: `sqlite3 -readonly <the same database file> "SELECT id, page_type, status FROM match_scoreboards WHERE raw_json LIKE '%\"reader\":\"ocr\"%' ORDER BY id DESC LIMIT 5"`. The first new row with the marker shows that OCR read it. A Teams row must show `page_type` teams; its other rows must have an empty `player_name`. No marker on a new row means the plan reader read it (see the server log line `OCR declined` or `OCR helper not available`).

What can be undone, and how. Summary, Rank and Teams rows written by OCR can be undone ONLY with the backup of step 1: the re-read script skips them (a Summary re-read would open a new group; Rank and Teams rows were never covered by it). Restoring the backup loses every row written after it. Only Personal rows can be re-read with the plan reader. The fast stop below changes only what is read from then on.

Rewind:

- Fastest stop, no code change. Folder: the prod checkout. Set `SCOREBOARD_READER=cli` in `server/.env` and restart the server. New images then go to the plan reader. Rows already written stay.
- List the rows OCR wrote (read-only; it opens the file read-only and refuses a missing path). Folder: `server` of the checkout: `tsx --experimental-sqlite src/scripts/reparseScoreboards.ts --ocr-marked`.
- Re-read them with the plan reader, Personal pages only (Summary, Rank and Teams cannot be re-read this way: see above). Folder: `server`: `OVERWATCH_DB_PATH=/path/to/COPY.db tsx --experimental-sqlite src/scripts/reparseScoreboards.ts --ocr-marked --apply`. It refuses to run unless `OVERWATCH_DB_PATH` is set, so it never reaches the live database by default. Run it on a COPY of the database first and compare.
  - Summary rows (and every other page type) are skipped, and each skipped id is printed with the reason: a Summary re-read would open a new group and leave the other pages of the match in the old one.
  - A Personal row is re-read in its own group and match. The match's `match_hero_stats` rows are rebuilt from the new reading.
  - It does NOT replace values that were already copied into `aim_stats` (the copy only fills empty columns). Only the backup of step 1 removes those. To undo everything OCR wrote (Summary, Rank, Teams and the copied values), restore that backup (this loses every row written after it).

## Accuracy harness

`server/src/lib/scoreboardOcr/harness.ts` compares a parser with the stored readings of a COPY of the database (it refuses the live path). The split is fixed: a board is held out when `hash(group id or board id) mod 10 < 3`. Never tune on the held-out part. Stored readings came from a Claude model and are a reference, not ground truth: disagreements are checked against the image.

The comparison skips nothing. For Summary every field of the stored shape is compared twice: `raw:<field>` (the exact stored text, trimmed) and `<field>` (the value the app uses, after `normSummary`). For Personal every tile is matched by label (nothing reads tile order) and compared on label, value, per10 (the words "AVG PER 10 MIN:" cut off, because older stored readings keep them), career best, and as the `match_hero_stats` row that `tilesToRows` builds. Known format differences are listed, not hidden: the OCR writes map names without accents (PARAISO, stored PARAÍSO; the app folds both), and an older stored per10 with the words in it gives a NULL per10 in the app while the OCR gives the number (`row_per10_stored_has_prefix`).

## Tests

`ocr.test.ts` runs the parsers and the reader choice on synthetic OCR JSON. It makes no Vision call.

## Live-path check

`liveCheck.ts` runs the real reader (detection, parser, fallback) over every stored image of a database copy, with the helper's own engine and cache (`cachedEngine`, so tint and glyph jobs are cached like the live ones), the account names, and the passed pages (Teams included once it is in the list; `LIVE_TEAMS=1` adds it for a trial before it is listed). It also flags a Teams reading that returns any other player's name. Result of 2026-12-31 (database copy, 1,616 stored images, 69 image files no longer on disk, 4 helper processes, no reader error): no board came back with a wrong page type. Ten boards differ from the stored page type, and the OCR is right on all ten: eight old Teams boards stored without a page type (matched or dismissed), and two Personal pages stored as "not a scoreboard" (viewed). No Teams reading returned another player's name. Of the 277 boards stored as Teams, 239 were read by OCR and 38 went to the plan reader (a decline). Of the 224 stored as Rank, 166 were read by OCR and 58 went to the plan reader.

## Prod note

`update-prod.sh` fast-forwards and rolls back with `git reset --hard`; neither removes the ignored `tools/scoreboard-ocr/bin/`. Build it once in the prod checkout. Rebuild when `main.swift` changes (the deploy does not).
