#!/usr/bin/env bash
# Packs dist/fastshot.tar.gz, the one file for every platform: plain JavaScript with its two packages. Then takes a picture
# with what was packed. The name has no version, so that releases/latest/download/fastshot.tar.gz always works.
set -euo pipefail
cd "$(dirname "$0")/.."

version="$(scripts/version.sh)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

stage="$work/fastshot-$version"
mkdir -p "$stage" "$work/try" dist
cp -R bin src GUIDE.md README.md LICENSE package.json package-lock.json "$stage/"
(cd "$stage" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error)
rm -rf "$stage/node_modules/.bin"

# The same commit always gives the same archive. The time also tells a running daemon which files are newer.
tar -C "$work" --sort=name --owner=0 --group=0 --numeric-owner --mtime="@$(git log -1 --format=%ct)" \
  -cf - "fastshot-$version" | gzip -9n > dist/fastshot.tar.gz

tar -C "$work/try" -xzf dist/fastshot.tar.gz
scripts/try.sh "$work/try/fastshot-$version/bin/shot"
ls -l dist/fastshot.tar.gz
