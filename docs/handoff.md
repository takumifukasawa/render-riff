# handoff — 現在地

<!-- 最終更新は絶対日付で。session-handoff が更新し、session-catchup が最初に読む。 -->

最終更新: 2026-12-13

## いま何をしているか（1〜3 行）

段階5 のロードマップ（[plans/active/stage5-roadmap.md](plans/active/stage5-roadmap.md)）。F7（AI から操作する外部 API + MCP ブリッジ、決定 0021）は完了・push 済み。2026-12-06 に F1 スクリプトを設計した（grilling round 1〜10、決定 [0022](decisions/0022-scripts-components-modules.md)、計画 [plans/active/f1-scripts.md](plans/active/f1-scripts.md)）。F1 の slice A（土台）は 2026-12-07 に完了・push 済み。slice B（ユーザーの script）も 2026-12-08 に完了（SB00〜SB07、SB03b、SB05b、最終レビュー修正 RB01 / RB02）。scene v6 / v7（actor を primary component に統合、回転を YXZ の度で保存、決定 [0024](decisions/0024-scene-v6-entities-and-rotation.md)）も 2026-12-08 に完了（V601〜V606、最終レビュー修正 V6R01）。2026-12-09 に検査の高速化（check-speed）を完了し、同日 F1 slice C（SC01〜SC05、SC04b、最終レビュー修正 RC01 / RC02）も完了・push した（b6a6887）。次はテスト方法の見直し（[plans/active/test-strategy.md](plans/active/test-strategy.md)、TS01 / TS02）。

## 状態

| 項目 | 状態 | 出典 |
|---|---|---|
| 段階1〜3 | 完了・push 済み（main） | plans/completed/ |
| 段階4 | 4a / 4b / 4c、試用後の作業、最終レビュー修正（RV / PF）、UI kit（0017、UI03-UI12）、応答性（RF01-RF04）、SV01 spike が `stage4` に merge 済み。残りは T408 と backlog（T419 / T420）。SV02 も完了 | 計画の Tasks 表と決定ログ、decisions/0011-0018 |
| F7 | 完了・試用済み・push 済み（2026-12-06） | plans/completed/f7-ai-control.md |
| F1 | slice A / B / C 完了・push 済み（slice C は b6a6887、2026-12-09）。slice C: `render-riff/iphone`・`render-riff/midi`（plugin、`project.json` の `settings.modules` で無効化、Inspector の Modules セクション）、`render-riff/vfx` の `burst`、MIDI の keyboard device（Inspector の MIDI、既定 off、keymap は localStorage）、デモ `sketches/scenes/f1-demo.scene.json` + e2e。最終レビュー 4 観点（high 0）→ RC01 / RC02。slice D（spawn）は A〜C の試用後に決める | plans/active/f1-scripts.md |
| push | `stage4` は b6a6887（F1 slice C、2026-12-09）まで push 済み。push 前の `--full` は 2 回とも 23/1（A11、次に A7。どちらもタイミングの既知の失敗）で、ユーザーが手で push | `git log --oneline origin/stage4..HEAD` |
| SV02 | SV02a-i・SV02f・最終レビュー修正（SV02R / SV02R2）まで merge 済み（42f173b）。エンジンが Scene view のパーツを描く形だけになった（フラグと 2D の描画は削除）。ユーザー目視済み | plans/completed/sv02-engine-drawn-gizmo.md |
| 検査の高速化 | 完了（CS01〜CS06、CSR01、2026-12-09）。タスクの `--since` は関係する e2e だけ（areas.json + smoke 5 本、docs だけなら 30 s）、`--full` は全部。e2e は機械全体で 1 本ずつ（`scripts/e2e-lock.sh`）なので worktree を並べてよい。人の作業: 本番の機材で `IDLE_FRONT=1` の idle spike（tech-debt RF01 "CS06"） | plans/completed/check-speed.md、decisions/0025・0026 |
| harness | 2.8.1。実装後の検査は `harness check --since auto`（e2e は関係する spec だけ、決定 0025）。`--full` は最終レビューとリリースの前（2.8.0 から push には要らない） | `bash .harness/bin/harness status` / `doctor` |
| プロジェクトのスキル | `worktree-task` / `dev-run`（`scripts/agent/`）。汎用版は agent-skills の PR #2（`parallel-worktree-task` / `skill-candidates-from-logs`、レビュー待ち） | `.agents/skills/`、docs/README.md |

## NEXT（依存順）

1. **テスト方法の見直し**（[plans/active/test-strategy.md](plans/active/test-strategy.md)）。TS01〜TS05 は済み（TS05 は 2026-12-11 に TS05a / TS05b の 2 段で完了: `host/engine-service/` に `context.ts`、`play.ts`、`scripts.ts`、`params.ts`。F2 の `timeline.ts` も同じ形 `createTimeline(ctx, deps)` + areas.json の行で足す）。
   - 小さい残りも済み（2026-12-11）: 古いコメントを 0027 に合わせた（fc8fb67）。全 spec の実行で `last-full-report.json` を作った（282 passed / 0 flaky、754 s。`node scripts/e2e-report.mjs --top 10`）。段 4-5（e2e から assertion を外す）は計画の決定ログどおり、F2 と並行で段 1 の計測を見て決める。
   - stage4 は push していない（TS03〜TS05、決定 0027、harness 2.8.0 ほか）。push に `--full` は要らない（harness 2.8.0）。区切りで push する。
2. **F2 Timeline**（[plans/active/f2-timeline.md](plans/active/f2-timeline.md)、決定 [0028](decisions/0028-f2-timeline.md)、[0029](decisions/0029-f2-b1-timeline-editing.md)）。**A0〜A2 と B1 が完了**（B1 は 2026-12-13）。B1 は editor が timeline の文書を持つ形（ファイルごとの undo、自動保存、外部変更の取り込み、scene と同じ seq での output への mirror）、Timeline パネル（drag 編集、詳細の行、+ Track、toolbar、Select、New timeline、Preview の規則）、`timeline.apply` / `timeline.create`（API と MCP）。最終レビューの修正 RB1〜RB3 の後の `--full` は pass=24 fail=0（fbc90b8b）。パネルはまだ実アプリで目視していない（capture-result を勧める）。X1 A1〜A3（renderer に依存しない中間層: 決定 [0030](decisions/0030-x1-renderer-neutral-layer.md)、`packages/features`、検査 C1〜C8）も 2026-12-13 に完了（[plan](plans/completed/x1-neutral-layer.md)、最終 `--full` は pass=24 fail=0、b4f74a23）。A4 / A5 は F6 で。B2a（Record モード: 決定 [0031](decisions/0031-f2-b2-record-mode.md)、Inspector / gizmo / Align to View の Record、toolbar の Rec、REC 表示と Undo 付きの通知、Edit Preview で timeline の値を editor に表示）も 2026-12-13 に完了（最終 `--full` は pass=24 fail=0、23dd50a0）。Timeline パネルと Record はまだ実アプリで目視していない（capture-result を勧める）。B2b（Inspector の key マーカーと click-to-key: 決定 [0032](decisions/0032-f2-b2b-key-markers.md)、command `timeline.keyField` / `timeline.removeFieldKey`、Preview 直後の seek 消失の修正）も 2026-12-13 に完了（最終 `--full` は pass=24 fail=0、5197f48d）。2026-12-14: ユーザーが初めて実アプリで試し、手直し TP1 / TP2（Timeline パネルの文字サイズ、プレイヘッドのつまみと終わりの線、負の frame を出さない、+ Track の Scene params 分離と数値だけ）と curve editor（決定 [0033](decisions/0033-f2-curve-editor.md)、Dope / Curves 切替、tangent の編集、Position の帯を 1 本に、command と API）を完了（最終 `--full` は pass=24 fail=0、8061acf8）。2026-12-15: ユーザーの試用を受けて、効く tangent の欄だけを出す（RC5）、key の形を補間の種類で描く（RC6 / RC7）、Inspector は選んだものだけ・何も選んでいないときに全体の設定（決定 [0034](decisions/0034-inspector-scope.md)、Esc で選択を外す）、clip の操作（決定 [0035](decisions/0035-f2-clip-operations.md)、分割・空きへの追加・複製・コピーと貼り付け・端をプレイヘッドへ、AE 式のショートカット、clip と空きのメニュー）を完了（最終 `--full` は pass=22 fail=2: 整形はユーザーの未追跡 `sketches/timelines/*.timeline.json`、e2e は既知の SC04 と負荷の A5、narrow は TK2 で修正済み）。同日 2 回目の試用の指摘 H1〜H8（詳細の行の欄を固定、前 / 次の key ボタン、+ Track のスクロールと重複禁止、最後の key を消しても行を残す、出力を閉じたときの Start output、右クリック / ダブルクリックで key 追加、clip の端の drag と Alt+drag の ease）も完了（`--full` は 89a5149c で pass=21 fail=3: 整形と vitest 2 件はユーザーの未 commit の sketches の変更、e2e は narrow のみ）。次は F2 C（audio / events）。後回し: 何も選んでいないときの param の key を entity なしで打てるようにする（0032 の追記）。stage4 は push していない（origin より約 607 commit 先）。
3. A7（grade）が slice C の後、load average 6.5 でも単独で 3 回中 1 回落ちた。output の毎フレームの処理（iPhone の姿勢、MIDI の値の固定、警告）が増えた影響か、9e850e1 と今で数十回ずつ回して比べる（TS02 のタイミングの段と一緒に扱ってよい）。
4. F1 の試用（ユーザー）: デモ `sketches/scenes/f1-demo.scene.json`、Inspector の MIDI "Keyboard device"、Modules セクション。確かめてほしい決定: keyboard device は packaged でも使える（既定 off）、keymap は localStorage。その後 slice D（spawn）を決める。
5. 残り: T408（LiMixer とのルック比較、人間）、packaged の app で `rr-script:` の import（tech-debt 2026-12-08）、project.ts resolveOnce の同期 stat、プロジェクターでの配置の確認、Windows のメニューバーの目視。
6. 後で決める: 見た目の調整（Storybook は入れず、0017 の design reference page + `vj-tokens.css`）、拡張の付け外し（F5 と一緒に設計）。native wgpu は別セッションで扱う。

## 未確定事項（人間の判断待ち）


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
