# 残りの予定を順に進める（2026-12-21〜）

ユーザー 2026-12-21:「5 まで、計画を立てながらまとめて進める」。対象は 2026-12-21 に挙げた一覧の 1〜5（F2 の残り、F1 slice D、段階 5 の F3 / F5 / F4 / F6、UI の残り、段階 4 の backlog）。6（人の作業）と 7（判断待ち）は対象外。

## 進め方

- 設計が要るものは、下書き → Fable のレビュー → ユーザーへの質問 → 計画の確定、の順にする（メモリ: design review by Fable）。ユーザーの回答なしに実装へ進めない。
- 設計の要らない小さなもの（段階 4 の backlog、UI の窮屈な所）は、計画の行を書いてすぐ実装役に渡す。
- 実装役は同時に 2 体まで（2026-12-21 の load average が論理 12 コアに対して 13〜16 のため。worktree-task §1）。同じファイルを触るタスクは並べない。
- 各 slice の計画は元の計画ファイル（F2 は f2-timeline.md、F1 は f1-scripts.md、F3〜F6 は新しい計画ファイル）に書き、この表には状態と参照だけを書く。

## 波

| 波 | 内容 | 計画 | 状態 |
|---|---|---|---|
| W1 | F2 slice KC（key のコピー / 貼り付け / Duplicate） | f2-timeline.md「Slice KC」 | 済み（KC1 dd1f738c、KC2 a04fd01c、最終レビュー → KCR 5e0f9523）。アプリでの試用はまだ |
| W1 | 段階 4 backlog T419（動的解像度）・T420（FXAA の param） | stage4-render-pipeline.md | T420 済み（bf921894、FXAA は encode と同じパス）。T419 は T419a / b / c に分割（Game view と出力ウィンドウだけ、ユーザー 2026-12-21）。済み: T419a〜c、最終レビュー、T419R / T419R2。Scene view の GPU 時間は後回し（tech-debt） |
| W1 | UI: 18 px で窮屈な所（ヘッダーのタブ名の切れ、Inspector の行間、dock タブ 26 px / ヘッダー 40 px） | dg6-vernia-kit.md の後回し | 済み（UD1、2026-12-25。ヘッダー 32 px と `Sample / main`、Inspector の行間 2 px、dock タブ 22 px。決定 0013 の同日の追記）。前面のウィンドウでの macOS のボタンの位置は目視待ち |
| W2 | F2: 独自 easing の編集（EE） | f2-w2-draft.md（r2、回答済み） | 済み: EE1〜EE4、最終レビュー、EER（b0c1fe8b） |
| W2 | F2: clip のループ / 速度（LS） | f2-w2-draft.md（r2、回答済み） | 済み: LS1〜LS3、最終レビュー、LSR（274177a7） |
| W2 | UI: vernia-ui の Tooltip / Popover / Select / Menu への置き換え | それらの部品の公開待ち（2026-12-23 に公開された 0.4.0 は NumberField の `track` / `scale: 'log'` / `defaultValue` だけで、この部品は入っていない。0.4.0 への更新は済み） | 未確認 |
| W3 | F1 slice D（spawn / destroy / prefab） | f1-scripts.md | F1 の試用後にやるか決める（ユーザー） |
| W3 | F3 Render graph view | f3-render-graph-view.md（r2、回答済み） | 済み: F3-1〜F3-7、最終レビュー、F3R、UIF1（ボードの #8 / #9）。compute の計測コストの再計測は tech-debt |
| W3 | F5 iPhone からの操作（拡張の付け外しと一緒に設計） | f5-iphone-control.md | 2026-12-22: F5-1〜F5-9a、最終レビューの修正 F5-R1 済み。残り: F5-0 / F5-9b（実機、ユーザー） |
| W4 | F4 Node graph（VFX / マテリアル / ポストの挿入点） | f4-node-graph.md（0043）、completed/g3-vfx-stack-ui.md | 2026-12-22: VFX slice（G0〜G3、G3-8）と最終レビューの修正 G-R1 / G-R2 済み。2026-12-24: マテリアル（M1a〜M2e、f4-materials.md）とポストパス（G5、post-passes.md）も最終レビューの修正まで済み、試用待ち |
| W4 | VFX の式を広げる（`Value`、式からの `local.*`、値の表） | vfx-expressions.md（0043「Expressions and values」） | 2026-12-24: VX1a〜c / VX3a / VX3b と最終レビューの修正が済み、試用待ち |
| W5 | F6 Export（X1 の A4 / A5 を含む） | completed/f6-export.md（0044） | 2026-12-22 完了（F6-0〜F6-14、F6-R1 / F6-R2） |
| 保留 | F2 の「D (later)」の残り（重み付き tangent、blending、Normalize ほか） | f2-timeline.md | 必要になったら |

## 決定ログ

- 2026-12-21: MIDI パネルは `PANEL_MODULES`（`apps/desktop/src/shared/panels.ts:63`）に既に入っていたので、一覧から外した。

## 進捗

- 2026-12-21: 計画を作成。KC1 を worktree `kc1` で開始（start 5071d5c）。
- 2026-12-21: KC1・T420 を取り込み。W2 の下書き r2 に回答（EE1 popover、EE3 置き換えて削除、LS3 v1 は断る、LS7 中身を保って長さを変える）。
- 2026-12-21: KC2・KCR・EE1・LS1・T419a を取り込み。vernia-ui 0.3.6（Switch）に上げ、design-ref の基準画像 3 枚を作り直した。LS2a・T419b を開始。
- 2026-12-21: W2 の EE と LS を完了（最終レビューと修正 EER / LSR まで）。T419（動的解像度、Game view と出力ウィンドウのみ）も T419a〜c、レビュー、T419R / T419R2 まで完了。Scene view の GPU 時間を数える件はユーザーの判断で後回し（tech-debt）。残る W2 は vernia-ui 0.4.0 の部品（公開待ち）。
