#!/usr/bin/env bash
# Makes bundle/main.mjs, which a run uses without an install. Commit it. A test fails when it is older than the source.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
hash=$(LC_ALL=C; cat package.json src/*.ts | shasum -a 256 | cut -c1-64)
bun build src/main.ts --target node --outfile bundle/main.mjs --banner "// Made by build.sh. Do not edit. Source: $hash"
