# handoff — 現在地

<!-- 最終更新は絶対日付で。session-handoff が更新し、session-catchup が最初に読む。 -->

最終更新: 2026-11-29

## いま何をしているか（1〜3 行）

段階4 の 4a・4b（シーン編集・Scene view タブ・移動ギズモ・ライティング・影）・4c（SDF オブジェクト）と、4b/4c の最終レビューの修正（R411〜R415、F403）がすべて `stage4` に merge 済み（2026-11-29、`harness check --full` 18/18、e2e 143）。push はまだ（ユーザーの確認待ち）。次はユーザーの試用と質問への回答。計画: [plans/active/stage4-render-pipeline.md](plans/active/stage4-render-pipeline.md)。

## 状態

| 項目 | 状態 | 出典 |
|---|---|---|
| 段階1 | 検証済み（main、push 済み） | `bash .harness/bin/harness check --full`（e2e・packaged smoke 含む）、[plans/completed/stage1-glsl-livecoding.md](plans/completed/stage1-glsl-livecoding.md) |
| 適用レイテンシ | 記録済み | [references/apply-latency.md](references/apply-latency.md) |
| 段階2 | 検証済み（実機確認込み、main、push 済み） | [plans/completed/stage2-iphone-capture.md](plans/completed/stage2-iphone-capture.md)、docs/references/live-capture-s08.md、docs/references/device-check-stage2.md |
| 段階3 | 完了（`harness check --full` 18/18、e2e 31、leak-audit main..stage3 clean、実機で縦持ちでも横のまま確認、2026-11-27）。main、push 済み | [plans/completed/stage3-rcam-look.md](plans/completed/stage3-rcam-look.md)、decisions/0008・0009・0010、[references/stage3-budget.md](references/stage3-budget.md) |
| 段階4 | 4a + 4b（シーン編集・ライティング・影）+ 4c（SDF オブジェクト）すべて `stage4` に merge 済み、4b/4c 最終レビューの修正 R411-R415 も merge 済み（R414 docs は merge 待ち）。push はまだ（4a までは push 済み 2026-11-28、68f8dba）。残り: ユーザーの試用・未回答の質問（計画の決定ログ、0014 追記、耐久基準 PROPOSED）・`harness check --full`・push の確認。A6 は docs/references/stage4-budget.md。設計は decisions/0011・0012・0014 | 非公開ノート `~/Documents/developer/render-riff-notes/stage4-design-draft-v2.md`・`stage4-design-review.md`、[references/multiwindow-webgpu-spike.md](references/multiwindow-webgpu-spike.md)、[references/look-gap-limixer-rcam4.md](references/look-gap-limixer-rcam4.md)、[references/stage4-probes-s402.md](references/stage4-probes-s402.md)（試作コードはブランチ `takumifukasawa/s401-multiwindow`・`takumifukasawa/s402-probes` に残す） |

## NEXT（依存順）

1. ユーザーの試用: Add メニュー（キューブ・SDF・ライトなど）、選択、Scene view タブとギズモ、元に戻す、再起動、ライト・影・SDF・`surface()` / `map(p)` のライブ編集。
2. ユーザーへの質問（stage4-render-pipeline.md の決定ログ末尾）: 耐久基準 E1〜E6 の採否と 30 分の下限、stage-3 を自動で開かないこと、インスペクターの param 欄が undo の対象外なこと（0014）、SC04 のギズモの UX、ライトの約束（sRGB・ローカル -Z）、surface.user0..3。
3. push の確認（`push-gate.sh --stamp` → push。tip で `--full` 済みなら stamp だけ）。
4. 人の作業: T408（LiMixer とのルック比較）、プロジェクターでの配置の確認。
5. 後で決める: 拡張（プラグイン的な仕組み）とデッキのフェーダー、タイムラインの中身、ビヘイビアからの生成・破棄、打ち込み中のエラー表示、SDF の画面空間モード、Game view のプレビュー、複数選択、回転・拡大縮小のギズモ（段階5）。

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
