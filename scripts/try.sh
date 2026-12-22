#!/usr/bin/env bash
# Takes pictures with an installed shot, once by itself and once through its daemon.
#   try.sh SHOT
set -euo pipefail

shot="${1:?usage: try.sh SHOT}"
version="$("$(dirname "$0")/version.sh")"
work="$(mktemp -d)"
export SHOT_DIR="$work/run"
trap '"$shot" --stop >/dev/null 2>&1 || true; rm -rf "$work"' EXIT
mkdir -m 700 "$SHOT_DIR"
cd "$work"

[ "$("$shot" --version)" = "shot $version" ]
"$shot" guide | grep -q '^# shot$'
echo '<!doctype html><title>Try</title><h1>It works</h1><button onclick="this.textContent=1+1">Add</button>' > page.html
for run in alone daemon; do
  "$shot" page.html --do 'page.click("button"); page.locator("button").innerText()' | tee "$run.txt"
  grep -q '^result .*"2"' "$run.txt"
  [ "$(head -c 4 .shot/sheet.png | tail -c 3)" = PNG ]
  sleep 4
done
"$shot" --status | tee status.txt
grep -q '^daemon   up .* 1 call so far' status.txt
