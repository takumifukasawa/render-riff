# handoff — 現在地

<!-- 最終更新は絶対日付で。session-handoff が更新し、session-catchup が最初に読む。 -->

最終更新: 2026-12-07

## いま何をしているか（1〜3 行）

段階5 のロードマップ（[plans/active/stage5-roadmap.md](plans/active/stage5-roadmap.md)）。F7（AI から操作する外部 API + MCP ブリッジ、決定 0021）は完了・push 済み。2026-12-06 に F1 スクリプトを設計した（grilling round 1〜10、決定 [0022](decisions/0022-scripts-components-modules.md)、計画 [plans/active/f1-scripts.md](plans/active/f1-scripts.md)）。F1 の slice A（土台）は 2026-12-07 に完了（SA01〜SA08、追加の SA04b / SA05b / SA05c、最終レビュー修正 RV01 / RV02、決定 0022 / 0023）。次は slice B（ユーザーの script）。

## 状態

| 項目 | 状態 | 出典 |
|---|---|---|
| 段階1〜3 | 完了・push 済み（main） | plans/completed/ |
| 段階4 | 4a / 4b / 4c、試用後の作業、最終レビュー修正（RV / PF）、UI kit（0017、UI03-UI12）、応答性（RF01-RF04）、SV01 spike が `stage4` に merge 済み。残りは T408 と backlog（T419 / T420）。SV02 も完了 | 計画の Tasks 表と決定ログ、decisions/0011-0018 |
| F7 | 完了・試用済み・push 済み（2026-12-06） | plans/completed/f7-ai-control.md |
| F1 | slice A 完了（ecbb3de + docs 27860ca 以降）。scene v5、defineComponent / defineModule / registry、runner、override patch（transform / actor data / component props）、Play 中の script 駆動値は読み取り専用で ghost なし（0023）、access API（`ctx.getComponent` ほか）、component の Enabled トグル、Orbit / Follow を script 化、Keep after Stop、`scene.get {layer: 'live'}`。最終レビュー: `--full` 24/24（4a76789）、4 観点のレビュー → RV01 / RV02 で修正。push 前の `--full` は 23/24（vitest sketch-files の timeout、単独 3/3 通過、tech-debt 2026-12-07） | plans/active/f1-scripts.md |
| push | 44ffac4 まで push 済み。F1 slice A の commit（034cee1 以降）は未 push。push はユーザーの指示で。push の関門用に、push の直前に `--full` を通し直す | `git log --oneline origin/stage4..HEAD` |
| SV02 | SV02a-i・SV02f・最終レビュー修正（SV02R / SV02R2）まで merge 済み（42f173b）。エンジンが Scene view のパーツを描く形だけになった（フラグと 2D の描画は削除）。ユーザー目視済み | plans/completed/sv02-engine-drawn-gizmo.md |
| harness | 2.3.1。pre-commit の入口をコミット済み。実装後の検査は `harness check --since auto` | `bash .harness/bin/harness status` / `doctor` |
| プロジェクトのスキル | `worktree-task` / `dev-run`（`scripts/agent/`）。汎用版は agent-skills の PR #2（`parallel-worktree-task` / `skill-candidates-from-logs`、レビュー待ち） | `.agents/skills/`、docs/README.md |

## NEXT（依存順）

1. F1 slice A の push（ユーザーの指示待ち）。その前に `bash .harness/bin/harness check --full` を通す。
   - slice B の計画を f1-scripts.md の Tasks に起こす。最初のタスクに `self.state`（instance ごとの自由な状態、props は自分では読み取り専用のまま）を入れる案をユーザーに提示済み（返事待ち、2026-12-07）。slice B で埋めるもの: editor にプロジェクトの script type を登録（ユーザー script の props の Keep / Missing 表示）、script 例外の file / line、post の入れ子の値を script から書く（ユーザー合意 2026-12-07、F2 と一緒でも可）。
   - v5 の scene は古い版のアプリでは読めない（v4 以前は読み込み時に変換）。
2. 残り: T408（LiMixer とのルック比較、人間）、frame-debugger.spec の Q96 判定（相対ルール案）、project.ts resolveOnce の同期 stat、プロジェクターでの配置の確認、Windows のメニューバーの目視。
3. 後で決める: 見た目の調整（ユーザー 2026-12-05: 後でやる。Storybook は入れず、0017 の design reference page + `vj-tokens.css` で値を詰める）、拡張の付け外し（F5 と一緒に設計）。native wgpu は別セッションで扱う。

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
