# handoff — 現在地

<!-- 最終更新は絶対日付で。session-handoff が更新し、session-catchup が最初に読む。 -->

最終更新: 2026-11-26

## いま何をしているか（1〜3 行）

段階1 完了（main）。段階2（iPhone の撮影・送信）は `stage2` ブランチで全タスク実装済み、最終レビューの修正 G1〜G4 を並行実行中。残りは iPhone 実機での確認（S11 プレビュー、S12 USB 既定、Bonjour 再探索、G3）。計画: [plans/active/stage2-iphone-capture.md](plans/active/stage2-iphone-capture.md)。

## 状態

| 項目 | 状態 | 出典 |
|---|---|---|
| 段階1 | 検証済み（未 push） | `bash .harness/bin/harness check --full`（e2e・packaged smoke 含む）、[plans/completed/stage1-glsl-livecoding.md](plans/completed/stage1-glsl-livecoding.md) |
| 適用レイテンシ | 記録済み | [references/apply-latency.md](references/apply-latency.md) |
| 段階2 | 実装済み・最終レビュー修正中・実機確認待ち | [段階2計画](plans/active/stage2-iphone-capture.md)、`.harness/state/`、docs/references/live-capture-s08.md |
| 段階3 | 未着手（spec 草案） | docs/spec/lidar-livecoding.md |

## NEXT（依存順）

1. G1〜G4（最終レビュー修正）をマージし `harness check --full`。
2. iPhone を USB でつなぎ実機確認（約 15 分）: usbmux がループバック限定の待ち受けに届くか（S12）、プレビュー（S11）、Wi-Fi スイッチ ON での Bonjour 再探索（S08）、G3 のライフサイクル修正。
3. 段階2 を完了にして main へマージ、段階3 を grilling。
4. Wi-Fi を本番で使うなら decisions/0006 の手順（ペアリング＋暗号化、データ軽量化）を先に。

## 未確定事項（人間の判断待ち）

- 同梱フォント（保留と決定済み。テーマ作成時に選ぶ）。
- Naga 改修を上流に送るか。CSS ライブ編集を入れるか。

## 運用メモ

- Electron は Claude Code から起動すると自動で裏で起動する（`CLAUDECODE`）。前面に出すなら `RENDER_RIFF_BACKGROUND=0`。
- clone 直後の手順はリポジトリ直下の README.md。
- `.claude/worktrees/` にマージ済みの作業用 worktree が残っている場合は手で消してよい（中身は stage1 に入っている）。
