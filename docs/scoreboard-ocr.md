# Scoreboard OCR reader

Screenshots of the post-match pages are read on this Mac with Apple Vision. The Claude plan reader (`claude -p`) is the fallback. The paid API is never used.

## How it works

1. `tools/scoreboard-ocr/main.swift` is a small Swift helper (Apple Vision `VNRecognizeTextRequest`, accurate level). It finds the game picture inside the screenshot (at most 2560 px wide at the left edge, from the first non-black row) and ignores the other desktop windows. It can crop and upscale a rectangle, binarise the near-white digits, return the mean colour of a rectangle and return digit-shaped blobs.
2. `server/src/lib/scoreboardOcr/` holds the parsers. Each parser finds values next to their label words, snaps names to the hero, map and tile-label lists, and checks arithmetic (a total against its average per 10 minutes, a hero percent against its play time, a game mode against its map). A check that fails is a decline, not a guess.
3. `detect.ts` takes the page type from the LIT tab (colour) and the words only that page holds.
4. `reader.ts` is the `ocr` reader. It uses OCR for page types listed in `OCR_PASSED_PAGES` (`index.ts`, the one place) and the plan reader for every other page, for any decline, for a missing helper and for a helper that fails or times out (20 s).

`SCOREBOARD_READER`: `ocr` (default), `cli` (plan reader only), `api` (ignored unless `SCOREBOARD_ALLOW_API=1`).

## Build and deploy

    tools/scoreboard-ocr/build.sh        # about 40 s, needs swiftc (Xcode command line tools); output tools/scoreboard-ocr/bin/ (not committed)

The prod checkout (`~/Code/overwatch-prod`, port 3001) needs its own build after a deploy: run `tools/scoreboard-ocr/build.sh` there once. Until it exists the reader logs one line (`OCR helper not available`) and uses the plan reader, so a missing binary never breaks a read. `OCR_BIN` pins another path.

## Accuracy harness

`server/src/lib/scoreboardOcr/harness.ts` compares a parser with the stored readings of a COPY of the database (it refuses the live path). The split is fixed: a board is held out when `hash(group id or board id) mod 10 < 3`. Never tune on the held-out part. Stored readings came from a Claude model and are a reference, not ground truth: disagreements are checked against the image.

## Tests

`ocr.test.ts` runs the parsers and the reader choice on synthetic OCR JSON. It makes no Vision call.

## Live-path check

`liveCheck.ts` runs the real reader (detection, parser, fallback) over every stored image of a database copy. On 2026-12-31 no board came back with a wrong page type. Five boards stored as "not a scoreboard" are real Personal pages (viewed).

## Prod note

`update-prod.sh` fast-forwards and rolls back with `git reset --hard`; neither removes the ignored `tools/scoreboard-ocr/bin/`. Build it once in the prod checkout. Rebuild when `main.swift` changes (the deploy does not).
