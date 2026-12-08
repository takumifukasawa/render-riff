# handoff — 現在地

<!-- 最終更新は絶対日付で。session-handoff が更新し、session-catchup が最初に読む。 -->

最終更新: 2026-12-08

## いま何をしているか（1〜3 行）

段階5 のロードマップ（[plans/active/stage5-roadmap.md](plans/active/stage5-roadmap.md)）。F7（AI から操作する外部 API + MCP ブリッジ、決定 0021）は完了・push 済み。2026-12-06 に F1 スクリプトを設計した（grilling round 1〜10、決定 [0022](decisions/0022-scripts-components-modules.md)、計画 [plans/active/f1-scripts.md](plans/active/f1-scripts.md)）。F1 の slice A（土台）は 2026-12-07 に完了・push 済み。slice B（ユーザーの script）は SB00〜SB06・SB03b・SB05b が完了、**SB07（入れ子の値を script から書く）は途中で一時停止中**（2026-12-08、ユーザーの移動のため）。

## 状態

| 項目 | 状態 | 出典 |
|---|---|---|
| 段階1〜3 | 完了・push 済み（main） | plans/completed/ |
| 段階4 | 4a / 4b / 4c、試用後の作業、最終レビュー修正（RV / PF）、UI kit（0017、UI03-UI12）、応答性（RF01-RF04）、SV01 spike が `stage4` に merge 済み。残りは T408 と backlog（T419 / T420）。SV02 も完了 | 計画の Tasks 表と決定ログ、decisions/0011-0018 |
| F7 | 完了・試用済み・push 済み（2026-12-06） | plans/completed/f7-ai-control.md |
| F1 | slice A 完了・push 済み（052040b）。slice B: SB00（自分の props を書ける + `self.state`、0022 C）、SB01（spike、go）、SB02（loader、`rr-script:`）、SB03 / SB03b（editor の project component、range の slider、合わない値は既定値へ）、SB04（`.render-riff/types/`）、SB05 / SB05b（trust prompt、watchdog、breaker、Panic Safe は project scripts だけ止める）、SB06（診断、`scripts.status`、Open in editor）が完了。SB07 は途中: commit b24edf5 / 36b2ac2 まで、書きかけの e2e は `git stash` の `SB07 WIP: e2e scripts.spec.ts` | plans/active/f1-scripts.md、`.harness/state/progress.json` |
| push | 052040b（slice A）まで push 済み。slice B の commit（3ccc6d5 以降）は未 push。slice B の最終レビューの後、`--full` を通してユーザーの指示で push | `git log --oneline origin/stage4..HEAD` |
| SV02 | SV02a-i・SV02f・最終レビュー修正（SV02R / SV02R2）まで merge 済み（42f173b）。エンジンが Scene view のパーツを描く形だけになった（フラグと 2D の描画は削除）。ユーザー目視済み | plans/completed/sv02-engine-drawn-gizmo.md |
| harness | 2.3.1。pre-commit の入口をコミット済み。実装後の検査は `harness check --since auto` | `bash .harness/bin/harness status` / `doctor` |
| プロジェクトのスキル | `worktree-task` / `dev-run`（`scripts/agent/`）。汎用版は agent-skills の PR #2（`parallel-worktree-task` / `skill-candidates-from-logs`、レビュー待ち） | `.agents/skills/`、docs/README.md |

## NEXT（依存順）

1. **SB07 の再開**（task-orchestrate、統括は実装しない）: `git stash list` の `SB07 WIP: e2e scripts.spec.ts` を見て、新しい実装役に「commit b24edf5 / 36b2ac2 の続き（PostProcessRows の driven 表示が途中、e2e は stash にある）」として渡す。`start_commit` は a317931。終わったら slice B の `--full` → 最終レビュー（4 観点）→ 修正 → push（ユーザーの指示で）。
   - 注意: 3e927eb（SB06 の commit）には統括の docs（SB05b の行、roadmap の VJ の案）が混ざっている（commit の競合）。push 前に直すかはユーザーと相談。
   - 実装役が動いている間は統括が commit しない（混ざる）。
2. slice B の後、slice C の前: **scene v6**（actor を component に統合、回転をファイルに度で保存。ユーザー合意 2026-12-08。decision を Fable のレビュー込みで起こす。stage5-roadmap.md の open questions）。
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
