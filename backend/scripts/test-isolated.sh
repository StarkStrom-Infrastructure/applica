#!/usr/bin/env bash
# Runs every backend test file in its own `bun test` process: mock.module
# in one file leaks into later files of a shared process. Plain `bun test`
# still works locally. Usage: scripts/test-isolated.sh [file...]
set -u
cd "$(dirname "$0")/.."
if [ "$#" -gt 0 ]; then files=("$@"); else mapfile -t files < <(find src -name '*.test.ts' | sort); fi
failed=()
for f in "${files[@]}"; do
  if ! bun test "$f"; then failed+=("$f"); fi
done
echo
echo "Isolated test run: ${#files[@]} files, ${#failed[@]} failed"
for f in "${failed[@]}"; do echo "  FAILED: $f"; done
[ "${#failed[@]}" -eq 0 ]
