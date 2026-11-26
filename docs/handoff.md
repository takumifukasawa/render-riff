# handoff — 現在地

<!-- 最終更新は絶対日付で。session-handoff が更新し、session-catchup が最初に読む。 -->

最終更新: 2026-11-26

## いま何をしているか（1〜3 行）

段階1・段階2 とも完了。段階2 は `stage2` ブランチ（main へ未マージ、未 push）。次は段階3（Rcam4 風の表示と実写合成）を grilling で詰める。

## 状態

| 項目 | 状態 | 出典 |
|---|---|---|
| 段階1 | 検証済み（未 push） | `bash .harness/bin/harness check --full`（e2e・packaged smoke 含む）、[plans/completed/stage1-glsl-livecoding.md](plans/completed/stage1-glsl-livecoding.md) |
| 適用レイテンシ | 記録済み | [references/apply-latency.md](references/apply-latency.md) |
| 段階2 | 検証済み（実機確認込み、未 push） | [plans/completed/stage2-iphone-capture.md](plans/completed/stage2-iphone-capture.md)、docs/references/live-capture-s08.md、docs/references/device-check-stage2.md |
| 段階3 | 未着手（spec 草案） | docs/spec/lidar-livecoding.md |

## NEXT（依存順）

1. `stage2` を main へマージするか決める（人間）。
2. 段階3 を grilling で詰め直す。申し送り: RGB はカメラ本来の横向きで届く（表示時に向き補正）、深度は Float32 256x192、骨格などの追加機能は decisions/0007 草案（段階3 の後、LiMixer を参考に）。
3. 未確認: Siri 等の中断からの復帰、実 Wi-Fi LAN での経路（S12 以降）。Wi-Fi を本番で使うなら decisions/0006 の手順を先に。

## 未確定事項（人間の判断待ち）

- 同梱フォント（保留と決定済み。テーマ作成時に選ぶ）。
- Naga 改修を上流に送るか。CSS ライブ編集を入れるか。

## 運用メモ

- Electron は Claude Code から起動すると自動で裏で起動する（`CLAUDECODE`）。前面に出すなら `RENDER_RIFF_BACKGROUND=0`。
- clone 直後の手順はリポジトリ直下の README.md。
- 並行作業の worktree は Orca CLI で作成・削除する（`orca worktree create/rm`）。
- 本体の作業ツリーで、ユーザーが Codex で作業していることがある。見覚えのない変更は退避する前に確認する。
