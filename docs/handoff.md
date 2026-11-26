# handoff — 現在地

<!-- 最終更新は絶対日付で。session-handoff が更新し、session-catchup が最初に読む。 -->

最終更新: 2026-11-26

## いま何をしているか（1〜3 行）

段階1 完了（main にマージ済み、未 push）。段階2（iPhone の撮影・送信）を `stage2` ブランチで task-orchestrate 進行中。計画: [plans/active/stage2-iphone-capture.md](plans/active/stage2-iphone-capture.md)。

## 状態

| 項目 | 状態 | 出典 |
|---|---|---|
| 段階1 | 検証済み（未 push） | `bash .harness/bin/harness check --full`（e2e・packaged smoke 含む）、[plans/completed/stage1-glsl-livecoding.md](plans/completed/stage1-glsl-livecoding.md) |
| 適用レイテンシ | 記録済み | [references/apply-latency.md](references/apply-latency.md) |
| 段階2 | S01〜S04・S06・S07・S09 は `stage2` にマージ済み。S05 は実機送信の確認待ち | [段階2計画](plans/active/stage2-iphone-capture.md)、`.harness/state/` |
| 段階3 | 未着手（spec 草案） | docs/spec/lidar-livecoding.md |

## NEXT（依存順）

1. `<orca-worktree-branch>`（`d76bf82`）の送信アプリはシミュレーターと実機用のビルド、および実機へのインストールまで確認済み。iPhone 16 Pro のロックを解除して起動し、Wi-Fi 送信を `apps/ios/tools/stream-check.ts` で確認してから統合する。
2. S08 で iPhone 16 Pro を USB-C で Mac につなぎ、必要に応じて iPhone でコンピュータへの信頼を許可する。実機で USB と Wi-Fi の配信・再接続を計測する。

## 未確定事項（人間の判断待ち）

- 同梱フォント（保留と決定済み。テーマ作成時に選ぶ）。
- Naga 改修を上流に送るか。CSS ライブ編集を入れるか。

## 運用メモ

- Electron は Claude Code から起動すると自動で裏で起動する（`CLAUDECODE`）。前面に出すなら `RENDER_RIFF_BACKGROUND=0`。
- clone 直後の手順はリポジトリ直下の README.md。
- `.claude/worktrees/` にマージ済みの作業用 worktree が残っている場合は手で消してよい（中身は stage1 に入っている）。
