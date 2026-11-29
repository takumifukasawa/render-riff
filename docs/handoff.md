# handoff — 現在地

<!-- 最終更新は絶対日付で。session-handoff が更新し、session-catchup が最初に読む。 -->

最終更新: 2026-11-30

## いま何をしているか（1〜3 行）

4b / 4c のあとのユーザー試用 2 回で出た作業（decision 0015 Q40-Q119、0016 プロジェクトフォルダ）と、その最終レビュー（4 観点、high 1 / medium 8）の修正 RV01-RV04 まで `stage4` に merge 済み（2026-11-30）。push は 9b4f64b まで済み、それ以降は未 push（ユーザーの確認待ち。手元にユーザーの未コミット変更があり、push の関門の記録が残らない）。計画: [plans/active/stage4-render-pipeline.md](plans/active/stage4-render-pipeline.md)。

## 状態

| 項目 | 状態 | 出典 |
|---|---|---|
| 段階1〜3 | 完了・push 済み（main） | plans/completed/ |
| 段階4 | 4a / 4b / 4c + 試用後の作業（アクター型、カメラ、Play / Stop と PIE / Standalone、Restart、Frame Debugger、コマンドパレット、表示モード、Post Process Volume、スポット、ギズモ（回転・Pilot・UE5 配色）、タイトルバー、プロジェクトフォルダ（New / Open / Recent、Project パネル、取り込み）、粒子の再シード）と最終レビュー修正がすべて `stage4` に merge 済み。予算は RV03 で再計測し全行 PASS（docs/references/stage4-budget.md） | decisions/0011・0012・0014・0015・0016、計画の決定ログ |

## NEXT（依存順）

1. ユーザーの確認: Q118（Play 中に出力だけ再読込 = 直前の値で続ける）、Q119（エディター再読込で Play に再接続、Game view は前に出さない）。PJ02 の質問（最初の画面のスキップ → RV01 で「プロジェクトなしで続ける」を追加済み、project.sample を残すか）。
2. ユーザーの目視: U11 のタイトルバー（信号機の位置、ダブルクリック）、Windows でメニューバーが隠れていないか。新しいシーンの最初の絵（Orbit の位置）。
3. ユーザーの未コミット変更（AGENTS.md、.harness/checks.sh、docs/README.md、docs/learnings.md、scripts/agent/、.agents/、.claude/skills/）のコミット。その後、保留中の learnings 追記（統括の scratchpad の pending-learnings.md と f410-learnings.diff）を足す。
4. `harness check --full` → `push-gate.sh --stamp` → push（ユーザーの確認後）。
5. 残り: frame-debugger.spec の Q96 判定（相対ルール案）、project.ts resolveOnce の同期 stat、T408（LiMixer とのルック比較）、プロジェクターでの配置の確認。
6. 後で決める: HTML デモ / Web Player（0015 Open、Q72-Q75）、スクリプト（Q55）、拡張の付け外し、タイムライン、Niagara 風 / マテリアルのノードグラフ（要検討）。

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
