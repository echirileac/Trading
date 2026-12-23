#!/usr/bin/env bash
# Runs a command of the private code without showing its full output: this repository's logs are public.
# Shown: which markets built ("OK NATGAS", without the details), warnings, errors and the upload count.
# The exit code of the command is kept. To see everything, run the code repository's "Dry run" workflow.
set -uo pipefail
log=$(mktemp "${RUNNER_TEMP:-/tmp}/quiet.XXXXXX")
"$@" >"$log" 2>&1
code=$?
grep -E '^(OK [A-Za-z0-9-]+|::(warning|error)[ :]|Uploaded [0-9]+ data files)' "$log" | sed -E 's/^(OK [A-Za-z0-9-]+).*/\1/' || true
if [ "$code" -ne 0 ]; then echo "The command stopped with exit code $code."; fi
rm -f "$log"
exit "$code"
