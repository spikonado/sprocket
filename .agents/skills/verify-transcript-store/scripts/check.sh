#!/usr/bin/env bash
# Model-checks TranscriptStore.tla with the TLC that the repo's flake.lock pins.
# `check.sh` checks the code as it is; `check.sh --mutants` checks that each break is still caught.
set -euo pipefail

skill=$(cd "$(dirname "$0")/.." && pwd)
model=$skill/model
repo=$(git -C "$skill" rev-parse --show-toplevel)
out=$(mktemp -d "${TMPDIR:-/tmp}/verify-transcript-store.XXXXXX")
failed=0

# run <name> <dir with TranscriptStore.tla> <cfg>: prints `pass`, the first broken invariant, or `error`.
run() {
	nix shell --inputs-from "$repo" nixpkgs#tlaplus -c \
		tlc -workers auto -metadir "$out/$1.states" -config "$3" "$2/TranscriptStore.tla" \
		>"$out/$1.out" 2>&1 || true
	if grep -q "No error has been found" "$out/$1.out"; then
		echo pass
	else
		sed -n 's/^Error: Invariant \(.*\) is violated.*/\1/p' "$out/$1.out" | grep . || echo error
	fi
}

expect() {
	local name=$1 want=$2 got
	shift 2
	got=$(run "$name" "$@")
	if [ "$got" = "$want" ]; then
		echo "ok    $name: $got"
	else
		echo "FAIL  $name: $got, expected $want (trace: $out/$name.out)"
		failed=1
	fi
}

if [ "${1:-}" = "--mutants" ]; then
	for patch in "$model"/mutants/*.patch; do
		mutant=$(basename "$patch" .patch)
		mkdir "$out/$mutant"
		cp "$model/TranscriptStore.tla" "$out/$mutant/"
		if ! (cd "$out/$mutant" && git apply "$patch"); then
			echo "FAIL  $mutant: patch no longer applies to TranscriptStore.tla"
			failed=1
			continue
		fi
		for invariant in $(sed -n 's/^Breaks: //p' "$patch"); do
			sed "/^INVARIANTS/q" "$model/TranscriptStore.cfg" >"$out/$mutant/$invariant.cfg"
			echo "    $invariant" >>"$out/$mutant/$invariant.cfg"
			expect "$mutant-$invariant" "$invariant" "$out/$mutant" "$out/$mutant/$invariant.cfg"
		done
	done
else
	expect code "pass" "$model" "$model/TranscriptStore.cfg"
	# Known finding: atomic_write never syncs, so a crash can leave thread.json claiming lost parts.
	expect crash "CopyTruthful" "$model" "$model/TranscriptStoreCrash.cfg"
fi

echo "TLC output: $out"
exit "$failed"
