# handoff — 現在地

<!-- 最終更新は絶対日付で。session-handoff が更新し、session-catchup が最初に読む。
     長期タスクの機械可読な進行状態は .harness/state/ に置き、ここには人間向けの要約だけ書く。 -->

最終更新: 2026-11-25

## いま何をしているか（1〜3 行）

段階1（GLSL ライブ編集と診断）を task-orchestrate で進行中。計画: [plans/active/stage1-glsl-livecoding.md](plans/active/stage1-glsl-livecoding.md)。

## 状態

| 項目 | 状態 | 出典 |
|---|---|---|
| agent-harness 導入（1.9.1） | 検証済み | `bash .harness/bin/harness doctor` |
| spec | 段階1 合意済 | docs/spec/lidar-livecoding.md（合意事項）, docs/decisions/0001-0004 |
| 段階1（GLSL ライブ編集・診断） | 進行中 | docs/plans/active/stage1-glsl-livecoding.md, .harness/state/ |

## NEXT（依存順。順序制約があれば明記）

1. 計画の T01 から順に実装役で進める（`bash .harness/bin/harness eta` で進捗）。
2. T02（Naga 対応表の spike）が不成立なら T03 に進まず decisions/0002 を見直す。

## 未確定事項（人間の判断待ち）

- 同梱フォント、Naga 改修の上流化、CSS ライブ編集（spec の未確定事項）。

## このセッションで触らなかったが確認したもの

- `harness doctor` の WARN 2 件（Codex hook 未信頼、source がローカルに無い）は環境依存で、Claude Code 利用には影響しない。
