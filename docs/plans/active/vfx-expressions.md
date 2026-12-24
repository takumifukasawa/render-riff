# VFX の式を広げる（local の参照、公開 param、値の表、共通関数）

状態: 設計確定（2026-12-23、下書き → Fable のレビュー → ユーザーの回答）。VX1a〜VX1c、VX3a、VX3b と最終レビューの修正（VXR）は済み、ユーザーの試用待ち（2026-12-24）。関連: 決定 [0043](../../decisions/0043-f4-effect-stacks.md) #3 / #4 / #5 / #11、[f4-node-graph.md](f4-node-graph.md) の G2b と G6。

## 目的

スタックのまま、VFX Graph でノードをつないで行う計算を書けるようにする。ノードのキャンバス（G6）が要るかは、これを試した後に決める。

ユーザー 2026-12-23: 式から `local.*` を読めるようにするのは必要。式の中に MIDI などで動かす値を混ぜたい。途中の値を見る手段と、Niagara / VFX Graph / Houdini との比較も要る。

## 今のコード（2026-12-23 に確認）

- 式（`{expr}`）は 1 行の custom module として compile され、`xp_<module>_<param>(&pt, &ctx)` として引数に置かれる（`packages/vfx/src/param-expr.ts:163` `exprModuleSource`、`codegen.ts:151` `paramArg`）。対象は initialize / update の float / int の param だけ。
- 式が読めるのは `particle.*`、`time`、`deltaTime`。`local.*` は読めない。custom module は引数で `local.*` を読み書きできる（`codegen.ts` `callCustom`）。
- `local.*` を書く組み込み module は `PositionFromDepth` だけ（`blocks.ts:196`）。update には無い。
- `local.*` は 1 つのカーネルの中だけで有効。initialize と update の間は `particle.user`（vec4 が 1 つ）で渡す。
- 値の変更に compile は要らない。param は uniform の `Lane.vp`（64 slot、`schema.ts:67`）から読む。式にした param は slot を持ったまま live param から外れる（`lane-params.ts` の `laneParamSchema`）。
- 式の compile は、スタックの検証（`resolveLocals`）より前に、custom module と独立に行う（`custom-module.ts` `loadCustomModules`）。式の時点では local の型が分からない。
- 粒子の読み出しは検証用の `sampleParticlesLaneGpu`（`gpu/lane-gpu.ts:1262`）だけで、毎回プール全体（1 粒子 80 B）と alive list をコピーする（1M 粒子で約 84 MB）。
- slot の使用数: freeParticles 36（うち host が書く param 26）、voxels 33、trails 27、pointcloudAvoid 21、pointcloud 14。上限は 64（レビューで数えた値）。
- スタックの画面に module の id を変える操作は無い（`vfx-stack/model.ts` の `StackOps`）。

## 他のツールとの比較

公式ドキュメントで調べた（2026-12-23、UE5 / VFX Graph 17.6 / Houdini 22.0）。† は公式に記述が見つからず、非公式の解説・フォーラム・公開ソースの読解によるもの。各ツールの実機では確かめていない。

| | Niagara | VFX Graph | Houdini | render-riff（今） |
|---|---|---|---|---|
| 全体の形 | スタック | 縦の Context / Block + 横の Operator | ノードのネットワーク | スタック |
| 細かい計算 | Dynamic Input（入れ子可）、式、Custom HLSL | Operator、Custom HLSL | VEX（wrangle）、VOP | 式、custom module |
| 値の使い回し | Module Locals（module 内）、Transient（同じステージの後の module†）、Particles | 出力の分岐。粒子ごとの値は Block ごとに計算し直すとみられる†。保存は attribute | `@name` への代入で attribute を作る | `local.*`（式は不可）、`particle.user` |
| 外から動かす値 | User Parameter を System に宣言し、入力につなぐ | Blackboard の Exposed property。Operator に混ぜられる | `ch("name")`。範囲と既定値は書けず†、無い名前は黙って 0† | module の param だけ |
| 関数の再利用 | Function / Module Script、Scratch Pad | Subgraph、`.hlsl` の include | `#include`、HDA | module 単位 |
| 値の確認 | Attribute Spreadsheet（CPU / GPU）、Debugger | 接続した port の値の表示。表は見つからず | Geometry Spreadsheet、visualizer | なし |

設計に使うこと:

1. 同じステージの中で使い回す値と、粒子に保存する値を分ける（Niagara）。render-riff の `local.*` と `particle.user` の区別を保つ。
2. 外から動かす値は、型・既定値・範囲つきで effect に宣言し、式から名前で参照する（Niagara / VFX Graph）。`ch()` のように式の中で宣言すると、範囲が書けず、打ち間違いが 0 になる。
3. 途中の値は、ノードごとのプレビューではなく表で見る（Niagara / Houdini）。
4. ノードの画面は module の中に置ける（Scratch Pad、VOP）。G6 をやる場合の第 1 候補にする。

出典: Niagara は dev.epicgames.com の「Overview of Niagara Effects」「Script Editor Reference」「Niagara Scratch Pad Modules」「Niagara Debugger」。VFX Graph は docs.unity3d.com の `com.unity.visualeffectgraph@17.6` の GraphLogicAndPhilosophy / Attributes / Properties / CustomHLSL-Common と、GitHub の Unity-Technologies/Graphics。Houdini は sidefx.com/docs の vex/snippets、vex/functions/ch、dopparticles/vexpressions、ref/panes/geosheet。

## 設計

### VX1: 式から `local.*` を読む + 値を作る module `Value`

```json
{ "id": "gain", "module": "Value", "range": [0, 4], "params": { "value": 1 } },
{ "id": "fade", "module": "Value", "params": { "value": { "expr": "local.gain * (1.0 - particle.age01)" } } },
{ "id": "turb", "module": "Turbulence", "params": { "strength": { "expr": "2.0 * local.fade" } } },
{ "id": "drag", "module": "Drag", "params": { "coefficient": { "bind": "local.fade" } } }
```

- `Value` は initialize / update に置ける組み込み module。float の param `value` を `local.<自分の id>` に書く。
- **数値の `Value` は live の値になる**。今の規則のまま `Lane.vp` の slot を持ち、id は `vfx.<entity>.<id>.value`。entity ごとの上書き、timeline、編集後の値の引き継ぎも今の経路で動く。上の `gain` のように式へ混ぜられ、値の変更に compile は要らない。
- MIDI の割り当てには範囲が要るので、`Value` の項目に任意の `range` を足す。無ければ MIDI の候補に出さない。
- 式と bind で、同じステージの前の module が書いた `local.<name>` を読める。float はそのまま、vecN は式で `local.uv.x` のように成分を取る。
- 最後に書いた module の値を使う。前に書く module が無い・無効なら `<stage>.<module>.<param>` つきのエラーにし、式では列も付ける。
- 実装: BlockDef は `resolveModule` で stack の項目ごとに作る（custom module と同じ形）。1 つの BlockDef では出力名が固定になるため。`vfx.blocks` には「`local.<id>` に書く」と規則で書く。
- 実装: 式の生成ソースでは local を `l_<name>`、出力を `rr_out` という引数名にする。そのままの名前だと、id が `value` / `time` / `mix` などのときに衝突する。エラーの列は元の式の位置に戻す。
- 実装: custom module を先に compile して local の型を決め、次に式を compile する。「最後の書き手」を求める処理は `resolveLocals` と共有する純関数に切り出す。custom module の compile が失敗したら、それを読む式のエラーは重ねて出さない。
- 無効な module の、local を読む式は compile も出力もしない。無効にした module が原因で effect 全体をエラーにしないため。
- 画面で `Value` を足すときは名前を入力する（今の `NameDialog` を使う）。自動の id だと `value` / `value2` になり、式で何の値か分からないため。
- v1 では、足した後に画面から id を変えられない。ファイルで変えたときは、切れた参照がエラーになる。

落選: 名前を param の文字列で持つ（文字列の param の型が無く、id と名前の 2 つを管理する）、共通部分を自動でまとめる（見て分からず、値の表にも出せない）、ステージをまたぐ local（保存が要り `particle.user` と重なる）、式の中の `ch()`（範囲が書けず、打ち間違いが 0 になる）。

### VX2: effect 単位の公開 param（今回は作らない。VX1 の試用で足りなければ再検討）

- effect ファイルの直下に `params: { "gain": { type, default, min, max, doc } }` を宣言し、式と bind から `param.gain` で読む。
- `Value` との違いは 2 つ。initialize と update の両方から 1 つの値を読めることと、画面でまとめて見せられること。`Value` は 1 つのステージの中だけで読める。
- slot は module の param の後ろに置く。live param の id は `vfx.<entity>.param.<name>`。module の id `param` は予約し、画面が自動で付ける id と lane config でも避ける。
- render の param には使えない。頂点シェーダーが slot を直に読んでいるため。必要になったら別に設計する。

### VX3: 値の表

- VFX パネルから開く表。選択した entity の粒子を最大 32 個、行に粒子、列に position / velocity / age / lifetime / color / size / random / user を出す。更新は最大 4 Hz で、「Freeze」で表示を止める。
- `Value` の結果も列に出す。これが無いと、式の途中の値を確かめられない。`local.*` は粒子に残らないので、表を開いている間だけ、選んだ粒子の値を小さなバッファに書くカーネルへ差し替える（今の非同期の作り直しと差し替えを使う）。閉じたら元に戻す。
- 閉じている間は GPU のコピーをしない。粒子の属性だけなら `copyBufferToBuffer` を 80 B × 32 回で足りる。
- 粒子の選び方と、死んだ粒子の行の入れ替え方、出力ウィンドウからパネルへ値を送る経路は、着手前の spike で決める。
- AI からも `vfx.sample` で同じ値を読めるようにする。

VX3a の事前設計（2026-12-24、コードを読んで決めた。未計測）:

- 行は固定の slot（`行 × stride`、stride は開いたときの alive 数 / 32）。死んだ粒子の行は、同じ slot に次の粒子が入るまで薄く残す。
- 上の「属性だけなら 80 B × 32 回のコピー」は使わない。kill は粒子を書き戻さずに `return` し、死んだ slot の age / lifetime が生きているときのまま残るので、属性だけでは死亡を判定できない。書き出し付きのカーネル（probe）が「粒子 80 B + 書いた frame + `Value`」を約 3.6 KB の storage buffer に書き、4 Hz の counters の読み出しと一緒に 1 回でコピーする。
- 表を開く前に生まれた粒子の initialize の `Value` は「—」にする。
- storage buffer は 1 stage に 8 個まで。probe を足して超える effect では値の列を出さず、理由を返す。
- 経路は `VFX_METHODS` に `sample` を 1 つ足し、パネル（`vfx.call`）と AI が同じ関数を呼ぶ。2 秒間呼ばれなければ元のカーネルに戻す。
- 不採用にする線（1M 粒子、既定で決めた）: post の GPU 時間の増加が中央値で 0.5 ms 超、または開いている間の `cpuMs` の最大が 2 ms 超。

落選: `sampleParticlesLaneGpu` をそのまま使う（コピーが大きい）、module ごとのサムネイル（スタックの module は画像を出さない）。

### VX4: 共通関数

- 式の中で `remap(x, a, b, c, d)`、`noise(vec3)`（float）、`curlNoise(vec3)`（vec3）、`hash(float)` を使えるようにする。使った関数だけを compile に含める。
- custom module では、宣言に `"uses": ["noise"]` と書いたものだけを含める。書かなければ今と同じで、ファイル内の同名の関数とぶつからない。
- プロジェクトの関数ファイル（`vfx/lib/<name>.glsl`）は VX4b に分け、組み込みの関数で足りないと分かってから行う。監視、依存する effect の作り直し、エラーの行の対応が要る。

## タスク

| ID | 内容 | 主なファイル | 依存 | 状態 |
|---|---|---|---|---|
| VX1a | `Value`、`range`、式と bind からの `local.*`、compile の順番、引数の別名、`vfx.blocks` の規則 | `packages/vfx/src/` の `param-expr.ts`・`custom-module.ts`・`schema.ts`・`codegen.ts`・`lane-params.ts`・`effect-api.ts` | なし | 済み（dc712ff8） |
| VX1b | 画面: `Value` の追加と名前の入力、bind の候補に `local.*`、式のエラー表示。e2e と player への書き出しの確認 | `apps/desktop/src/renderer/src/vfx-stack/`、`apps/desktop/e2e/` | VX1a | 済み |
| VX1c | `freeParticles` 自体でも `{expr}` と追加の module ファイルを build する（VX1b で見つけた不具合） | `apps/desktop/src/renderer/src/` の `host/free-particles*`・`host/engine-service.ts`・`stage3/vfx/vfx-docs-boot.ts` | VX1b | 済み |
| VX3a | spike: 粒子の選び方と死亡時の入れ替え、`Value` を書き出すカーネルの差し替え、ウィンドウ間の経路、1M 粒子での負荷 | `packages/vfx/src/`（`codegen.ts`・`layout.ts`・`vfx-layer.ts`・`gpu/`）、`apps/desktop/src/renderer/src/host/` の probe | VX1a | 済み（go） |
| VX3b-1 | `vfx.sample`（API とパネル共通の関数、2 秒の期限） | `apps/desktop/src/shared/api/methods-vfx.ts`、`apps/desktop/src/renderer/src/` の `api/output/vfx.ts`・`stage3/vfx/active-layer.ts`・`host/protocol.ts` | VX3a | 済み |
| VX3b-2 | 値の表の画面 | `vfx-stack/` | VX3b-1、VX1b | 済み |
| VX4 | 共通関数 | VX1 の試用後に決める | VX1b | 保留 |

VX1b と VX3a は触るファイルが重ならないので並列にできる。VX3b の後に最終レビューを 1 回行う。その後ユーザーが試し、VX2、VX4、G6（キャンバス）が要るかを決める。

## 受け入れ条件（案）

- 4 つの既存 effect と freeParticles が生成する WGSL は変わらない（`codegen.test.ts` の固定テスト）。
- VX1: 2 つの param が同じ `Value` を読み、CPU で計算した値と一致する。前に無い local は、param と列の位置つきでエラーになる。
- VX1: 数値の `Value` を変えると描画が変わり、レーンの revision は変わらない。2 つの entity が別々の値を保存でき、`range` があれば MIDI の slot に割り当てられる。
- VX1: id が `value` / `time` / `mix` の `Value` も使える。無効にした module の式が、無い local を読んでいても effect は動く。
- VX1: Web に書き出した player でも `Value` を使う effect が動く。slot が 64 を超えたら個数つきのエラーになる。
- VX3: 表を閉じているときの GPU コピーは 0。開いたときのフレーム時間への影響を 1M 粒子で測り、記録する。
- VX4: 関数を使わない式の WGSL は変わらない。
- `vfx.blocks` が `local.*` と共通関数の規則を返し、AI がファイルを読まずに書ける。

## 決めたこと

- live の係数は数値の `Value` で始める（ユーザー 2026-12-23）。
- 値の表は、`Value` の結果も見える形で VX1 の後に作る（ユーザー 2026-12-23）。
- `Value` は float だけ、VX4 は VX1 の試用後、足した後の id の変更は画面に入れない（既定で決めた。ユーザーから異論が出たら変える）。

## 決定ログ

- 2026-12-23: 下書き r1。ユーザーが比較の調査と下書きを承認（実装はまだ）。
- 2026-12-23: r2。Fable のレビューで、数値の `Value` がそのまま live の値になると分かり、公開 param（VX2）を任意にした。引数名の衝突、無効な module の式、stack の項目ごとの BlockDef、id の変更を画面に入れないことを反映した。値の表は `Value` の結果を見られる形に変えた。
- 2026-12-23: ユーザーの回答で設計を確定し、タスクに分けた。
- 2026-12-24: VX1a を取り込んだ（検査 pass=21 fail=0 skipped=4）。書き出した player での `Value` とアプリでの MIDI の割り当ては未確認で、VX1b で確かめる。VX3a の事前設計を足し、VX1b と VX3a を並列で開始。
- 2026-12-24: VX3a を取り込んだ（go）。1,048,576 粒子、5 run、load average 34〜139 で、post の GPU 時間の差は最大 +0.066 ms（タイムスタンプの刻み 1 つ分）、`cpuMs` の最大は 1.7 ms。フレームの間隔（`rafMs`）が 1 フレーム以上空いた区間は、開いている側が 25 区間中 4、閉じている側が 1 で、負荷によるものか表の影響かは決められない。負荷の低いときに測り直す。VX3b を API（VX3b-1）と画面（VX3b-2）に分けた。
- 2026-12-24: VX1b を取り込んだ（`e467cff3`）。MIDI の割り当てと、書き出した player での `Value` を e2e で確かめた。統合後の検査は pass=20 fail=1 skipped=4。落ちたのは `design-ref.spec.ts` の Mesh の Inspector で、M1a の形の選択欄が基準画像に入っていないため（M1b で更新する）。VX3b-2 で、編集が拒否されたことの表示と、`params` の無い module を続けて編集すると 2 回目が拒否される件も直す。
- 2026-12-24: VX3b-1（`3ac322f9`）と VX1c（`5947bf92`）を取り込んだ。VX1c の後の検査は pass=20 fail=1 skipped=4。落ちたのは `vfx-lane-swap.spec.ts` の時間の上限で、値の表を入れる前のコードと交互に 5 回ずつ回して、遅くなっていないことを確かめた（docs/tech-debt.md）。
- 2026-12-24: VX3b-2 を取り込んだ（`9f2d1c08`）。タスクの検査は pass=21 fail=0 skipped=4。死んだ粒子の行、NaN、`unsupported` / `failed`、Stage 3 を閉じた状態、リンク切れ、続けた 2 回の編集は unit test だけで、実際の lane では確かめていない。表を開いたときの `rafMs` は、負荷の低いときに測り直す。
- 2026-12-24: 最終レビュー（仕様と完結性、並行性と寿命の 2 観点）を 1 回行った。指摘は 9 件（高 0、中 3、低 6）で、全部直した（VXR、`d28e8c1e`）。中の 3 件: 送信待ちの編集が別の effect の編集で置き換わる、編集が Undo を追い越して消える、`range` を外すと割り当て済みの MIDI の slot が何も言わずに効かなくなる。`vfx.apply` の `warnings` はパネルに出ていなかったので、下端の行に出すようにした。
- 2026-12-24: `harness check --full`（`32e551cb`）は pass=24 fail=1 skipped=0。落ちたのは e2e の 4 件（scene-helpers-engine、scene-open、scene-outline-engine、scene-render）で、検査中の 09:29〜09:53 に Mac がスリープしていた。`30a2208f` で 4 件を回し直して全部通った。VXR の検査は pass=21 fail=0 skipped=4。
