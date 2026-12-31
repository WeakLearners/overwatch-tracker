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

## Teams page (built, NOT live: names are below the bar)

`teams.ts` finds every row by its role icon (one icon per player row; shield = tank, three bullets = damage, plus = support), so a missed name or number cannot drop a row. The role comes from the icon shape (size rule and a bitmap match against `roleTemplates.json`, which must agree), never from the row position: stored readings that assume the 1-2-2 / 2-2-2 position pattern are wrong on open-queue boards. The table has two sizes (5v5 and 6v6, found from the header words DMG, H, MIT) and its icon column is found from the icons themselves. The six numbers are read by digit shape (nearest labelled sample, `digitTemplatesLow.json`, cut-off 150) and cross-checked with Vision. The own row is the brightest row of the top team AND its name read (four reads, two must agree) is one of the known account names; the name is then written as that account name (the match to a logged match needs it exact). Other players' names are read by Vision from a crop, de-slanted first (the game font is italic).

Not live because the pooled field accuracy of the raw comparison is 98.0% on the held-out part and the other players' names are about 96% right (estimated from viewed samples). `OCR_PASSED_PAGES` does not list `teams`. Re-run `trainTeams.ts` after a game update that changes the table.

## Checks that decline

A check that fails is a decline, never a guess. In particular:

- A Summary total (elims, assists, deaths) is stored only when its AVG PER 10 MIN line is read and fits it. No average line: decline.
- A Summary score must agree with its result word (more points for us = victory, fewer = defeat, equal = draw).
- A Personal tile is stored only with its average line read and consistent with the value and the shared play time. Ratio tiles (`NOT_PER_TIME` in `personal.ts`) are the exception by design.
- Some percent tiles are drawn WITHOUT an average line (seen on the images: AIRTIME PERCENTAGE, DIRECT HIT ACCURACY, the helix rocket, binding chain and sleep dart accuracies, and CRITICAL HIT ACCURACY for Cassidy, Reaper, Soldier: 76 and Ashe only; list `NO_AVG_BY_DESIGN`, hero list `CRIT_NO_AVG_HEROES` from the stored readings: those four never have the line, Kiriko, Shion, Sombra and Tracer always do. Another hero, or the ALL HEROES page, with no line declines). They are proven by a second read of the value at another scale and a 0 to 100 percent range.
- PERCENT PLAYED and PLAY TIME of the hero tile have no average line. They are read twice (two crops), must agree, must have the strict format (`NN%` from 0 to 100, `mm:ss`), and PLAY TIME must also fit every count tile (value x 600 / average). Both are returned as the first two tiles, in the stored format, and reach `match_hero_stats` (`play_time`, `percent_played`).

## Go live and rewind

Every reading by the OCR reader carries `"reader":"ocr"` in `raw_json` (Claude readings carry no marker). Nothing else reads the key.

Go live, in this order:

1. Back up the database just before go-live, with SQLite and not a file copy (a copy of `.db`, `-wal` and `-shm` can be out of step while the server writes): `sqlite3 data/overwatch.db ".backup 'data/backups/overwatch-pre-ocr-YYYY-MM-DD.db'"`. This is the data rewind point.
2. Build the helper in the checkout that runs the server: `tools/scoreboard-ocr/build.sh` (see "Build and deploy"). Without it every image goes to the plan reader, which is safe.
3. Deploy, with `SCOREBOARD_READER` unset or `ocr`. No restart is needed after step 2 alone, because the helper is checked on each image.
4. Prove OCR is live: after the next screenshot is processed, run `SELECT id, page_type, status FROM match_scoreboards WHERE raw_json LIKE '%"reader":"ocr"%' ORDER BY id DESC LIMIT 5`. The first new row with the marker shows that OCR read it. No marker on a new row means the plan reader read it (see the server log line `OCR declined` or `OCR helper not available`).

Rewind:

- Fastest stop, no code change: set `SCOREBOARD_READER=cli` in `server/.env` and restart the server. New images then go to the plan reader. Rows already written stay.
- List the rows OCR wrote (read-only; it opens the file read-only and refuses a missing path): `tsx --experimental-sqlite src/scripts/reparseScoreboards.ts --ocr-marked`.
- Re-read them with the plan reader, Personal pages only: `OVERWATCH_DB_PATH=/path/to/COPY.db tsx --experimental-sqlite src/scripts/reparseScoreboards.ts --ocr-marked --apply`. It refuses to run unless `OVERWATCH_DB_PATH` is set, so it never reaches the live database by default. Run it on a COPY of the database first and compare.
  - Summary rows (and every other page type) are skipped, and each skipped id is printed with the reason: a Summary re-read would open a new group and leave the other pages of the match in the old one.
  - A Personal row is re-read in its own group and match. The match's `match_hero_stats` rows are rebuilt from the new reading.
  - It does NOT replace values that were already copied into `aim_stats` (the copy only fills empty columns). Only the backup of step 1 removes those. To undo everything OCR wrote, restore that backup (this loses every row written after it).

## Accuracy harness

`server/src/lib/scoreboardOcr/harness.ts` compares a parser with the stored readings of a COPY of the database (it refuses the live path). The split is fixed: a board is held out when `hash(group id or board id) mod 10 < 3`. Never tune on the held-out part. Stored readings came from a Claude model and are a reference, not ground truth: disagreements are checked against the image.

The comparison skips nothing. For Summary every field of the stored shape is compared twice: `raw:<field>` (the exact stored text, trimmed) and `<field>` (the value the app uses, after `normSummary`). For Personal every tile is matched by label (nothing reads tile order) and compared on label, value, per10 (the words "AVG PER 10 MIN:" cut off, because older stored readings keep them), career best, and as the `match_hero_stats` row that `tilesToRows` builds. Known format differences are listed, not hidden: the OCR writes map names without accents (PARAISO, stored PARAÍSO; the app folds both), and an older stored per10 with the words in it gives a NULL per10 in the app while the OCR gives the number (`row_per10_stored_has_prefix`).

## Tests

`ocr.test.ts` runs the parsers and the reader choice on synthetic OCR JSON. It makes no Vision call.

## Live-path check

`liveCheck.ts` runs the real reader (detection, parser, fallback) over every stored image of a database copy. On 2026-12-31 no board came back with a wrong page type. Five boards stored as "not a scoreboard" are real Personal pages (viewed).

## Prod note

`update-prod.sh` fast-forwards and rolls back with `git reset --hard`; neither removes the ignored `tools/scoreboard-ocr/bin/`. Build it once in the prod checkout. Rebuild when `main.swift` changes (the deploy does not).
