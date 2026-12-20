#!/usr/bin/env bash
# Rerun hook for the e2e check (harness 2.11.0 `check rerun`, .harness/checks.sh).
# `harness check --task` / `--retry` calls this once when the e2e check failed. It reads the first
# run's output (HARNESS_CHECK_FAILED_LOG), takes the spec files of the failed / flaky tests from the
# "- [unexpected] <spec> > ..." lines run-check.sh prints, and runs only those specs again, alone
# (E2E_ONLY_SPECS=1: no smoke set, no areas.json selection). Exit 0 = they pass alone.
# If the log names no failed spec (build failed, 0 tests ran, lock timeout), it fails without a rerun
# (harness then reports the check as caused by the task; read the first run's log). Rerunning every
# spec instead would cost a full e2e run and the rerun gets no file arguments from harness.
set -u
cd "$(dirname "$0")/.." || exit 1

log=${HARNESS_CHECK_FAILED_LOG:-}
# "<T mode> <spec>" per failed / flaky test. TS10: each failed line takes the T mode of the run that
# printed it (the last "e2e: T のモード: <mode>" line above it): --full and a plain check run two
# phases (none, then only), and the rerun must run the failed test in its own phase's mode (a test
# dropped in that mode must not come back, nor a failed one be filtered out).
pairs=()
if [ -n "$log" ] && [ -f "$log" ]; then
  while IFS= read -r s; do [ -n "$s" ] && pairs+=("$s"); done < <(
    awk '
      /^e2e: T のモード: [a-z]+/ { m = $0; sub(/^e2e: T のモード: /, "", m); sub(/[^a-z].*$/, "", m); next }
      match($0, /^[[:space:]]*- \[(unexpected|flaky)\] [^ ]+\.spec\.ts > /) {
        t = $0; sub(/^[[:space:]]*- \[[a-z]+\] /, "", t); sub(/ > .*$/, "", t)
        print (m == "" ? "all" : m) " e2e/" t
      }' "$log" | sort -u
  )
fi

if [ ${#pairs[@]} -eq 0 ]; then
  echo "rerun-failed-e2e: 落ちた spec を 1 回目の出力（${log:-なし}）から読めなかった（ビルド失敗・0 本・ロック待ちの時間切れなど）。回し直さない。そのログの FAIL の行を見て直す。"
  exit 1
fi

rc=0
for mode in $(printf '%s\n' "${pairs[@]}" | cut -d' ' -f1 | sort -u); do
  specs=()
  for p in "${pairs[@]}"; do [ "${p%% *}" = "$mode" ] && specs+=("${p#* }"); done
  echo "rerun-failed-e2e: 落ちた spec だけを単独で回し直す（T のモード ${mode}）: ${specs[*]}"
  E2E_PERF=$mode E2E_ONLY_SPECS=1 bash apps/desktop/e2e/run-check.sh "${specs[@]}" || rc=1
done
exit $rc
