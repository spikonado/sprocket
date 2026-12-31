#!/usr/bin/env bash
# No remote: a clone of this repo would attach to the existing Sprocket project instead of creating a new one.
set -euo pipefail

dir="${1:-/tmp/verify-sprocket-scratch}"
# An emptied .git directory has no HEAD, so this rebuilds it instead of reusing a broken repo.
if ! git -C "$dir" rev-parse -q --verify HEAD >/dev/null 2>&1; then
	mkdir -p "$dir/src"
	printf '# Scratch\n' >"$dir/README.md"
	printf 'export const answer = 42;\n' >"$dir/src/index.ts"
	git -C "$dir" init -q
	git -C "$dir" add -A
	git -C "$dir" -c user.name=verify -c user.email=verify@localhost -c commit.gpgsign=false commit -qm init
fi
echo "$dir"
