#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
SRC_FILE="$ROOT_DIR/native/mhxy_helper.swift"
BIN_DIR="$ROOT_DIR/bin"
OUT_BIN="$BIN_DIR/mhxy_helper"

if [[ ! -f "$SRC_FILE" ]]; then
  echo "ERROR: Swift source not found: $SRC_FILE" >&2
  exit 1
fi

mkdir -p "$BIN_DIR"

echo "Building mhxy_helper from $SRC_FILE ..."
swiftc -O "$SRC_FILE" -o "$OUT_BIN"
chmod +x "$OUT_BIN"

ls -lh "$OUT_BIN"
echo "Built: $OUT_BIN"
