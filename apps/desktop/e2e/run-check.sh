#!/usr/bin/env bash
# Harness entry for the E2E check: build with test hooks, run Playwright (Electron, background
# mode), fail when 0 tests ran. Run from the repo root.
set -u
cd "$(dirname "$0")/.." || exit 1

fail() {
  rm -f "${report:-}"
  echo "$1"
  echo "ローカル実行: npm run test:e2e -w @render-riff/desktop （WebGPU が使える Mac が必要。CI/ヘッドレスでは動かない）"
  exit 1
}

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
RENDER_RIFF_BACKGROUND=1 npx playwright test --reporter=json >"$report" 2>/dev/null
rc=$?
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

[ "$passed" -gt 0 ] || [ "$bad" -gt 0 ] || fail 'E2E が 0 件、または実行不能。0 件 green は不合格。npm run test:e2e -w @render-riff/desktop で原因を見る。'
{ [ "$rc" -eq 0 ] && [ "$bad" -eq 0 ]; } || fail "E2E 失敗 (passed=$passed failed=$bad)。失敗/flaky のテスト:
$names
npm run test:e2e -w @render-riff/desktop で失敗を見る。テストを弱めない。"
[ "$sketches_before" = "$sketches_after" ] || fail 'E2E がリポジトリの sketches/ を変更した。e2e は一時 sketch ルート (hook.sketchRoot / RENDER_RIFF_SKETCH_ROOT) だけを触る。sketches/ を直接読み書きする spec を直す。'
rm -f "$report"
echo "e2e: $passed passed"
