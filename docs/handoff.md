# handoff — 現在地

<!-- 最終更新は絶対日付で。session-handoff が更新し、session-catchup が最初に読む。 -->

最終更新: 2026-11-28

## いま何をしているか（1〜3 行）

段階4 の 4a は完了し、`stage4` を push 済み（2026-11-28。main へは未マージ）。最終レビューの修正 R401〜R404 も入っている。ユーザーが動きを見て、下の操作パネルが横 1 行に伸びて画面に収まらないと指摘した。応急処置で折り返すようにした。次は UI をデザインから考え直す段階（機能の棚卸し → デザイン案 → 実装）。計画: [plans/active/stage4-render-pipeline.md](plans/active/stage4-render-pipeline.md)。

## 状態

| 項目 | 状態 | 出典 |
|---|---|---|
| 段階1 | 検証済み（main、push 済み） | `bash .harness/bin/harness check --full`（e2e・packaged smoke 含む）、[plans/completed/stage1-glsl-livecoding.md](plans/completed/stage1-glsl-livecoding.md) |
| 適用レイテンシ | 記録済み | [references/apply-latency.md](references/apply-latency.md) |
| 段階2 | 検証済み（実機確認込み、main、push 済み） | [plans/completed/stage2-iphone-capture.md](plans/completed/stage2-iphone-capture.md)、docs/references/live-capture-s08.md、docs/references/device-check-stage2.md |
| 段階3 | 完了（`harness check --full` 18/18、e2e 31、leak-audit main..stage3 clean、実機で縦持ちでも横のまま確認、2026-11-27）。main、push 済み | [plans/completed/stage3-rcam-look.md](plans/completed/stage3-rcam-look.md)、decisions/0008・0009・0010、[references/stage3-budget.md](references/stage3-budget.md) |
| 段階4 | 4a 完了（`stage4`、push 済み 2026-11-28、`harness check --full` 18/18 at 68f8dba）。A6 は負荷ありの測定で満たす（docs/references/stage4-budget.md）。設計は decisions/0011・0012 | 非公開ノート `~/Documents/developer/render-riff-notes/stage4-design-draft-v2.md`・`stage4-design-review.md`、[references/multiwindow-webgpu-spike.md](references/multiwindow-webgpu-spike.md)、[references/look-gap-limixer-rcam4.md](references/look-gap-limixer-rcam4.md)、[references/stage4-probes-s402.md](references/stage4-probes-s402.md)（試作コードはブランチ `takumifukasawa/s401-multiwindow`・`takumifukasawa/s402-probes` に残す） |

## NEXT（依存順）

1. UI デザインの見直し（2026-11-28 ユーザーと合意）: 機能の棚卸し（今ある操作と 4b・4c で増える操作、本番中・準備・たまにの頻度）をユーザーと詰める → デザインのツールで 2〜3 案（小さい窓・プロジェクター接続時）、Fable でレビューしてから提示 → 決まった案を計画のタスクにして実装役へ。操作パネルが全部 1 行だったのは応急処置で折り返しにした（`layout/OperatorPanel.tsx`）。浮かぶ小窓（GPU timings など）が開いたままだとエディターに重なる。
2. 4b・4c に入る前に、1 の結果を計画に反映する。
3. 人の作業: T408（LiMixer とのルック比較。ユーザーが後でまとめて確認）、プロジェクターでの配置の確認（docs/references/output-placement-checklist.md、T423 の 17〜24 番を含む。titleBarStyle hidden の窓が macOS に押し込まれないか）。
4. その後 4b（T414 G-buffer + PaleGL のライティング、T415 shadow）→ 4c（T416 SDF）。

## 未確定事項（人間の判断待ち）

- Q34（2026-11-28 回答: 一旦 ok）: エディターと同じディスプレイでも手動の全画面を許す（戻すのは出力をクリックして Cmd+Shift+F）。decision 0011 #5 に記録。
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
