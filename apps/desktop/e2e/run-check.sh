#!/usr/bin/env bash
# Harness entry for the E2E check: build with test hooks, run Playwright (Electron, background
# mode), fail when 0 tests ran. Run from the repo root.
#
# Without arguments (harness check --full, a plain harness check): every spec.
# With E2E_ONLY_SPECS=1 and arguments: exactly those spec files (the rerun hook,
# scripts/rerun-failed-e2e.sh). With E2E_CHANGED_SPECS_ONLY=1: only the changed spec files among
# the arguments (implementer task checks; nothing to run -> pass).
# With arguments (harness check --since: the `related` command in .harness/checks.sh passes the
# changed files, repo-relative): only the specs scripts/e2e-select.mjs picks from them (changed specs
# + apps/desktop/e2e/areas.json + smoke; app code no area covers -> its composition point's core set
# + import neighbourhood; files in `all` (e2e infra, config, lock files) -> every spec). CS02 / TS04,
# docs/decisions/0025-e2e-related-selection.md, 0027-e2e-scope-areas-and-unmapped-default.md.
set -u
cd "$(dirname "$0")/.." || exit 1

fail() {
  rm -f "${report:-}"
  echo "$1"
  echo "ローカル実行: npm run test:e2e -w @render-riff/desktop （WebGPU が使える Mac が必要。CI/ヘッドレスでは動かない）"
  exit 1
}

# Which specs (before the build, so a bad map fails fast).
spec_args=()
selected=""
if [ $# -gt 0 ] && [ "${E2E_ONLY_SPECS:-0}" = 1 ]; then
  # scripts/rerun-failed-e2e.sh (harness check --task / --retry): the arguments are the spec files
  # to rerun alone (relative to apps/desktop, e.g. e2e/narrow.spec.ts); no smoke, no areas.json.
  spec_args=("$@")
  echo "e2e: 回し直す spec ${#spec_args[@]} 本（E2E_ONLY_SPECS）: $*"
elif [ $# -gt 0 ] && [ "${E2E_CHANGED_SPECS_ONLY:-0}" = 1 ]; then
  # Implementer task checks while tasks run in parallel (user 2026-12-15): only the spec files the task
  # changed, no areas.json neighbourhood, no smoke; the orchestrator runs the related batch after merging.
  for f in "$@"; do
    case "$f" in apps/desktop/e2e/*.spec.ts) [ -f "../../$f" ] && spec_args+=("${f#apps/desktop/}") ;; esac
  done
  if [ ${#spec_args[@]} -eq 0 ]; then
    echo "e2e: このタスクで変えた spec は無い（E2E_CHANGED_SPECS_ONLY）。関係する e2e は統括が merge の後に回す。"
    exit 0
  fi
  echo "e2e: このタスクで変えた spec ${#spec_args[@]} 本だけ（E2E_CHANGED_SPECS_ONLY）: ${spec_args[*]}"
elif [ $# -gt 0 ]; then
  sel=$(node ../../scripts/e2e-select.mjs --root ../.. "$@") || fail 'e2e の spec 選択に失敗した。node scripts/e2e-select.mjs <変わったファイル> の出力を見る。対応表は apps/desktop/e2e/areas.json。'
  echo "$sel" | sed -n 2p
  if [ "$(echo "$sel" | sed -n 1p)" = SUBSET ]; then
    selected=$(echo "$sel" | sed -n '3,$p')
    while IFS= read -r s; do [ -n "$s" ] && spec_args+=("$s"); done <<EOF_SEL
$selected
EOF_SEL
    [ "${#spec_args[@]}" -gt 0 ] || fail 'e2e の spec 選択が 0 本（smoke も無い）。apps/desktop/e2e/areas.json の smoke を確認する。'
  fi
fi

# macOS: build the LSUIElement Electron copy the fixtures launch (scripts/electron-bg.mjs) up front.
node ../../scripts/electron-bg.mjs --strict >/dev/null || fail 'LSUIElement Electron コピーの作成失敗。node scripts/electron-bg.mjs の出力を見る。'
npm run build:e2e --silent >/dev/null 2>&1 || fail 'E2E 用ビルド失敗。npm run build:e2e -w @render-riff/desktop の出力を見る。'
node ../../scripts/e2e-build-marker.mjs check || fail 'E2E 用ビルドの印 (out-e2e/.e2e-build) が無い。'

# One e2e at a time on this machine (all worktrees): concurrent runs fight over the GPU and the vsync
# budget specs fail (tech-debt RF01). The lock covers the Playwright run only (not the build above).
# Released on any exit and on Ctrl-C / TERM. RENDER_RIFF_E2E_LOCK=0 skips it (see scripts/e2e-lock.sh).
. ../../scripts/e2e-lock.sh
trap e2e_lock_release EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
e2e_lock_acquire || fail 'e2e のロックを取れなかった（上のメッセージ参照）。'

# The e2e app runs on a temp sketch root (RENDER_RIFF_SKETCH_ROOT, set by e2e/fixtures.ts). A run
# that still touches the repo's sketches/ (modified, created or deleted files) fails the check.
sketch_snapshot() {
  (cd ../.. && find sketches -type f -print0 | sort -z | xargs -0 shasum 2>/dev/null; git status --porcelain --ignored -- sketches)
}
sketches_before=$(sketch_snapshot)

report=$(mktemp)
RENDER_RIFF_BACKGROUND=1 npx playwright test --reporter=json ${spec_args[@]+"${spec_args[@]}"} >"$report" 2>/dev/null
rc=$?
# Keep the last report (gitignored) for per-spec timings, e.g. to tune the smoke set in areas.json.
# A run of every spec (no spec filter) also becomes last-full-report.json; a subset never overwrites it.
# Per-spec seconds: node scripts/e2e-report.mjs [--top N]. TS03.
# Not under e2e/.results: that is Playwright's outputDir, emptied at the start of every run.
mkdir -p e2e/.reports && cp "$report" e2e/.reports/last-report.json 2>/dev/null
[ ${#spec_args[@]} -eq 0 ] && cp "$report" e2e/.reports/last-full-report.json 2>/dev/null
counts=$(node -e '
try {
  const s = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).stats;
  console.log(s.expected + " " + (s.unexpected + s.flaky));
} catch { console.log("0 0"); }' "$report")
# Names of tests that failed or only passed on retry (the JSON reporter output is not shown otherwise).
names=$(node -e '
try {
  const out = [];
  const walk = (suite, trail) => {
    const t = suite.title ? [...trail, suite.title] : trail;
    for (const sp of suite.specs ?? []) {
      for (const te of sp.tests ?? []) {
        if (te.status === "unexpected" || te.status === "flaky") {
          const err = te.results?.find((r) => r.error)?.error?.message?.split("\n")[0] ?? "";
          out.push("  - [" + te.status + "] " + [...t, sp.title].join(" > ") + (err ? " :: " + err.slice(0, 200) : ""));
        }
      }
    }
    for (const c of suite.suites ?? []) walk(c, t);
  };
  for (const s of JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).suites ?? []) walk(s, []);
  console.log(out.join("\n"));
} catch (e) { console.log("  (failed to parse the Playwright report: " + e.message + ")"); }' "$report")
sketches_after=$(sketch_snapshot)
passed=${counts% *}
bad=${counts#* }

# A selected run must have run exactly the selected spec files (Playwright's file filters are
# patterns; a filter that matched more or fewer files would make the subset silently wrong).
if [ -n "$selected" ]; then
  ran=$(node -e '
try {
  const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
  const files = new Set((r.suites ?? []).map((s) => "e2e/" + require("path").basename(s.file ?? s.title)));
  console.log([...files].sort().join("\n"));
} catch { console.log(""); }' "$report")
  [ "$ran" = "$(echo "$selected" | sort)" ] || fail "E2E が選んだ spec と違うファイルを回した。
選んだ: $(echo "$selected" | tr '\n' ' ')
回った: $(echo "$ran" | tr '\n' ' ')
scripts/e2e-select.mjs の出力と Playwright のファイル指定（run-check.sh の spec_args）を確かめる。"
fi

[ "$passed" -gt 0 ] || [ "$bad" -gt 0 ] || fail 'E2E が 0 件、または実行不能。0 件 green は不合格。npm run test:e2e -w @render-riff/desktop で原因を見る。'
{ [ "$rc" -eq 0 ] && [ "$bad" -eq 0 ]; } || fail "E2E 失敗 (passed=$passed failed=$bad)。失敗/flaky のテスト:
$names
npm run test:e2e -w @render-riff/desktop で失敗を見る。テストを弱めない。"
[ "$sketches_before" = "$sketches_after" ] || fail 'E2E がリポジトリの sketches/ を変更した。e2e は一時 sketch ルート (hook.sketchRoot / RENDER_RIFF_SKETCH_ROOT) だけを触る。sketches/ を直接読み書きする spec を直す。'
rm -f "$report"
echo "e2e: $passed passed"
