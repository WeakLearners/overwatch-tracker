#!/bin/zsh
# Build the scoreboard OCR helper (Apple Vision). Output: tools/scoreboard-ocr/bin/scoreboard-ocr (not committed).
set -e
cd "$(dirname "$0")"
mkdir -p bin "${TMPDIR:-/tmp}/ow-ocr-mc"
swiftc -O -module-cache-path "${TMPDIR:-/tmp}/ow-ocr-mc" main.swift -o bin/scoreboard-ocr
echo "built $(pwd)/bin/scoreboard-ocr"
