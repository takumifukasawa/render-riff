#!/usr/bin/env bash
# Harness entry for the E2E check: build with test hooks, run Playwright (Electron, background
# mode), fail when 0 tests ran. Run from the repo root.
set -u
cd "$(dirname "$0")/.." || exit 1

fail() {
  echo "$1"
  echo "ローカル実行: npm run test:e2e -w @render-riff/desktop （WebGPU が使える Mac が必要。CI/ヘッドレスでは動かない）"
  exit 1
}

# macOS: build the LSUIElement Electron copy the fixtures launch (scripts/electron-bg.mjs) up front.
node ../../scripts/electron-bg.mjs --strict >/dev/null || fail 'LSUIElement Electron コピーの作成失敗。node scripts/electron-bg.mjs の出力を見る。'
npm run build:e2e --silent >/dev/null 2>&1 || fail 'E2E 用ビルド失敗。npm run build:e2e -w @render-riff/desktop の出力を見る。'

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
rm -f "$report"
sketches_after=$(sketch_snapshot)
passed=${counts% *}
bad=${counts#* }

[ "$passed" -gt 0 ] || [ "$bad" -gt 0 ] || fail 'E2E が 0 件、または実行不能。0 件 green は不合格。npm run test:e2e -w @render-riff/desktop で原因を見る。'
{ [ "$rc" -eq 0 ] && [ "$bad" -eq 0 ]; } || fail "E2E 失敗 (passed=$passed failed=$bad)。npm run test:e2e -w @render-riff/desktop で失敗を見る。テストを弱めない。"
[ "$sketches_before" = "$sketches_after" ] || fail 'E2E がリポジトリの sketches/ を変更した。e2e は一時 sketch ルート (hook.sketchRoot / RENDER_RIFF_SKETCH_ROOT) だけを触る。sketches/ を直接読み書きする spec を直す。'
echo "e2e: $passed passed"
