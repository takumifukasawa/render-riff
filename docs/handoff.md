# handoff — 現在地

<!-- 最終更新は絶対日付で。session-handoff が更新し、session-catchup が最初に読む。 -->

最終更新: 2026-12-09

## いま何をしているか（1〜3 行）

段階5 のロードマップ（[plans/active/stage5-roadmap.md](plans/active/stage5-roadmap.md)）。F7（AI から操作する外部 API + MCP ブリッジ、決定 0021）は完了・push 済み。2026-12-06 に F1 スクリプトを設計した（grilling round 1〜10、決定 [0022](decisions/0022-scripts-components-modules.md)、計画 [plans/active/f1-scripts.md](plans/active/f1-scripts.md)）。F1 の slice A（土台）は 2026-12-07 に完了・push 済み。slice B（ユーザーの script）も 2026-12-08 に完了（SB00〜SB07、SB03b、SB05b、最終レビュー修正 RB01 / RB02）。scene v6 / v7（actor を primary component に統合、回転を YXZ の度で保存、決定 [0024](decisions/0024-scene-v6-entities-and-rotation.md)）も 2026-12-08 に完了（V601〜V606、最終レビュー修正 V6R01）。2026-12-09 に検査の高速化（check-speed: e2e のロック、`--since` の e2e 選択 0025、typecheck の related、不安定な e2e の調査、フレーム予算の判定 0026、Restart の GPU コピー）を完了。次は F1 slice C。

## 状態

| 項目 | 状態 | 出典 |
|---|---|---|
| 段階1〜3 | 完了・push 済み（main） | plans/completed/ |
| 段階4 | 4a / 4b / 4c、試用後の作業、最終レビュー修正（RV / PF）、UI kit（0017、UI03-UI12）、応答性（RF01-RF04）、SV01 spike が `stage4` に merge 済み。残りは T408 と backlog（T419 / T420）。SV02 も完了 | 計画の Tasks 表と決定ログ、decisions/0011-0018 |
| F7 | 完了・試用済み・push 済み（2026-12-06） | plans/completed/f7-ai-control.md |
| F1 | slice A 完了・push 済み（052040b）。slice B 完了（SB00〜SB07、SB03b、SB05b、RB01 / RB02）: 自分の props を書ける + `self.state`、`rr-script:` の loader、editor の project component（slider、合わない値は既定値へ）、`.render-riff/types/`、trust prompt / watchdog / breaker / Panic Safe は project scripts だけ、診断と `scripts.status`、入れ子の override。最終レビュー: `--full` 24/0（a9e7ae0）、4 観点 → RB01 / RB02。残る制限: packaged で output window からの `rr-script:` import は未検証（tech-debt 2026-12-08） | plans/active/f1-scripts.md |
| push | `stage4` は 9e850e1（scene v6 / v7、check-speed）まで push 済み（2026-12-09）。slice C の commit（SC01 / SC02 の merge 以降）は未 push。slice C の最終レビューの後、`--full` を通してユーザーの指示で push | `git log --oneline origin/stage4..HEAD` |
| SV02 | SV02a-i・SV02f・最終レビュー修正（SV02R / SV02R2）まで merge 済み（42f173b）。エンジンが Scene view のパーツを描く形だけになった（フラグと 2D の描画は削除）。ユーザー目視済み | plans/completed/sv02-engine-drawn-gizmo.md |
| 検査の高速化 | 完了（CS01〜CS06、CSR01、2026-12-09）。タスクの `--since` は関係する e2e だけ（areas.json + smoke 5 本、docs だけなら 30 s）、`--full` は全部。e2e は機械全体で 1 本ずつ（`scripts/e2e-lock.sh`）なので worktree を並べてよい。人の作業: 本番の機材で `IDLE_FRONT=1` の idle spike（tech-debt RF01 "CS06"） | plans/completed/check-speed.md、decisions/0025・0026 |
| harness | 2.5.1。実装後の検査は `harness check --since auto`（e2e は関係する spec だけ、決定 0025）。push の前に `--full` | `bash .harness/bin/harness status` / `doctor` |
| プロジェクトのスキル | `worktree-task` / `dev-run`（`scripts/agent/`）。汎用版は agent-skills の PR #2（`parallel-worktree-task` / `skill-candidates-from-logs`、レビュー待ち） | `.agents/skills/`、docs/README.md |

## NEXT（依存順）

1. slice B は push 済み（bc507d8、2026-12-08）。packaged の app で script を 1 つ手で読ませると、未検証の経路（tech-debt 2026-12-08）が埋まる（任意）。
   - 3e927eb（SB06 の commit）には統括の docs（SB05b の行、roadmap の VJ の案）が混ざっている。内容は正しい。
2. **F1 slice C**（plans/active/f1-scripts.md、state は `.harness/state/progress.json`）。SC01（iPhone module）・SC02（MIDI module）は完了・`stage4` に merge 済み・未 push。次は SC04b（VFX API）と SC03（MIDI debug keymap）を Orca worktree で並べる（`scripts/agent/wt-new.sh`、指示は worktree-task の prompt-template + `.harness/state/instructions/slice-c-common.txt`）。その後 SC04（受け入れ条件に SC01 の残り 4 件を追加済み）、SC05。トークン節約の運用は prompt-template の Notes と memory。
3. 残り: T408（LiMixer とのルック比較、人間）、frame-debugger.spec の Q96 判定（相対ルール案）、project.ts resolveOnce の同期 stat、プロジェクターでの配置の確認、Windows のメニューバーの目視。
4. 後で決める: 見た目の調整（ユーザー 2026-12-05: 後でやる。Storybook は入れず、0017 の design reference page + `vj-tokens.css` で値を詰める）、拡張の付け外し（F5 と一緒に設計）。native wgpu は別セッションで扱う。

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
