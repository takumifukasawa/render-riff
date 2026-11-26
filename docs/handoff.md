# handoff — 現在地

<!-- 最終更新は絶対日付で。session-handoff が更新し、session-catchup が最初に読む。 -->

最終更新: 2026-11-26

## いま何をしているか（1〜3 行）

段階1・2 完了（main、push 済み）。段階3（Rcam4 風の表示と実写合成）を `stage3` ブランチで task-orchestrate 進行中。計画: [plans/active/stage3-rcam-look.md](plans/active/stage3-rcam-look.md)。

## 状態

| 項目 | 状態 | 出典 |
|---|---|---|
| 段階1 | 検証済み（未 push） | `bash .harness/bin/harness check --full`（e2e・packaged smoke 含む）、[plans/completed/stage1-glsl-livecoding.md](plans/completed/stage1-glsl-livecoding.md) |
| 適用レイテンシ | 記録済み | [references/apply-latency.md](references/apply-latency.md) |
| 段階2 | 検証済み（実機確認込み、未 push） | [plans/completed/stage2-iphone-capture.md](plans/completed/stage2-iphone-capture.md)、docs/references/live-capture-s08.md、docs/references/device-check-stage2.md |
| 段階3 | 進行中 | [plans/active/stage3-rcam-look.md](plans/active/stage3-rcam-look.md)、decisions/0008・0009 |

## NEXT（依存順）

1. 段階3 の計画を T301〜T303 から並行で進める。T310（デモ録画）は iPhone が使えるときに。
2. 未確認: Siri 等の中断からの復帰、実 Wi-Fi LAN（S12 以降）。Wi-Fi を本番で使うなら decisions/0006 を先に。

## 未確定事項（人間の判断待ち）

- 同梱フォント（保留と決定済み。テーマ作成時に選ぶ）。
- Naga 改修を上流に送るか。CSS ライブ編集を入れるか。

## 運用メモ

- Electron は Claude Code から起動すると自動で裏で起動する（`CLAUDECODE`）。前面に出すなら `RENDER_RIFF_BACKGROUND=0`。
- clone 直後の手順はリポジトリ直下の README.md。
- 並行作業の worktree は Orca CLI で作成・削除する（`orca worktree create/rm`）。
- 本体の作業ツリーで、ユーザーが Codex で作業していることがある。見覚えのない変更は退避する前に確認する。
