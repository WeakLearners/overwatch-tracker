# Scoreboard OCR reader

Screenshots of the post-match pages are read on this Mac with Apple Vision. The Claude plan reader (`claude -p`) is the fallback. The paid API is never used.

## How it works

1. `tools/scoreboard-ocr/main.swift` is a small Swift helper (Apple Vision `VNRecognizeTextRequest`, accurate level). It finds the game picture inside the screenshot (at most 2560 px wide at the left edge, from the first non-black row) and ignores the other desktop windows. It can crop and upscale a rectangle, binarise the near-white digits, return the mean colour of a rectangle and return digit-shaped blobs.
2. `server/src/lib/scoreboardOcr/` holds the parsers. Each parser finds values next to their label words, snaps names to the hero, map and tile-label lists, and checks arithmetic (a total against its average per 10 minutes, a hero percent against its play time, a game mode against its map). A check that fails is a decline, not a guess.
3. `detect.ts` takes the page type from the LIT tab (colour) and the words only that page holds.
4. `reader.ts` is the `ocr` reader. It uses OCR for page types listed in `OCR_PASSED_PAGES` (`index.ts`, the one place) and the plan reader for every other page, for any decline, for a missing helper and for a helper that fails or times out (15 s for one helper call, 30 s in all for one image: after that the image goes to the plan reader).

`SCOREBOARD_READER`: `ocr` (default), `cli` (plan reader only), `api` (ignored unless `SCOREBOARD_ALLOW_API=1`).

## Build and deploy

    tools/scoreboard-ocr/build.sh        # about 40 s, needs swiftc (Xcode command line tools); output tools/scoreboard-ocr/bin/ (not committed)

The prod checkout (`~/Code/overwatch-prod`, port 3001) needs its own build after a deploy: run `tools/scoreboard-ocr/build.sh` there once. Until it exists the reader logs one line (`OCR helper not available`) and uses the plan reader, so a missing binary never breaks a read. `OCR_BIN` pins another path.

## Checks that decline

A check that fails is a decline, never a guess. In particular:

- A Summary total (elims, assists, deaths) is stored only when its AVG PER 10 MIN line is read and fits it. No average line: decline.
- A Summary score must agree with its result word (more points for us = victory, fewer = defeat, equal = draw).
- A Personal tile is stored only with its average line read and consistent with the value and the shared play time. Ratio tiles (`NOT_PER_TIME` in `personal.ts`) are the exception by design.
- Some percent tiles are drawn WITHOUT an average line (seen on the images: AIRTIME PERCENTAGE, DIRECT HIT ACCURACY, the helix rocket, binding chain and sleep dart accuracies, and CRITICAL HIT ACCURACY for some heroes; list `NO_AVG_BY_DESIGN`). They are proven by a second read of the value at another scale and a 0 to 100 percent range.
- PERCENT PLAYED and PLAY TIME of the hero tile have no average line. They are read twice (two crops), must agree, must have the strict format (`NN%` from 0 to 100, `mm:ss`), and PLAY TIME must also fit every count tile (value x 600 / average). Both are returned as the first two tiles, in the stored format, and reach `match_hero_stats` (`play_time`, `percent_played`).

## Go live and rewind

Every reading by the OCR reader carries `"reader":"ocr"` in `raw_json` (Claude readings carry no marker). Nothing else reads the key.

1. Just before the reader turns on (before the first deploy that has `SCOREBOARD_READER` unset or `ocr`), copy the database: `.db`, `-wal` and `-shm` together, to a dated folder. This is the data rewind point.
2. Find the rows OCR wrote: `SELECT id, page_type, status FROM match_scoreboards WHERE raw_json LIKE '%"reader":"ocr"%'`, or run `tsx --experimental-sqlite src/scripts/reparseScoreboards.ts --ocr-marked` (a dry run: it lists the ids and changes nothing).
3. Fastest stop, no code change: set `SCOREBOARD_READER=cli` in `server/.env` and restart the server. New images then go to the plan reader. Rows already written stay.
4. Re-read the marked rows with the plan reader: `... reparseScoreboards.ts --ocr-marked --apply`. It re-reads each marked image with the plan reader only (never OCR), in place, and re-runs matching and hero stats. It was NOT run on any database in this repo's tests beyond the row selection. Run it on a copy of the database first (`OVERWATCH_DB_PATH`), compare, then run it on the live database. Or restore the backup of step 1 (this loses every row written after it).

## Accuracy harness

`server/src/lib/scoreboardOcr/harness.ts` compares a parser with the stored readings of a COPY of the database (it refuses the live path). The split is fixed: a board is held out when `hash(group id or board id) mod 10 < 3`. Never tune on the held-out part. Stored readings came from a Claude model and are a reference, not ground truth: disagreements are checked against the image.

The comparison skips nothing. For Summary every field of the stored shape is compared twice: `raw:<field>` (the exact stored text, trimmed) and `<field>` (the value the app uses, after `normSummary`). For Personal every tile is matched by label (nothing reads tile order) and compared on label, value, per10 (the words "AVG PER 10 MIN:" cut off, because older stored readings keep them), career best, and as the `match_hero_stats` row that `tilesToRows` builds. Known format differences are listed, not hidden: the OCR writes map names without accents (PARAISO, stored PARAÍSO; the app folds both), and an older stored per10 with the words in it gives a NULL per10 in the app while the OCR gives the number (`row_per10_stored_has_prefix`).

## Tests

`ocr.test.ts` runs the parsers and the reader choice on synthetic OCR JSON. It makes no Vision call.

## Live-path check

`liveCheck.ts` runs the real reader (detection, parser, fallback) over every stored image of a database copy. On 2026-12-31 no board came back with a wrong page type. Five boards stored as "not a scoreboard" are real Personal pages (viewed).

## Prod note

`update-prod.sh` fast-forwards and rolls back with `git reset --hard`; neither removes the ignored `tools/scoreboard-ocr/bin/`. Build it once in the prod checkout. Rebuild when `main.swift` changes (the deploy does not).
