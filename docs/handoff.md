# handoff — 現在地

<!-- 最終更新は絶対日付で。session-handoff が更新し、session-catchup が最初に読む。 -->

最終更新: 2026-12-19

## いま何をしているか（1〜3 行）

F2 Timeline の slice C（audio / tempo / events、決定 0037）は 2026-12-19 に完了した（CA0〜CA8b、最終レビュー 1 体、修正 RF1 / RF2、SC04 のテストの競合の修正。経緯は plans/active/f2-timeline.md の Progress）。同じ日に実装役の検査を `harness check --task` に切り替えた（harness 2.12.0、決定 0039）。並行して別セッションが UI 入力部品を vernia-ui リポジトリで進めている（決定 0038）。stage4 は push していない。

## 状態

| 項目 | 状態 | 出典 |
|---|---|---|
| 段階1〜3 | 完了・push 済み（main） | plans/completed/ |
| 段階4 | 4a / 4b / 4c、試用後の作業、最終レビュー修正（RV / PF）、UI kit（0017、UI03-UI12）、応答性（RF01-RF04）、SV01 spike が `stage4` に merge 済み。残りは T408 と backlog（T419 / T420）。SV02 も完了 | 計画の Tasks 表と決定ログ、decisions/0011-0018 |
| F7 | 完了・試用済み・push 済み（2026-12-06） | plans/completed/f7-ai-control.md |
| F1 | slice A / B / C 完了・push 済み（slice C は b6a6887、2026-12-09）。slice C: `render-riff/iphone`・`render-riff/midi`（plugin、`project.json` の `settings.modules` で無効化、Inspector の Modules セクション）、`render-riff/vfx` の `burst`、MIDI の keyboard device（Inspector の MIDI、既定 off、keymap は localStorage）、デモ `sketches/scenes/f1-demo.scene.json` + e2e。最終レビュー 4 観点（high 0）→ RC01 / RC02。slice D（spawn）は A〜C の試用後に決める | plans/active/f1-scripts.md |
| push | `stage4` は 2e150668（slice C 完了と harness 2.12.0、2026-12-19）まで push 済み。push の関門のセキュリティレビュー（reviewer 1 体、blocking 0）と pre-push の leak-audit を通した | `git log --oneline origin/stage4..HEAD`、.harness/state/reports/push-security-review.md |
| SV02 | SV02a-i・SV02f・最終レビュー修正（SV02R / SV02R2）まで merge 済み（42f173b）。エンジンが Scene view のパーツを描く形だけになった（フラグと 2D の描画は削除）。ユーザー目視済み | plans/completed/sv02-engine-drawn-gizmo.md |
| 検査の高速化 | 完了（CS01〜CS06、CSR01、2026-12-09）。タスクの `--since` は関係する e2e だけ（areas.json + smoke 5 本、docs だけなら 30 s）、`--full` は全部。e2e は機械全体で 1 本ずつ（`scripts/e2e-lock.sh`）なので worktree を並べてよい。人の作業: 本番の機材で `IDLE_FRONT=1` の idle spike（tech-debt RF01 "CS06"） | plans/completed/check-speed.md、decisions/0025・0026 |
| harness | 2.12.0。実装役の検査は `E2E_CHANGED_SPECS_ONLY=1 harness check --task <ID> --since <start>`（決定 0039）、統括は merge 後に `--since` で関係する e2e を 1 回、`--full` は最終レビューとリリースの前 | `bash .harness/bin/harness status` / `doctor`、決定 0039 |
| プロジェクトのスキル | `worktree-task` / `dev-run`（`scripts/agent/`）。汎用版は agent-skills の PR #2（`parallel-worktree-task` / `skill-candidates-from-logs`、レビュー待ち） | `.agents/skills/`、docs/README.md |

## NEXT（依存順）

1. **テスト方法の見直し**（[plans/active/test-strategy.md](plans/active/test-strategy.md)）。TS01〜TS05 は済み（TS05 は 2026-12-11 に TS05a / TS05b の 2 段で完了: `host/engine-service/` に `context.ts`、`play.ts`、`scripts.ts`、`params.ts`。F2 の `timeline.ts` も同じ形 `createTimeline(ctx, deps)` + areas.json の行で足す）。
   - 小さい残りも済み（2026-12-11）: 古いコメントを 0027 に合わせた（fc8fb67）。全 spec の実行で `last-full-report.json` を作った（282 passed / 0 flaky、754 s。`node scripts/e2e-report.mjs --top 10`）。段 4-5（e2e から assertion を外す）は計画の決定ログどおり、F2 と並行で段 1 の計測を見て決める。
   - stage4 は push していない（TS03〜TS05、決定 0027、harness 2.8.0 ほか）。push に `--full` は要らない（harness 2.8.0）。区切りで push する。
2. **slice C の試用（ユーザー）と次の slice の決定** slice C は完了。capture-result で撮った（2026-12-19、`.capture-result/latest/`。Frames / Beats / Tempo popover / marker 選択 / Show deck）。試用で見てほしい点: Audio 行のラベルやレーンをクリックしても Detail が Audio に切り替わらない（ドラッグでだけ切り替わる。撮影役が e2e で再現、不具合の可能性が高い）。試用の指摘を受けてから、次の slice（計画の "D (later)" の項目から選ぶ）を決める。
   - 後回し（0029 / 0032 / 0033 / 0035 / 計画の "D (later)"）: 独自 easing の編集、key のコピー / 貼り付け、Normalize、clip の入れ子 / ループ / 速度、重み付き tangent、clip の blending、entity なしで param の key を打つ、Project パネルの rename と参照の書き換え。
   - 次の slice の実装役は 60 turn 前後に分け、指示に「Entry points」を書く（決定 0039）。同じ集計（`python3 scripts/agent/transcript-tokens.py <実装役の transcript>`）で CA5〜CA8b（93〜125 turn、2.1〜3.5M）と比べる。
3. **A7（grade）の揺れの調査** slice C の後、load average 6.5 でも単独で 3 回中 1 回落ちた。output の毎フレームの処理（iPhone の姿勢、MIDI の値の固定、警告）が増えた影響か、9e850e1 と今で数十回ずつ回して比べる（TS02 のタイミングの段と一緒に扱ってよい）。SC04 は同じ種類に見えたが、テストの競合だった（tech-debt 2026-12-05、返済済）。A7 も undo / apply の後の await 漏れを先に疑う。
4. F1 の試用（ユーザー）: デモ `sketches/scenes/f1-demo.scene.json`、Inspector の MIDI "Keyboard device"、Modules セクション。確かめてほしい決定: keyboard device は packaged でも使える（既定 off）、keymap は localStorage。その後 slice D（spawn）を決める。
5. 残り: T408（LiMixer とのルック比較、人間）、packaged の app で `rr-script:` の import（tech-debt 2026-12-08）、project.ts resolveOnce の同期 stat、プロジェクターでの配置の確認、Windows のメニューバーの目視。
6. 後で決める: 見た目の調整（Storybook は入れず、0017 の design reference page + `vj-tokens.css`）、拡張の付け外し（F5 と一緒に設計）。native wgpu は別セッションで扱う。

## 未確定事項（人間の判断待ち）

- 作業フォルダにユーザーの未 commit の変更がある（統括は触っていない）: `sketches/default/acceleration.glsl`（vitest の U09 / default-spread が落ちる）。`sketches/timelines/timeline.timeline.json` / `timeline-2.timeline.json` は commit しない（ユーザー 2026-12-19）: Prettier で整形し、`.git/info/exclude` でこの clone だけ無視した（`--since` の変更扱いと全 e2e の実行が止まる。アプリが書式を戻すと `--full` の format が再び落ちる）。
- stage4 の push はユーザーが決める（origin より 720 commit 超先、2026-12-15）。


- タスク管理を GitHub issue と `.harness/state/stages.json` のどちらを正にするか（Orca のワークフローに載せる案。ユーザー検討中、2026-12-05）。決めたら decision に書く。公開文の検査は必須: leak-audit の `gh` 投稿 hook を `~/.claude-personal/settings.json` の PreToolUse に接続済み（2026-12-06）。
- `.task-board/tasks.json`（Orca のタスクボードのデータ）は追跡したままにする（ユーザー 2026-12-07。SA07 の commit 89d9da9 で入り、push 済み）。中身はコミット時と push 時の leak-audit が見る。ルートの `tasks.json`（未追跡）は `.git/info/exclude` でローカルに無視したまま。

- native wgpu（Q155 / Q157）は別セッションで扱うので、このリポジトリの handoff では追わない（2026-12-04 ユーザー）。

- Q34（2026-11-28 回答: 一旦 ok）: エディターと同じディスプレイでも手動の全画面を許す（戻すのは出力をクリックして Cmd+Shift+F）。decision 0011 #5 に記録。
- 同梱フォント（保留と決定済み。テーマ作成時に選ぶ）。
- フォグ / FXAA の出所は確認済み（2026-11-27）: FXAA は catlikecoding の FXAA チュートリアルに沿った実装（コードは MIT-0、本文は CC BY-NC-SA 4.0）と Simon Rodriguez のブログ記事（ライセンスの記載なし）、NVIDIA の白書が出典。フォグは Kayac のブログ、hiryma/UnitySamples（MIT）、hikita12312 さんのはてなブログ（ユーザーのブログではない、ライセンスの記載なし）が出典。段階4 では、どちらもアルゴリズムから書き直す。
- Naga 改修を上流に送るか。CSS ライブ編集を入れるか。

## 運用メモ

- Electron は Claude Code から起動すると、LSUIElement の複製（`scripts/electron-bg.mjs`）で裏で起動する。前面に出すなら `RENDER_RIFF_BACKGROUND=0`。
- 裏起動（`npm run dev:bg`、e2e など）のウィンドウは画面外に置かれる（T318）。ユーザーに画面を見てもらうときだけ `RENDER_RIFF_BACKGROUND=0 npm run dev` で通常起動する（前面に出るので、頼まれたときだけ）。
- `.harness/state/` は F1 slice A 用（2026-12-06）。F7 の state は `.harness/state/archive-f7/`、stage4 の state は `archive-stage4/`。
- worktree の中で `git stash` を使わない（stash の一覧は共有。learnings 参照）。
- clone 直後の手順はリポジトリ直下の README.md。
- 並行作業の worktree は `worktree-task` スキル（`scripts/agent/wt-new.sh` / `wt-setup.sh` / `wt-merge.sh`）で作成・取り込み・削除する。アプリを起動して確かめるのは `dev-run` スキル（`scripts/agent/dev-run.sh`）。
- コミットのたびに速い検査が約 1 分かかる（typecheck が最長）。遅すぎるなら checks.sh で fast から外すか相談する（未決）。
- 本体の作業ツリーで、ユーザーが Codex で作業していることがある。見覚えのない変更は退避する前に確認する。
