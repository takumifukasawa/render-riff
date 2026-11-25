# handoff — 現在地

<!-- 最終更新は絶対日付で。session-handoff が更新し、session-catchup が最初に読む。 -->

最終更新: 2026-11-25

## いま何をしているか（1〜3 行）

段階1（GLSL ライブ編集と診断）が完了。ブランチ `stage1`（未 push、`main` へ未マージ）。最終レビューの指摘は F1〜F3 で修正済み。次は段階2（iPhone 側）の詰め直し。

## 状態

| 項目 | 状態 | 出典 |
|---|---|---|
| 段階1 | 検証済み（未 push） | `bash .harness/bin/harness check --full`（e2e・packaged smoke 含む）、[plans/completed/stage1-glsl-livecoding.md](plans/completed/stage1-glsl-livecoding.md) |
| 適用レイテンシ | 記録済み | [references/apply-latency.md](references/apply-latency.md) |
| 段階2・3 | 未着手（spec 草案） | docs/spec/lidar-livecoding.md, decisions/0004 |

## NEXT（依存順）

1. `stage1` を `main` へマージするか PR にするかを決める（人間）。
2. 段階2を grilling で詰め直す（段階2の前提は spec「段階2の前提（確定分）」と decisions/0004）。最初のマイルストーンは「共通フレーム形式で送る → Mac で録画 → ループ再生」。
3. 負債の返済候補: device lost からの復帰、compiler host の再起動導線、e2e 用の隔離 sketch dir（docs/tech-debt.md）。

## 未確定事項（人間の判断待ち）

- 同梱フォント（保留と決定済み。テーマ作成時に選ぶ）。
- Naga 改修を上流に送るか。CSS ライブ編集を入れるか。

## 運用メモ

- Electron は Claude Code から起動すると自動で裏で起動する（`CLAUDECODE`）。前面に出すなら `RENDER_RIFF_BACKGROUND=0`。
- clone 直後の手順はリポジトリ直下の README.md。
- `.claude/worktrees/` にマージ済みの作業用 worktree が残っている場合は手で消してよい（中身は stage1 に入っている）。
