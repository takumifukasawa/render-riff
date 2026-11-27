# handoff — 現在地

<!-- 最終更新は絶対日付で。session-handoff が更新し、session-catchup が最初に読む。 -->

最終更新: 2026-11-27

## いま何をしているか（1〜3 行）

段階3 完了（main、push 済み）。段階4 は設計確定（decisions/0011・0012）、4a を実装中（ブランチ `stage4`、未 push）。計画: [plans/active/stage4-render-pipeline.md](plans/active/stage4-render-pipeline.md)。済み（stage4 に merge 済み）: T401〜T406、T418。実装済みで stage4 との衝突解消中（各実装役が自分の worktree で `git merge stage4`）: T421（scene view に VFX の draw も追加）、T407（bloom・tonemap・grade）。

## 状態

| 項目 | 状態 | 出典 |
|---|---|---|
| 段階1 | 検証済み（main、push 済み） | `bash .harness/bin/harness check --full`（e2e・packaged smoke 含む）、[plans/completed/stage1-glsl-livecoding.md](plans/completed/stage1-glsl-livecoding.md) |
| 適用レイテンシ | 記録済み | [references/apply-latency.md](references/apply-latency.md) |
| 段階2 | 検証済み（実機確認込み、main、push 済み） | [plans/completed/stage2-iphone-capture.md](plans/completed/stage2-iphone-capture.md)、docs/references/live-capture-s08.md、docs/references/device-check-stage2.md |
| 段階3 | 完了（`harness check --full` 18/18、e2e 31、leak-audit main..stage3 clean、実機で縦持ちでも横のまま確認、2026-11-27）。main、push 済み | [plans/completed/stage3-rcam-look.md](plans/completed/stage3-rcam-look.md)、decisions/0008・0009・0010、[references/stage3-budget.md](references/stage3-budget.md) |
| 段階4 | 設計前（下書き v2、Fable レビュー済み 31 件反映） | 非公開ノート `~/Documents/developer/render-riff-notes/stage4-design-draft-v2.md`・`stage4-design-review.md`、[references/multiwindow-webgpu-spike.md](references/multiwindow-webgpu-spike.md)、[references/look-gap-limixer-rcam4.md](references/look-gap-limixer-rcam4.md)、[references/stage4-probes-s402.md](references/stage4-probes-s402.md)（試作コードはブランチ `takumifukasawa/s401-multiwindow`・`takumifukasawa/s402-probes` に残す） |

## NEXT（依存順）

1. T421・T406・T407 の報告を受けて `stage4` に merge（worktree は Orca で削除）。T406 と T421 の後に、scene view に VFX / field の draw hook を登録する小タスク。
2. 次の並列: T409（`grade` スロット + 全体を書くモード、T401 の `fragmentGrade` / `fragmentFull`）、T410（故障モード）、T408（LiMixer とのルック比較、人）。その後 T411（窓の分割）→ T412・T413。backlog-4a: T419（自動解像度）、T420（FXAA）。
3. 小タスク: vitest の負荷時タイムアウト（tech-debt）。既存の class は、触るタスクで直し、残りは T411 の後に T422 で一括（ユーザーが統括に一任、2026-11-27）。
4. push の前に `harness check --full`（負荷が低いときに。vitest は負荷で時間切れになる）。

## 未確定事項（人間の判断待ち）

- 同梱フォント（保留と決定済み。テーマ作成時に選ぶ）。
- フォグ / FXAA の出所は確認済み（2026-11-27）: FXAA は catlikecoding の FXAA チュートリアルに沿った実装（コードは MIT-0、本文は CC BY-NC-SA 4.0）と Simon Rodriguez のブログ記事（ライセンスの記載なし）、NVIDIA の白書が出典。フォグは Kayac のブログ、hiryma/UnitySamples（MIT）、hikita12312 さんのはてなブログ（ユーザーのブログではない、ライセンスの記載なし）が出典。段階4 では、どちらもアルゴリズムから書き直す。
- Naga 改修を上流に送るか。CSS ライブ編集を入れるか。

## 運用メモ

- Electron は Claude Code から起動すると、LSUIElement の複製（`scripts/electron-bg.mjs`）で裏で起動する。前面に出すなら `RENDER_RIFF_BACKGROUND=0`。
- 裏起動（`npm run dev:bg`、e2e など）のウィンドウは画面外に置かれる（T318）。ユーザーに画面を見てもらうときだけ `RENDER_RIFF_BACKGROUND=0 npm run dev` で通常起動する（前面に出るので、頼まれたときだけ）。
- worktree の中で `git stash` を使わない（stash の一覧は共有。learnings 参照）。
- clone 直後の手順はリポジトリ直下の README.md。
- 並行作業の worktree は Orca CLI で作成・削除する（`orca worktree create/rm`）。
- 本体の作業ツリーで、ユーザーが Codex で作業していることがある。見覚えのない変更は退避する前に確認する。
