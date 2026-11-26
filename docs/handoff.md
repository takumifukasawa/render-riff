# handoff — 現在地

<!-- 最終更新は絶対日付で。session-handoff が更新し、session-catchup が最初に読む。 -->

最終更新: 2026-11-26

## いま何をしているか（1〜3 行）

段階1・2 完了（main、push 済み）。段階3（Rcam4 風の表示と実写合成）を `stage3` ブランチで task-orchestrate 進行中。計画: [plans/active/stage3-rcam-look.md](plans/active/stage3-rcam-look.md)。

## 状態

| 項目 | 状態 | 出典 |
|---|---|---|
| 段階1 | 検証済み（main、push 済み） | `bash .harness/bin/harness check --full`（e2e・packaged smoke 含む）、[plans/completed/stage1-glsl-livecoding.md](plans/completed/stage1-glsl-livecoding.md) |
| 適用レイテンシ | 記録済み | [references/apply-latency.md](references/apply-latency.md) |
| 段階2 | 検証済み（実機確認込み、main、push 済み） | [plans/completed/stage2-iphone-capture.md](plans/completed/stage2-iphone-capture.md)、docs/references/live-capture-s08.md、docs/references/device-check-stage2.md |
| 段階3 | 実装とレビュー修正がほぼ完了（F301 の統合待ち、T310 実機録画待ち）、`stage3` 未 push | [plans/active/stage3-rcam-look.md](plans/active/stage3-rcam-look.md)、decisions/0008・0009・0010、[references/stage3-budget.md](references/stage3-budget.md) |

## NEXT（依存順）

1. （済）F301 統合、E2E 24 件を単独で 2 回通過（2026-11-26）。
2. iPhone が使えるとき T310（デモ録画 2〜3 本）→ `RENDER_RIFF_DEMO_CLIP=<録画>` で e2e、`npm run measure:budget -- --clip <録画>` で予算を取り直す。
3. `harness check --full` → push の関門 → `stage3` を main へ。
4. その後: 段階4（自前パイプライン、レイマーチ込み）の設計を grilling から。PaleGL の移植資料は scratchpad にあり、置き場は未決。
2. 未確認: Siri 等の中断からの復帰、実 Wi-Fi LAN（S12 以降）。Wi-Fi を本番で使うなら decisions/0006 を先に。

## 未確定事項（人間の判断待ち）

- 同梱フォント（保留と決定済み。テーマ作成時に選ぶ）。
- Naga 改修を上流に送るか。CSS ライブ編集を入れるか。

## 運用メモ

- Electron は Claude Code から起動すると、LSUIElement の複製（`scripts/electron-bg.mjs`）で裏で起動する。前面に出すなら `RENDER_RIFF_BACKGROUND=0`。
- 裏起動（`npm run dev:bg`、e2e など）のウィンドウは画面外に置かれる（T318）。ユーザーに画面を見てもらうときだけ `RENDER_RIFF_BACKGROUND=0 npm run dev` で通常起動する（前面に出るので、頼まれたときだけ）。
- worktree の中で `git stash` を使わない（stash の一覧は共有。learnings 参照）。
- clone 直後の手順はリポジトリ直下の README.md。
- 並行作業の worktree は Orca CLI で作成・削除する（`orca worktree create/rm`）。
- 本体の作業ツリーで、ユーザーが Codex で作業していることがある。見覚えのない変更は退避する前に確認する。
