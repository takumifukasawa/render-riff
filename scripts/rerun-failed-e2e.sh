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
specs=()
if [ -n "$log" ] && [ -f "$log" ]; then
  while IFS= read -r s; do [ -n "$s" ] && specs+=("e2e/$s"); done < <(
    sed -nE 's/^[[:space:]]*- \[(unexpected|flaky)\] ([^ ]+\.spec\.ts) > .*/\2/p' "$log" | sort -u
  )
fi

if [ ${#specs[@]} -eq 0 ]; then
  echo "rerun-failed-e2e: 落ちた spec を 1 回目の出力（${log:-なし}）から読めなかった（ビルド失敗・0 本・ロック待ちの時間切れなど）。回し直さない。そのログの FAIL の行を見て直す。"
  exit 1
fi

# TS10: rerun in the first run's T mode (run-check.sh prints "e2e: T のモード: <mode>"): a task check
# without perf dropped the @perf tests, so the rerun must not add them back (nor drop them for perf).
mode=$(sed -nE 's/^e2e: T のモード: ([a-z]+).*/\1/p' "$log" | tail -1)
echo "rerun-failed-e2e: 落ちた spec だけを単独で回し直す（T のモード ${mode:-all}）: ${specs[*]}"
E2E_PERF=${mode:-all} E2E_ONLY_SPECS=1 exec bash apps/desktop/e2e/run-check.sh "${specs[@]}"
