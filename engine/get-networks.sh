#!/bin/bash
# Puts KataGo's two networks in engine/models (about 190 MB): its normal one, which comes with Homebrew's KataGo,
# and the human-style one, downloaded from KataGo's releases. Needs: brew install katago
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
SUM="637746e44f0efe00ad1245a50aa9bbf0716efe364c43965ead97bd6835d84ab5"
HUMAN="$HERE/models/b18c384nbt-humanv0.bin.gz"
mkdir -p "$HERE/models"

if ! ls "$HERE"/models/kata1-*.bin.gz >/dev/null 2>&1; then
    main=$(ls "$(brew --prefix katago)"/share/katago/kata1-*.bin.gz 2>/dev/null | head -1 || true)
    [ -n "$main" ] || { echo "No kata1 network in Homebrew's KataGo. Install it (brew install katago), or download one from https://katagotraining.org/networks/ into engine/models"; exit 1; }
    cp "$main" "$HERE/models/"
fi

if ! echo "$SUM  $HUMAN" | shasum -a 256 -c - >/dev/null 2>&1; then
    echo "Downloading the human-style network (99 MB)…"
    curl -fL --progress-bar -o "$HUMAN.part" https://github.com/lightvector/KataGo/releases/download/v1.15.0/b18c384nbt-humanv0.bin.gz
    echo "$SUM  $HUMAN.part" | shasum -a 256 -c - >/dev/null || { rm -f "$HUMAN.part"; echo "It did not download correctly. Try again."; exit 1; }
    mv "$HUMAN.part" "$HUMAN"
fi
echo "Ready: two networks in engine/models"
