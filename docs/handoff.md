# handoff — 現在地

<!-- 最終更新は絶対日付で。session-handoff が更新し、session-catchup が最初に読む。 -->

最終更新: 2026-12-04

## いま何をしているか（1〜3 行）

段階4 の試用後の作業（UI 再設計 UI03-UI12、エディターの応答性 RF01-RF04、1 エンジン複数ビューの spike SV01）まで `stage4` に merge 済み（2026-12-01）。decision 0018 は Q156 の回答（2026-12-04「ok」）で **K に確定**（今の別プロセス出力を残し、SV02 のエンジンが描くギズモだけ。SV03-SV07 は取りやめ）。SV02 を 2026-12-04 に着手（見た目は Unity / UE 寄り、0018 追補）。2026-12-04 に harness を 2.3.1 に更新（0d4796e）。2026-12-04 に daed55d まで push 済み。SV02a まで取り込み済み（未 push）。不要な worktree（`webgpu-webgl2`、`agent-a798…`）は片付けた。計画: [plans/active/sv02-engine-drawn-gizmo.md](plans/active/sv02-engine-drawn-gizmo.md)、[plans/active/stage4-render-pipeline.md](plans/active/stage4-render-pipeline.md)、[plans/active/ui-redesign.md](plans/active/ui-redesign.md)。

## 状態

| 項目 | 状態 | 出典 |
|---|---|---|
| 段階1〜3 | 完了・push 済み（main） | plans/completed/ |
| 段階4 | 4a / 4b / 4c、試用後の作業、最終レビュー修正（RV / PF）、UI kit（0017、UI03-UI12）、応答性（RF01-RF04）、SV01 spike が `stage4` に merge 済み。残りは T408 と backlog（T419 / T420）、SV02（進行中） | 計画の Tasks 表と決定ログ、decisions/0011-0018 |
| push | daed55d まで push 済み。その後の SV02 計画・SV02a・docs は未 push | `git log --oneline origin/stage4..HEAD` |
| SV02 | SV02a 済み（587f7fa、フラグ `RENDER_RIFF_ENGINE_GIZMOS=1`、まだ何も描かない）。次は SV02b（ユーザーの合図待ち） | plans/active/sv02-engine-drawn-gizmo.md、`bash .harness/bin/harness eta`、`.harness/state/progress.json` |
| harness | 2.3.1。pre-commit の入口をコミット済み。実装後の検査は `harness check --since auto` | `bash .harness/bin/harness status` / `doctor` |
| プロジェクトのスキル | `worktree-task` / `dev-run`（`scripts/agent/`）。汎用版は agent-skills の PR #2（`parallel-worktree-task` / `skill-candidates-from-logs`、レビュー待ち） | `.agents/skills/`、docs/README.md |

## NEXT（依存順）

1. **SV02**（0018 K、2026-12-04 着手）: エンジンがギズモ・グリッド・選択の輪郭・ヘルパー・アイコンを今の配置のまま Scene view の絵に描く。計画 [plans/active/sv02-engine-drawn-gizmo.md](plans/active/sv02-engine-drawn-gizmo.md)（SV02a-f、task-orchestrate、`.harness/state/`）。SV02a-d 済み・目視済み（2026-12-05）。順番は SV02h（視錐台）→ SV02g（Scale）→ SV02i（自由回転、着手前に確認）→ SV02e → SV02f。WS01（ヘッダーのレイアウトのタブ + Scene view が隠れたあと戻らない不具合の修正）と PNL01 は取り込み済み。header.spec の失敗（tech-debt 2026-12-05）は HDR01 で直す。ユーザーの「続けて」で起こす。SV02b / d / e の後にユーザーの目視。指示の共通部分は `.harness/state/instructions/sv02-common.txt`。
2. push: SV02 の区切り（または頼まれたとき）に `harness check --full` → ユーザーが `push-gate.sh --stamp` → `! git push`。
3. 残り: T408（LiMixer とのルック比較、人間）、frame-debugger.spec の Q96 判定（相対ルール案）、project.ts resolveOnce の同期 stat、プロジェクターでの配置の確認、Windows のメニューバーの目視。
4. 後で決める: HTML デモ / Web Player（0015 Open、Q72-Q75）、スクリプト（Q55）、拡張の付け外し、タイムライン、Niagara 風 / マテリアルのノードグラフ。native wgpu は別セッションで扱う。

## 未確定事項（人間の判断待ち）

- native wgpu（Q155 / Q157）は別セッションで扱うので、このリポジトリの handoff では追わない（2026-12-04 ユーザー）。

- Q34（2026-11-28 回答: 一旦 ok）: エディターと同じディスプレイでも手動の全画面を許す（戻すのは出力をクリックして Cmd+Shift+F）。decision 0011 #5 に記録。
- 同梱フォント（保留と決定済み。テーマ作成時に選ぶ）。
- フォグ / FXAA の出所は確認済み（2026-11-27）: FXAA は catlikecoding の FXAA チュートリアルに沿った実装（コードは MIT-0、本文は CC BY-NC-SA 4.0）と Simon Rodriguez のブログ記事（ライセンスの記載なし）、NVIDIA の白書が出典。フォグは Kayac のブログ、hiryma/UnitySamples（MIT）、hikita12312 さんのはてなブログ（ユーザーのブログではない、ライセンスの記載なし）が出典。段階4 では、どちらもアルゴリズムから書き直す。
- Naga 改修を上流に送るか。CSS ライブ編集を入れるか。

## 運用メモ

- Electron は Claude Code から起動すると、LSUIElement の複製（`scripts/electron-bg.mjs`）で裏で起動する。前面に出すなら `RENDER_RIFF_BACKGROUND=0`。
- 裏起動（`npm run dev:bg`、e2e など）のウィンドウは画面外に置かれる（T318）。ユーザーに画面を見てもらうときだけ `RENDER_RIFF_BACKGROUND=0 npm run dev` で通常起動する（前面に出るので、頼まれたときだけ）。
- `.harness/state/` は SV02 用に作り直した（2026-12-04）。stage4 の古い progress / stages は `.harness/state/archive-stage4/`（timings は引き継いだので `harness eta` の「経過」は古い記録を含む）。
- worktree の中で `git stash` を使わない（stash の一覧は共有。learnings 参照）。
- clone 直後の手順はリポジトリ直下の README.md。
- 並行作業の worktree は `worktree-task` スキル（`scripts/agent/wt-new.sh` / `wt-setup.sh` / `wt-merge.sh`）で作成・取り込み・削除する。アプリを起動して確かめるのは `dev-run` スキル（`scripts/agent/dev-run.sh`）。
- コミットのたびに速い検査が約 1 分かかる（typecheck が最長）。遅すぎるなら checks.sh で fast から外すか相談する（未決）。
- 本体の作業ツリーで、ユーザーが Codex で作業していることがある。見覚えのない変更は退避する前に確認する。
