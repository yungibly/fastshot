#!/usr/bin/env bash
# Prints the version in package.json.
set -euo pipefail
sed -n 's/^  "version": "\([0-9][^"]*\)",$/\1/p' "$(dirname "$0")/../package.json"
