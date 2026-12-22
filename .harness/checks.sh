# .harness/checks.sh — このプロジェクトの検査一覧（seed: プロジェクトが編集する。harness update は触らない）
#
# 書式:  check [fast] "<表示名>" "<コマンド>"
#   fast を付けた検査は pre-commit（harness check --fast）でも走る。数秒で終わるものだけに付ける。
#   on "<パス…>" を付けた検査は、そのパスが変わったときだけ普段の harness check で回る（時間のかかる検査に付ける。
#   パスは広めに取る）。harness check --full では全部回る。push の関門は既定で --full を求めない（harness 2.8.0。求めるなら先頭に PUSH_FULL_CHECK=always）。--full は最終レビューの前とリリースの前。
#   並列に回すなら、このファイルの先頭（最初の check より前）に CHECK_JOBS=auto（または数）を書く。
#   他の検査と同時に走らせられない検査（同じポート・固定の一時ファイル・同じ DB を使う）は
#   check serial "<表示名>" "<コマンド>" で登録する。既定は直列。
#
# 原則:
# - 各コマンドの失敗出力には「どう直すか」「どの doc を読むか」を含める。
# - 検査は「回避手段」も見る。テスト 0 件で green、除外リストへの追記、フラグ ON 設定の追加 など、
#   通すための抜け道を同じ検査で塞ぐ。エージェントの自己申告ではなく実行結果で判定するのが目的。
# - 機械で判定しきれない項目は自動 pass にせず「要確認」として人間に回す（例: 共有テーブルの変更、画面側のフラグ漏れ）。

# --- 例（SmartHR の 12 項目から。プロジェクトに合わせて書き換える） ---
# check fast "lint"                 "npm run lint"
# check fast "typecheck"            "npm run typecheck"
# check      "tests green (>0)"     "out=\$(npm test -- --json 2>&1); n=\$(echo \"\$out\" | jq .numTotalTests); [ \"\$n\" -gt 0 ] || { echo 'テストが 0 件。0 件で green は不合格。受け入れ条件をテストに落とす。'; exit 1; }"
# check      "flag OFF = baseline"  "bash scripts/check-flag-off-behavior.sh"        # フラグ ON 設定の追加も検知
# check      "changed files in scope" "bash scripts/check-allowed-paths.sh .harness/allowed-paths.txt"  # 許可パスの定義は 1 ファイルだけ
# check      "no new dep violations" "bash scripts/check-dependency-direction.sh"      # 除外リストへの追記も検知。docs/architecture.md の不変条件
# check      "TDD trace in commits"  "bash scripts/check-tdd-trace.sh"                 # test → impl の順にコミットがあるか
# check      "NEEDS HUMAN: shared tables" "git diff --name-only origin/main | grep -q '^db/schema' && { echo '要確認: 共有テーブルの変更あり。人間がレビュー。'; exit 1; } || true"

check fast "docs index exists" "test -f docs/README.md || { echo 'docs/README.md が無い。docs の索引。agent-harness の docs-template/README.md から作る。'; exit 1; }"
check      "doctor: FAIL 0"    "bash .harness/bin/harness doctor || { echo 'doctor が FAIL を報告した。上の FAIL 行の「→」に従って直す。'; exit 1; }"

# --- render-riff (T01) ---
check fast related "npx eslint --no-warn-ignored" "lint" "npm run lint --silent || { echo 'ESLint 失敗。npx eslint . --fix で自動修正し、残りは指摘箇所を手で直す。'; exit 1; }"
check fast related "bash scripts/typecheck-if-ts.sh" "typecheck" "npm run typecheck --silent || { echo '型エラー。出力の file(line,col) を直す。strict を緩めない。'; exit 1; }"
check fast related "npx prettier --check --ignore-unknown" "format" "npm run format:check --silent || { echo 'Prettier 違反。npm run format で整形してから再実行。'; exit 1; }"
check fast "scripts syntax (node --check)" "for f in scripts/*.mjs; do node --check \"\$f\" || { echo \"構文エラー: \$f。上の出力の行を直す。\"; exit 1; }; done"
# --- render-riff (T312): packages never import apps/*; packages import only declared deps; browser packages use no node: builtins ---
check fast "package dependency direction" "node scripts/check-package-deps.mjs || { echo '依存の向き違反。上の各行の指示に従う（packages は apps/* を import しない。必要なコードはパッケージへ移すか、アプリ側から注入する）。docs/architecture.md の Dependency direction。'; exit 1; }"
# --- render-riff (DG3): docs/design/guidelines/ is shared with other projects: no project name, repo path, decision number, or link out of the folder ---
check fast "design guidelines are portable" "node scripts/check-design-portable.mjs || { echo '共通のデザインガイドライン（docs/design/guidelines/）にプロジェクト固有の語かフォルダ外へのリンクが入った。上の各行の「->」に従い、その記述を docs/design/render-riff.md へ移すか、語を使わずに書き直す。docs/design/README.md の「分け方の規則」。'; exit 1; }"
# TL15: related goes through scripts/vitest-related.mjs (project-owned): a crates/shader-compiler* change also selects the tests that import the compiler package.
# --- render-riff (T03): WASM build before vitest (the vitest check also builds it when dist/ is missing) ---
check on "crates/ packages/shader-compiler-wasm/ scripts/build-wasm.sh Cargo.toml Cargo.lock" "wasm build" "bash scripts/build-wasm.sh || { echo 'WASM ビルド失敗。bash scripts/build-wasm.sh の出力を見る。wasm-bindgen-cli は Cargo.lock の wasm-bindgen と同版を .tools/ に入れる（スクリプトが自動）。wasm-pack は使わない。crates/shader-compiler/README.md#wasm'; exit 1; }"
# vitest.config.ts includes apps/*/src and packages/*/src (.test.ts/.tsx), so apps/ios web tests are picked up once they exist
check related "node scripts/vitest-related.mjs" "vitest (>0 tests)" "{ test -f packages/shader-compiler-wasm/dist/shader_compiler_wasm.js || bash scripts/build-wasm.sh >/dev/null 2>&1 || { echo 'WASM 未ビルドでビルドも失敗。bash scripts/build-wasm.sh で原因を見る。'; exit 1; }; }; f=\$(mktemp); npx vitest run --reporter=json --outputFile=\$f >/dev/null 2>&1; rc=\$?; n=\$(node -e 'try{console.log(JSON.parse(require(\"fs\").readFileSync(process.argv[1],\"utf8\")).numTotalTests)}catch{console.log(0)}' \$f); [ \$rc -eq 0 ] || node -e 'try{const j=JSON.parse(require(\"fs\").readFileSync(process.argv[1],\"utf8\"));for(const t of j.testResults){if(t.status!==\"passed\"&&t.message)console.log(\"FAILED FILE\",t.name,String(t.message).slice(0,400));for(const a of t.assertionResults)if(a.status===\"failed\")console.log(\"FAILED\",a.fullName,String(a.failureMessages&&a.failureMessages[0]).slice(0,400))}}catch(e){console.log(\"no vitest JSON:\",e.message)}' \$f; rm -f \$f; [ \"\$n\" -gt 0 ] || { echo 'Vitest が 0 件、または実行不能。npx vitest run で原因を見る。受け入れ条件をテストに落とす。0 件 green は不合格。'; exit 1; }; [ \$rc -eq 0 ] || { echo 'Vitest 失敗。npx vitest run で失敗テストを直す。テストを弱めない。'; exit 1; }"
check      "cargo test"   "cargo test --workspace || { echo 'cargo test 失敗。失敗したテストを直す。'; exit 1; }"
check fast "cargo fmt"    "cargo fmt --all --check || { echo 'rustfmt 違反。cargo fmt --all で整形。'; exit 1; }"
check      "cargo clippy" "cargo clippy --workspace -- -D warnings || { echo 'clippy 警告。指摘を直す（allow で黙らせない）。'; exit 1; }"
# --- render-riff (T10): E2E, real WebGPU on a Mac; not fast/pre-commit ---
# CS02 / TS04 (decisions 0025, 0027): with --since, related passes the changed files and run-check.sh
# runs only the specs scripts/e2e-select.mjs picks (changed specs + apps/desktop/e2e/areas.json + smoke;
# unmapped app code -> core set + import neighbourhood; files in `all` -> every spec). --full (before
# review / push) and a plain check run every spec. harness check --task / --retry (2.11.0) reruns a
# failed e2e check once through scripts/rerun-failed-e2e.sh: only the failed specs, alone.
# TS10 (decision 0040): timing tests (@perf / @timing) run in a task check only for a perf scope
# (test_scope.perf, areas.json perf / perfPaths); --full runs them as phase 2 (scripts/perf-check.sh).
check serial on "apps/desktop/ crates/ packages/ scripts/ tools/ sketches/ package.json package-lock.json tsconfig.base.json Cargo.toml Cargo.lock" related "bash apps/desktop/e2e/run-check.sh" rerun "bash scripts/rerun-failed-e2e.sh" "e2e (electron, real WebGPU; incl. capture spec with fake sender)" "bash apps/desktop/e2e/run-check.sh"
# --- render-riff (T11): packaged app ---
check serial on "apps/desktop/ crates/ packages/ scripts/" "packaged app compiles (smoke)" "bash scripts/smoke-packaged.sh || { echo 'パッケージ版のスモーク失敗。bash scripts/smoke-packaged.sh の出力を見る。WASM は Resources/shader-compiler-wasm（asar 外）、docs/architecture.md の Packaging 節。'; exit 1; }"
# --- render-riff (S01): iOS app ---
check on "apps/ios/" "ios simulator build" "log=\$(mktemp); bash apps/ios/scripts/ios-build.sh sim >\$log 2>&1 || { tail -40 \$log; rm -f \$log; echo 'iOS Simulator ビルド失敗。上の出力を見る。cd apps/ios && npm run ios:build:sim で再現。手順: apps/ios/README.md'; exit 1; }; rm -f \$log"
check on "apps/ios/CaptureCore/" "swift test (CaptureCore)" "npm run swift:test -w @render-riff/ios || { echo 'CaptureCore の swift test 失敗。cd apps/ios && npm run swift:test。失敗テストを直す（テストを弱めない）。packages/frame-format-swift の構造体を変えた直後に作業ツリーで通るのに落ちる・値が化ける・Index out of range で落ちるなら、古い増分ビルド（CaptureCore が FrameFormat を @_exported で再公開しているためテストターゲットが再コンパイルされない）を疑い、rm -rf apps/ios/CaptureCore/.build してから回し直す（docs/learnings.md）。'; exit 1; }"
# --- render-riff (S03): Swift side of the wire format (golden fixtures cross-checked with TS) ---
check on "packages/frame-format-swift/ packages/frame-format/" "swift test (FrameFormat)" "cd packages/frame-format-swift && out=\$(swift test 2>&1); s=\$?; echo \"\$out\" | tail -30; [ \$s -eq 0 ] || { echo 'swift test 失敗（FrameFormat）。cd packages/frame-format-swift && swift test で失敗を見る。fixtures の差分なら TS 側 (UPDATE_FIXTURES=1 npx vitest run packages/frame-format) と Swift 側 (UPDATE_FIXTURES=1 swift test) のどちらの変更が意図かを決めて再生成する。packages/frame-format/README.md の Fixtures 節。'; exit 1; }; echo \"\$out\" | grep -Eq 'Executed [1-9][0-9]* tests' || { echo 'XCTest が 0 件。0 件 green は不合格。Tests/FrameFormatTests を確認する。'; exit 1; }"

# --- leak-audit (2026-11-26): private terms / secrets in staged changes. Terms in gitignored .public-check.local (per machine). ---
check fast "leak-audit: staged" "sh .githooks/leak-audit.sh pre-commit || { echo 'leak-audit が非公開の語や秘密を検出した。上の行を置き換える（端末 ID・チーム ID・端末名・手元の IP は env や <placeholder> に）。誤検知なら .leak-audit-allow に公開テキストの正規表現を足す。'; exit 1; }"

# --- render-riff (2026-11-29): project skills live in .agents/skills (Codex) and .claude/skills (Claude) with the same content ---
check fast "project skills mirrored" "for s in worktree-task dev-run; do diff -r .agents/skills/\$s .claude/skills/\$s || { echo \"スキル \$s の 2 つの写しが食い違う。.agents/skills/\$s を正として cp -R .agents/skills/\$s/. .claude/skills/\$s/ で揃える（新しいプロジェクトのスキルを足したらこの検査の一覧にも足す）。\"; exit 1; }; done"

# --- render-riff (UI01, decision 0017): no OS-native controls outside renderer/src/kit/ (allow-list shrinks in UI02 / UI03) ---
check fast "native controls only in the kit" "node scripts/check-native-controls.mjs || { echo 'kit/ の外にネイティブコントロール（<select>・checkbox/radio/range/number・title=・<details>・window.confirm 等）が増えた。上の行の「->」にある kit の部品（renderer/src/kit/）に置き換える。許可リストは無い（UI03 で空にして廃止）。docs/decisions/0017-designed-ui-kit.md'; exit 1; }"

# --- render-riff (UI05, decision 0017 addendum Q132): no raw colours / px sizes / palette classes outside the tokens and the kit (allow-list shrinks in UI03) ---
# --- render-riff (UI03, decision 0017 "everything designed"): no UA defaults left on outside the kit's global layer (no allow-list)
check fast "no user-agent defaults outside the kit" "node scripts/check-ua-defaults.mjs || { echo 'kit の外でブラウザ/OS の既定の見た目が残った（outline:none・appearance・scrollbar 指定・resize・spellCheck/autoComplete 無しの入力・ネイティブ picker・OS メニューが出うる contextmenu・drag preview 無しの draggable）。上の行の「->」に従う。許可リストは無い。docs/decisions/0017-designed-ui-kit.md の Implemented (UI03)'; exit 1; }"

# --- render-riff (UI08, decision 0017 "Implemented (UI08)"): a hover / focus / pressed / selected state never resizes a box (static half; e2e design-stable.spec.ts measures the real boxes)
check fast "no state rule resizes a box (layout stability)" "node scripts/check-layout-stability.mjs || { echo 'hover / focus / pressed / selected などの状態ルール（CSS の :hover・[aria-selected] 等、Tailwind の hover: / aria-*:）が font-weight・padding・margin・border 幅・width / height 等を変えている。状態は色・background・outline・box-shadow・opacity・transform で描く（箱の大きさを変えると隣が動く）。上の行の「->」に従う。許可リストは無い。本当に必要なら layout-exempt: 理由 のコメント。docs/decisions/0017-designed-ui-kit.md の Implemented (UI08)'; exit 1; }"

# --- render-riff (UI10, decision 0017 "Implemented (UI10)"): the usage map's hand-made list is empty (no own <button> / widget role / clickable div outside the kit)
check fast "no hand-made controls outside the kit (usage map)" "node scripts/check-handmade-controls.mjs || { echo 'kit/ の外に手作りのコントロール（<button>・<input>・ARIA widget role の div・onClick の div / li 等）が増えた。上の行の「->」に従い kit の部品（Button / IconButton / Tabs / Menu / ListRow + ListBox / NumberField ...）に置き換える。部品が足りなければ kit に足す（variant・ギャラリーカード・States 行・stability ブロック付き）。許可リストは無い。canvas の当たり判定など本当に置き換えられないものだけ handmade-exempt: 理由 のコメントと 0017 への記載。docs/decisions/0017-designed-ui-kit.md の Implemented (UI10)'; exit 1; }"

check fast "no raw colours / px sizes outside the tokens" "node scripts/check-raw-values.mjs || { echo 'トークンと kit/ の外に生の色（#hex・rgb()・Tailwind の text-red-400 や bg-[#..]）か px サイズが増えた。上の行の「->」に従い、styles/vj-tokens.css のトークン（var(--vj-...) / bg-vj-* 等）か kit の rr-* クラスに置き換える。足りない役割はトークンを足す。見た目ではなくデータ（値から作るスウォッチ色等）なら同じ行か前の行に token-exempt: 理由 のコメント。許可リストは無い（1 件でも落ちる）。docs/decisions/0017-designed-ui-kit.md'; exit 1; }"
