#!/usr/bin/env bash
# perf-check.sh — run only the timing (T) e2e tests: frame budgets, vsync intervals, latency p95
# (TS10, docs/decisions/0040-timing-tests-by-scope.md; the tags are in apps/desktop/e2e/perf.ts).
#
# Usage:
#   bash scripts/perf-check.sh                         every @perf / @timing test
#   bash scripts/perf-check.sh e2e/grade.spec.ts ...   only the T tests of those spec files
#                                                      (paths relative to apps/desktop)
# Env: E2E_SKIP_BUILD=1 reuses the e2e build (run-check.sh's --full phase 2 builds in phase 1).
#
# T tests fail under machine load (other worktrees' e2e, a busy GPU; tech-debt RF01). So a failed test
# is run once more, alone (its file:line, no other test in the run). The check fails only when that
# second run fails too. Tests that passed only the second time are listed ("2 回目で通った"): if the same
# test keeps showing up there, write it in docs/tech-debt.md, it may be an intermittent regression.
# `harness check --full` runs this as phase 2 after the other tests (apps/desktop/e2e/run-check.sh).
# A task check runs the T tests only for a perf scope (test_scope.perf, or areas.json perf / perfPaths).
set -u
cd "$(dirname "$0")/.." || exit 1

report=apps/desktop/e2e/.reports/last-report.json
t0=$SECONDS
rm -f "$report" # a run that stops before Playwright must not leave the previous run's failures
if [ $# -gt 0 ]; then
  E2E_ONLY_SPECS=1 E2E_PERF=only bash apps/desktop/e2e/run-check.sh "$@"
else
  E2E_PERF=only bash apps/desktop/e2e/run-check.sh
fi
rc=$?
echo "perf-check: 1 回目 $([ $rc -eq 0 ] && echo 通過 || echo 失敗)（$((SECONDS - t0)) s）"
if [ $rc -eq 0 ]; then
  echo "perf-check: 通過（計 $((SECONDS - t0)) s）"
  exit 0
fi

# The failed tests of the first run, as file:line (relative to apps/desktop) for Playwright.
failed=$(node -e '
try {
  const out = [];
  const walk = (suite) => {
    for (const sp of suite.specs ?? [])
      if ((sp.tests ?? []).some((t) => t.status === "unexpected" || t.status === "flaky"))
        out.push("e2e/" + sp.file + ":" + sp.line);
    for (const c of suite.suites ?? []) walk(c);
  };
  for (const s of JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).suites ?? []) walk(s);
  console.log([...new Set(out)].join("\n"));
} catch { console.log(""); }' "$report" 2>/dev/null)

if [ -z "$failed" ]; then
  echo "perf-check: 失敗（落ちた test を ${report} から読めなかった: ビルド失敗・0 本・ロック待ちの時間切れなど）。回し直さない。上の出力を見て直す。"
  exit 1
fi

again=()
still=()
while IFS= read -r t; do
  [ -n "$t" ] || continue
  t1=$SECONDS
  out=$(E2E_SKIP_BUILD=1 E2E_ONLY_SPECS=1 E2E_PERF=only bash apps/desktop/e2e/run-check.sh "$t" 2>&1 </dev/null)
  r=$?
  if [ $r -eq 0 ]; then
    again+=("$t")
    echo "perf-check: 単独の 2 回目 ${t}: 通過（$((SECONDS - t1)) s）"
  else
    still+=("$t")
    echo "perf-check: 単独の 2 回目 ${t}: 失敗（$((SECONDS - t1)) s）"
    echo "$out" | grep -E '^[[:space:]]*- \[(unexpected|flaky)\]|失敗|0 件' | head -5
  fi
done <<EOF_FAILED
$failed
EOF_FAILED

[ ${#again[@]} -eq 0 ] || echo "perf-check: 2 回目で通った（負荷か断続的な回帰。続くなら docs/tech-debt.md へ）: ${again[*]}"
if [ ${#still[@]} -gt 0 ]; then
  echo "perf-check: 失敗。単独の 2 回目も落ちた: ${still[*]}（計 $((SECONDS - t0)) s）。bash scripts/perf-check.sh <spec> で再現し、ログの over 2 vsync / p95 の行を見る（docs/decisions/0026-frame-budget-asserts-attributed.md）。予算を緩めない。"
  exit 1
fi
echo "perf-check: 通過（2 回目で通った ${#again[@]} 本、計 $((SECONDS - t0)) s）"
