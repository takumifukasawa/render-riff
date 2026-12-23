# F4 Node graph → effect stacks（段階 5、E4）

状態: 設計済み（2026-12-21、decision [0043](../../decisions/0043-f4-effect-stacks.md)。下書き r1 → Fable のレビュー → r2 → ユーザーの回答）。G-S1 済み（2026-12-21、(c) を採用、0043「G-S1 result」）。G-S2 済み（2026-12-21、レーン全体の非同期の作り直しと revision での差し替え、0043「G-S2 result」）。VFX スライスのタスク（G0a-G3）を書いた（2026-12-21）。Q-G1 (a) プロジェクトへコピー、Q-G2 (a) 先頭コメントに JSON（ユーザー 2026-12-21）。次は波 1 から実装する。

## ユーザーの意向（2026-12-21）

- 作りたいのは 4 つとも: 新しい VFX エフェクト、メッシュのマテリアル、ポストエフェクト / ルック、レンダーグラフの編集。ただしどこまでやるかと、ノード式エディターがそもそも要るかから検討する。
- 編集は基本的に AI が行う前提。Niagara の spawn / initialize / update / render のような概念の整理と、AI が扱いやすいことは必須。人間がどこまで調整するかはこれから決める。
- ノードの中に GLSL を書ける形（Custom Function 型）がよい。ただし AI フレンドリーな設計から考える。VJ 的にコードを直接書く余地は残す。
- 既存の PointCloud / Trails / Voxels もグラフに移して編集できるようにしたい。
- ノードのキャンバスは試用後に要るかを決める（上の「必要かどうかも含め検討」から）。

## 現状（2026-12-21 の調査、Fable が一部を確認）

- `EffectDef`（`packages/vfx/src/schema.ts:56`）はグラフ型のデータ（nodes / typed ports / edges）。実際はステージ順の積み上げで、組み込み 4 つの edge はどれも `spawn.uv -> color.uv` の 1 本。この `uv` は粒子の属性ではなく spawn カーネル内のローカル変数（`codegen.ts:139,157`）。ノードの座標は持たない。
- ブロックは 20 個（`blocks.ts:80` の `BlockDef`）。本体は手書きの WGSL で、`pt` をポインタで書き換える。何を読み書きするかの宣言は無い。0008 / 0030 は「GLSL」と書いており食い違う。
- 発生数は CPU 側で `SpawnFromDepth` の param 名（`rate`、`burstCount`、`gridCols` ほか）を直接読んで決める（`lanes.ts:139-150`）。同じブロックが GPU 側で発生位置も決める。
- ユーザーの GLSL `update` はブロックではなく、Rust のテンプレート（`crates/shader-compiler/src/vfx_template.rs`）で作る別のカーネル。シグネチャは `vec3 update(position, velocity, age, lifetime, time)` で、加速度を返すだけ。他の update ブロックより必ず先に走る（`codegen.ts:6-7`）。`Lane.vp` の params は読めない。
- 粒子は 64 byte 固定の AoS で、レイアウトは `layout.ts`、`codegen.ts:82`、Rust テンプレートの 3 か所にある。
- param は 1 エフェクト 64 スロットまで（`schema.ts:34`）。codegen の param もスロットを使う。
- エフェクトは TS にハードコードされている（`effects/index.ts:26`）。レーン一覧は app 側の `lanes.config.json`。レーンは `createVfxLayer` で 1 度だけ作り、作り直す経路は無い。非同期で差し替えるのはユーザーの `update` パイプラインだけ（`gpu/lane-gpu.ts:456`）。
- レーン id、エフェクト id、param の名前空間 `vfx.<effect>` は 1 対 1。timeline / MIDI は `vfx.<effect>.<node>.<param>` を指す。
- free-particles は `EffectDef` ではない。1M 個を最初から埋め、kill しない。`particles` コンポーネントの既定のレーンでもある。
- マテリアルの仕組みは無い。全メッシュ共通の GLSL スロット `scene.surface` が 1 つで、`rrParam` は 0 を返し、`texture()` は使えない（`packages/features/src/slots.ts:33-43`）。ポストは `post.grade` / `post.fullpass` のスロット。レンダーグラフはコードで書いたパスの並び（0011 #22）。
- 編集の土台: F2 の JSON ops（`packages/timeline/src/doc-ops.ts`、他に依存しない）、ファイル単位の undo、autosave、AI API の `<doc>.list/get/create/apply`（0029 §4）。シェーダーの適用は明示的に行う（`commands.run editor.apply` → `diagnostics.get`、0021）。
- ノードグラフの UI や依存ライブラリは無い。

## 設計（0043 で採用。経緯の記録として残す）

### P1 正はテキストのファイル、人の UI はその見え方の 1 つ

AI が直接読み書きする JSON（id 固定、長いキー、diff しやすい。X2）を唯一の正にする。UI が無くても全機能を AI API とファイル編集で使える。

### P2 Niagara の概念で並べ直したスタック

1 エフェクト = ステージごとの module の順序付きリスト。キャンバスではない。

| ステージ | 中身 | 実行 |
|---|---|---|
| `emitter` | 発生数（rate / burst / キャプチャ同期 / スクリプトの `burst`）| CPU。シェーダーなし |
| `initialize` | 先頭は発生位置の module（深度から、グリッド、将来はメッシュ表面や点）。発生を取り消せる | GPU（spawn カーネル） |
| `update` | 毎フレームの更新。kill を含む | GPU |
| `render` | 描き方（point / quad / mesh / strip）| GPU |

- 今の `SpawnFromDepth` は `emitter` の rate 系と `initialize` の位置に分ける。`lanes.ts` が param 名を読む作りを無くす。
- Trails の GPU event（AllocStrip + EmitTrailEvents + OutputStrip）は特別扱いの 3 点セットのまま残す。汎用の event の仕組みは作らない。

### P3 module 間のデータは属性で受け渡す（edge は無くす）

- 名前空間は 2 つ。`particle.*` は粒子に保存される属性で、`local.*` はカーネル内だけの値（今の `spawn.uv`）。Niagara の Particle Attributes / Transient に当たる。
- 全 module が `reads` / `writes` を宣言する。組み込み 20 個に足す。宣言と本体がずれないことをテストで確かめる。
- 実行順はスタックの順だけ。検証は「module X が `local.uv` を読むが、このカーネルで先に書く module が無い」のように module id で返す。
- ユーザー定義の属性は v1 では固定の予備 1 つ（vec4 `user`）に名前を付ける形にする。可変レイアウトは後回し。

### P4 param の値に式を書ける（Niagara の dynamic input）

param の値は `定数 | {bind: "particle.age01"} | {expr: "<GLSL の式>"}`。「大きさを寿命で変える」程度ならファイルを増やさず 1 行で書ける。AI にとっても 1 か所の編集で済む。キャンバスを後回しにできる理由の多くはこれ。

### P5 コードを書く余地（カスタム module）

- プロジェクトの GLSL ファイルを module としてスタックの任意の位置に積む。読む属性・書く属性・param はファイル先頭で宣言する。JSON は値だけを持つ（宣言を 2 か所に持たない）。ファイルが無いときは検証エラーにする。
- 今の `update.glsl` はこれの 1 つに置き換える。
- **実現方法は spike で決める（G-S1）**: (a) module ごとに別カーネル（dispatch と粒子の読み書きが増える）、(b) カーネル全体を GLSL で組んで Naga に通す（組み込みも GLSL が要る。atomics を使う Trails / Field のブロックを Naga の GLSL が通すかは未確認）、(c) 関数単位で GLSL → WGSL に変換して差し込む。コンパイル時間を測り、組み込み 2 つの間に 1 つ挟めるかを確かめる。
- 組み込みブロックの言語はこの spike で決まる。見込みは「粒子ごとの純粋な module は GLSL、atomics や共有バッファを使うもの（Trails、Field）は特別扱いの WGSL のまま」。

### P6 実行時

- エフェクトをプロジェクトのファイル（`vfx/<name>.vfx.json`）に移す。シーンの `particles` コンポーネントはファイルを参照する。`lanes.config.json` と TS のハードコードは移行して無くす。
- 作り直しはレーン全体を別に非同期で作り、revision で差し替える（G-S2）。失敗したら前のレーンを残す。param の現在値は `<module id>.<param>` で引き継ぐ。粒子を残せる条件は capacity、render の種類、Trails の `stripCount / points / eventCapacity`、`OutputMesh.mesh`、`OutputQuad.blend` が同じこと（2026-12-21 ユーザー: mesh と blend は条件から外す。描画のパイプラインだけを作り直す。0043 末尾）。
- param スロット 64 の上限は `vfx.blocks` で見せ、超えたら数つきの検証エラーにする。codegen の param がスロットを使うのをやめるかは G0 で決める。
- module を消したり改名したりして宙に浮いた timeline / MIDI の割り当ては、`vfx.apply` が警告で返す。

### P7 AI API

- `vfx.list / get / create / apply {name, ops}`、`vfx.check`（dry-run。ライブの出力に触れない）、`vfx.blocks`（module・属性・param の一覧と説明と単位、機械で読める制約。例: 「emitter は 1 つ以上」「AllocStrip は initialize の最後」）。
- `apply` は構造の検証を同期で返す。コンパイルとパイプライン作成は revision つきで待って同じ結果で返す。0021 の「シェーダーは明示的に適用」との関係は Q6 で決める。
- doc-ops / doc-history を `packages/timeline` から共通のパッケージに切り出す。

### P8 マテリアル・ポスト・レンダーグラフ

- マテリアル（G4a）: `materials/<name>.material.json` = `surface()` と同じ形の GLSL 関数 + param。メッシュはマテリアルを参照する。マテリアルごとに G-buffer のパイプラインが要り、描画ごとの param の置き場も要る。SDF の `surface()` との関係も決める。テクスチャは G4b。
- ポスト（G5）と レンダーグラフ: UE5 の作り（下の「UE5 の調査」）に合わせ、並び全体の手での並べ替えは作らない。パスを足しやすくする仕組みを作る。
  - 組み込みのポスト（grade、bloom、FXAA ほか）は順番を固定し、param だけを変える（UE の Post Process Volume）。
  - ユーザーのパスは名前付きの挿入点（例: `beforeBloom`、`afterTonemap`、`final`）と priority の数値で差し込む（UE の Blendable Location / Priority）。1 パス = GLSL の fullscreen 関数 + param のファイル（`post/<name>.post.json`）。AI はファイルを足すだけでパスを足せる。
  - 複数パスや compute が要るポストは、コード（TS）で挿入点にパスを足す拡張口にする（UE の SceneViewExtension）。
  - レンダーグラフ本体はコードのまま（0011）。編集 UI は作らず、F3 の表示で挿入されたパスも見えるようにする。

### UE5 の調査（2026-12-21）

- 組み込みのポストは順番がエンジンで固定されている。Post Process Volume で値を変え、volume の priority / weight で混ぜる。
- 独自のポストは Post Process Material（マテリアルグラフ）。差し込む位置を Blendable Location（トーンマップの前後、トーンマッパーの置き換えなど）で選び、同じ位置の順番を Blendable Priority で決める。5.4 で選べる位置が変わったという報告がある（Before Tonemapping が消えた）。
- マルチパスの独自ポストは C++ の `ISceneViewExtension::SubscribeToPostProcessingPass`（`EPostProcessingPass` の Tonemap、MotionBlur、FXAA ほかの後に RDG のパスを足す）。エディターの UI は無い。
- RDG はコードの `AddPass` の順にパスを並べ、`Execute()` でコンパイル・不要なパスの除外・実行をする。並びを手で編集する UI は無い。
- 出典: [Post Process Materials](https://dev.epicgames.com/documentation/en-us/unreal-engine/post-process-materials-in-unreal-engine)、[5.4 の変更の報告](https://forums.unrealengine.com/t/5-4-removed-post-process-material-settings-before-tonemapping/1865552)、[SubscribeToPostProcessingPass](https://dev.epicgames.com/documentation/unreal-engine/API/Runtime/Engine/ISceneViewExtension/SubscribeToPostProcessingPass)、[Render Dependency Graph](https://dev.epicgames.com/documentation/en-us/unreal-engine/render-dependency-graph-in-unreal-engine)、[FRDGBuilder](https://dev.epicgames.com/documentation/unreal-engine/API/Runtime/RenderCore/FRDGBuilder)。

### P9 人の UI

- H1 スタック表示: ステージごとの module の一覧、param（式を含む）、追加・並べ替え・オン/オフ、カスタム module のコードタブ。
- H2 ノードのキャンバス: H1 と AI で試してから要るかを決める（ユーザー済み）。

### X1（書き出し）

ユーザーが作るエフェクトと module ごとの feature id のために、0030（`vfx.effect.<name>`、C8）を改める。WebGL2（PaleGL は transform feedback）に載せられるのは粒子ごとの純粋な module だけになる見込み。

## スライス

順番は VFX → マテリアル → ポスト（0043 #14）。VFX スライスのタスクは G-S1 / G-S2 の結果を受けて下に書いた（2026-12-21）。マテリアル・ポストは VFX スライスの後に書く。

| slice | 内容 | 受け入れ条件の骨子 |
|---|---|---|
| G-S1 | spike: カスタム GLSL module の実現方法（a 別カーネル / b カーネル全体を GLSL で Naga / c 関数単位の変換）| 組み込み 2 つの間にカスタム module を 1 つ挟んで動く。コンパイル時間を測る。Trails / Field の atomics を通せるか。結果を 0043 に追記（組み込みブロックの言語も）。**済み（2026-12-21）: (c) を採用。naga の GLSL は atomics を通さないので (b) は不可。(a) は module 1 つで 1M 粒子あたり GPU +0.75 ms。組み込みは 20 個とも WGSL のまま** |
| G-S2 | spike: レーン全体の非同期の作り直し | 出力を止めずに差し替える（フレーム時間の山を測る）。失敗時に前のレーンが残る。param の引き継ぎ。**済み（2026-12-21）: `create*PipelineAsync` でレーン全体を作り、revision でフレームの境目に差し替える。1M 粒子でフレーム時間の山は定常の揺れの中（メインスレッドは差し替えのフレームで 0.9 ms、同期で作ると 15.3 ms）。編集から差し替えまで 25 ms（4096）/ 81 ms（1M）。失敗時は前のレーンが残る。粒子プールの引き継ぎと param の引き継ぎも GPU で確認。Trails は未対応（0043「G-S2 result」）** |
| G0a-G3 | VFX スライス | 下の「VFX スライスのタスク」 |
| G4a / G4b | マテリアル | 下の「マテリアル・ポスト（仮）」 |
| G5 | ポスト | 同上 |
| G6 | ノードのキャンバス | G3 と [vfx-expressions.md](vfx-expressions.md)（式からの local の参照、値の表）の試用後に要るかを決める |

### VFX スライスのタスク

前提（このタスク分けで決めたこと）:

- 属性の名前は `particle.<Particle の member 名>`（`packages/vfx/src/layout.ts`）と `particle.user` の別名、`local.<名前>`。G0b と G0c はこの一覧を共有し、互いの完了を待たない。
- codegen の param（Trails の codegen ほか）は今のままスロットを使う。64 を超えたら数つきの検証エラーにする（P6 の「G0 で決める」はこれで閉じる。上限に当たる例が出たら見直す）。
- 実装は 1 タスク 1 体。行の「入口」は 2026-12-21 の stage4（`5fa95fa0`）で確かめた。パスの先頭の `packages/vfx/src/` は `vfx/` と略す。

| id | 内容 | 受け入れ条件（何で確かめるか） | 入口 | 依存 |
|---|---|---|---|---|
| G0a | doc-ops / doc-history を共通パッケージ（例: `packages/doc-ops`）へ移す。`packages/timeline` は再 export する | timeline の既存 vitest（`doc-ops.test.ts`、`doc-history.test.ts` ほか）が変更なしで通る。`scripts/check-package-deps.mjs` が新しいパッケージを許す | `packages/timeline/src/doc-ops.ts`、`doc-history.ts`、`index.ts:15-16` | なし |
| G0b | **済み（2026-12-22）: `vfx/schema.ts` の schema v2、`SpawnRate` + `PositionFromDepth`、21 module に reads / writes と param の doc / unit。`particle.user` はカーネルにまだ入れない（G2a、0043「Stack format v2」）**。スタック形式（schema v2）: ステージを `emitter / initialize / update / render` に、`SpawnFromDepth` を emitter の rate 系と initialize の位置 module に分ける。edge を消して `particle.*` / `local.*` で受け渡す。20 ブロックに `reads / writes`、param に doc / unit / 制約、検証エラーに module id。v1 の EffectDef を読み替える | vitest: 宣言と本体のずれを検出する（各ブロックの WGSL 本体の `(*pt).<member>` の読み書きと宣言を比べ、宣言を 1 つ外すと落ちる）。`local.uv` を先に書く module が無いときに module id つきのエラー。emitter の発生数が今の `frameLaneController` と同じ（`lanes.test.ts`）。組み込み 4 つの生成 WGSL が G0b の前と同じ（差は `local.*` の変数名だけ、`codegen.test.ts`）。e2e `particles.spec.ts`、`stage1.spec.ts` が通る | `vfx/schema.ts:56`（EffectDef）/ `:136`（validateEffect）/ `:286`（resolveEffect）、`vfx/blocks.ts:25`（VFX_STAGES）/ `:80`（BlockDef）、`vfx/blocks-field.ts`、`blocks-trails.ts`、`blocks-voxels.ts`、`vfx/codegen.ts:135`（blockArgs）/ `:150`（callBlock）、`vfx/lanes.ts:144-155`（param 名を直接読む所）、`vfx/effects/*.ts` | なし |
| G0c | **済み（2026-12-22）: `crates/shader-compiler/src/vfx_module.rs`、wasm `compileVfxModule`、宣言の形式は 0043「Custom module file」。warm の wasm で 1 module 0.23 ms** カスタム module の本番のコンパイラ（Rust + wasm）: `vfx_module_spike.rs` を元に `vfx_module.rs` を作る。ファイル先頭の宣言（reads / writes / params と doc / unit。形式は Q-G2）を読み、宣言した writes を IR の store と照合する。`ctx` を渡す（`inout Ctx` と乱数の関数）。float 以外の param（vec2-4、int、bool）、`local.*` の入出力、`particle.user` の別名。WGSL → GLSL の行対応（`MapEntry`）を出力に含める。wasm に `compileVfxModule`（必須の関数）を足す | cargo test（`tests/vfx_module.rs`）: 宣言の誤りと宣言に無い write が module ファイルの行つきで返る、同じ helper 名の 2 module が衝突しない、atomics と非 private の global を拒む。`naga_glsl_frontend_rejects_atomics` をここへ移す。wasm（warm）で 1 module 1 ms 以下（G-S1 は 0.11 ms） | `crates/shader-compiler/src/vfx_module_spike.rs:84`（compile_vfx_module）/ `:129`（rename）/ `:205`（extract）、`crates/shader-compiler/src/lib.rs:88`（compile_glsl_edited）/ `:178`（map_wgsl_to_glsl）、`crates/shader-compiler-wasm/src/lib.rs:540-571`、`packages/shader-compiler-wasm/src/types.ts:221` | Q-G2 の回答 |
| G1a | **済み（2026-12-22）: `rebuildLaneVfxLayer` + `lane-swap.ts`、プールは参照数で共有、ParamSet は 1 つのまま schema を差し替える（`reschemaParamSet`）。e2e `vfx-lane-swap.spec.ts`（3 回の中央値: quad 4096 / 1M の編集から差し替えまで 25.2 / 25.8 ms、差し替え前後のメインスレッド max 0.5 ms、lit 1M は 190 ms で時間は記録だけ）。Trails はまだプールを引き継がない（G1b）**。レーンの作り直しを本番へ: `vfx-layer` のレーンごとに `RevisionSlot<LaneGpu>` を持ち、`createLaneGpuAsync` で作って `simulateVfxLayer` の compute の前で差し替え、古いレーンは `onSubmittedWorkDone` の後に破棄する。失敗時は前のレーンを残し、結果（revision、status、メッセージ）を返す。粒子を残す条件を本番の関数に移す（`OutputQuad.blend` / `OutputMesh.mesh` の変更は描画のパイプラインだけを作り直して粒子を残す。0043 末尾）。lit / shadow のパイプラインをホストの format ごとにレーンと一緒に非同期で作る。param は registry で引き継ぐ（revision ごとに `laneParamSchema` を作り直し、同じ名前空間の ParamSet を差し替える。MIDI / timeline の割り当ては id で付いたまま）。入口は `rebuildLaneVfxLayer(layer, laneId, def)` で、ファイルと AI API はまだ繋がない。G-S2 の spike を消す（下の「spike の片付け」） | vitest: 残す条件（mesh / blend の変更で残る、capacity・render の種類・Trails の 3 つで消える）、registry の値の引き継ぎ、MIDI の割り当てが差し替え後のレーンの slot を動かす（`vfx-layer.test.ts`）。e2e `vfx-lane-swap.spec.ts`（`gs2-lane-swap.spec.ts` を置き換え、vfx-layer の経路を通す）: 1M 粒子で差し替えの前後のメインスレッド max 2 ms 以下（G-S2 は 0.9 ms）、rAF 間隔の max が定常の p95 + 1 フレーム以内、編集から差し替えまで 1M で 200 ms 以下・4096 で 60 ms 以下（G-S2 は 81 / 25 ms）、壊れた変更は failed + 行つきのエラーで前のレーンが描かれ続ける、lit で描くレーンを差し替えても同期のパイプライン作成が起きない | `vfx/vfx-layer.ts:136`（Lane）/ `:158`（createVfxLayer）/ `:371`（attachVfxLayer。`:377` で同期の createLaneGpu）/ `:405`（simulateVfxLayer）/ `:519`（afterSubmitVfxLayer）、`vfx/gpu/lane-gpu.ts:273`（createLaneGpuAsync）/ `:351`（takeOverLaneGpu）/ `:862`（renderLitPipelineLaneGpu）/ `:902`（renderShadowPipelineLaneGpu）/ `:1178`（disposeLaneGpu）、`vfx/spike/gs2-lane-swap.ts:32`（RESET_PARAMS。mesh / blend を外す）/ `:43` / `:66` / `:109` / `:137`、`packages/gpu-pass/src/revision-slot.ts:23`、`vfx/lane-params.ts:59`、`packages/params/src/registry.ts:30`（同じ名前空間の差し替えが今は無い）、`apps/desktop/src/renderer/src/stage3/stage3-runtime.ts:293` | なし |
| G0d | **済み（2026-12-22）: `vfx/<id>.vfx.json`（ファイル名 = エフェクト id = レーン id）、`vfx/effect-file.ts` の `parseEffectFile`、組み込み 4 つは `vfx/effects/<id>.vfx.json`。stage-3 のビューを開くとレーンごとに読み、無ければ組み込みからコピーする（既存のファイルは上書きしない）。C8 は module ごとの `vfx.module.<Module>`（0030「C8 revised」）** エフェクトをファイルへ: `vfx/<name>.vfx.json` の読み込みと検証、組み込み 4 つ（point-cloud / point-cloud-avoid / trails / voxels）をファイルにする（置き場は Q-G1）、`vfx/effects/index.ts` の TS のハードコードを無くす。0030 C8 を改める（ユーザーが作るエフェクトと module ごとの feature id） | vitest: 4 つのファイルを読んで resolve した結果が G0b の TS 版と同じ、壊れたファイルの検証エラーにファイル名と module id、`packages/features` の C8 テストが新しい id で通る。e2e `particles.spec.ts`、`stage3.spec.ts` が通る | `vfx/effects/index.ts:26`、`vfx/lanes.ts:56`（effectForLane）、`apps/desktop/src/shared/lane-config.ts:5`、`docs/decisions/0030-x1-renderer-neutral-layer.md:85`（C8） | G0b、Q-G1 の回答 |
| G1b | **済み（2026-12-22）: `allocTrailsGpu` + `kernelsTrailsGpu` / `renderDescTrailsGpu` を `createLaneGpuAsync` で非同期に作る。strip のリングと event のバッファは参照数（`ring`）で共有し、差し替えで event の parity を移す（`takeOverTrailsGpu`）。e2e `vfx-lane-swap.spec.ts`（単独 3 回の中央値: Trails 512 本の編集から差し替えまで 59 ms、差し替え前後のメインスレッド max 1.0 ms、strip 数と生きている粒子数は前後とも 512。lit 1M は 3 回の中央値で 171 ms、上限 300 ms を assert）** Trails の非同期化と引き継ぎ: `createTrailsGpu` のパイプラインを非同期で作り、`stripCount / points / eventCapacity` が同じなら strip のリングと event のバッファを新しいレーンへ移す（今の `takeOverLaneGpu` は Trails を拒む） | vitest（残す条件）。e2e（`vfx-lane-swap.spec.ts` に Trails のケース）: Trails レーンの update スタックを変えても、差し替えの前後で strip の数と生きている粒子数が同じ。メインスレッドの上限は G1a と同じ | `vfx/gpu/trails-gpu.ts:58`（createTrailsGpu）/ `:315`（disposeTrailsGpu）、`vfx/gpu/lane-gpu.ts:351`（takeOverLaneGpu）/ `:511`（createTrailsGpu の呼び出し） | G1a |
| G1d | **済み（2026-12-22。残りの 2 つは G-R2 で済ませた）: シーンの版 8（`particles` の `lane` = エフェクトのファイル名、v7 のシーンには旧レーン 4 つをエンティティ id = レーン id で足す。新規シーンも同じ 4 つを持つ）、`vfxInstancesOf` / `rewriteVfxParamId(s)`（`packages/scene/src/vfx-instances.ts`）、VfxLayer の instances と実行中の追加・削除、stage-3 はシーンのエンティティからレーンを作る（`stage3/vfx/scene-lanes.ts`）、`lanes.config.json` を消した。timeline の param トラック（`bindTimeline`）と stage-3 の MIDI の割り当て（`midiTargetsForLanes`）が旧 id を書き換え、書き換えられない id を警告にする。`enabled: false` の `particles` はレーンを走らせない。レーンの追加・削除で MIDI を結び直し、HUD の行も増減する。script の `burst` はエンティティのレーンへ送る。G-R2: エディターの MIDI 行（`inspector/MidiRows.tsx`）は HUD tick の stage-3 レーンで既定の targets を書き換えて映す（出力と同じ `midi/lane-targets.ts` の `midiTargetsForLanes`。stage-3 が閉じている間は既定のまま。`inspector-model.ts` の検索キーワードは既定の targets のまま）。HUD のレーンの行はレーンが走らせるエフェクトの custom module の関数のエラーを映す（`lane-controls.ts` の `laneFunctionIds`。tick のレーンの stats が `functions` を持つ）** シーンの参照とインスタンス: `particles` コンポーネントの `lane` をエフェクトのファイル名に変え、エンティティごとにプールと ParamSet を持つ。param id を `vfx.<entity id>.<module id>.<param>` にし、MIDI / timeline の割り当てとシーンを移行する。`lanes.config.json` を消す | vitest: 今のシーンと v1 のシーンの移行（`packages/scene` の migrate）、割り当ての id の書き換え、同じファイルを参照する 2 エンティティが別の param 値を持つ。e2e `stage1.spec.ts`、`stage3.spec.ts`、`midi-keymap.spec.ts`、`show-deck.spec.ts` が通る | `packages/scene/src/types.ts:127`（`lane`）、`packages/scene/src/migrate.ts:223`、`vfx/vfx-layer.ts:158-197`（config.lanes からレーンを作る所）、`vfx/lane-params.ts:26`（laneParamsId）、`apps/desktop/src/shared/lane-config.ts`、`apps/desktop/src/renderer/src/stage3/vfx/dev.ts:46`、`stage3-runtime.ts:293` | G0d、G1a |
| G1c | **済み（2026-12-22）: `vfx.*` は出力ウィンドウが答える（`shared/api/methods-vfx.ts`、`api/output/vfx.ts`、エフェクトの文書は `stage3/vfx/vfx-docs.ts`、純粋な検査と一覧は `packages/vfx/src/effect-api.ts`）。MCP のツールはカタログから自動で出る。main は `vfx/<id>.vfx.json` を監視し（`sketch-watch-limits.ts`）、フォルダの一覧 `sketch:list` を足した。e2e `vfx-api.spec.ts`** ファイルの変更で作り直す + AI API: `vfx/*.vfx.json` の変更（autosave と外部のエディター）で参照するエンティティのレーンを `rebuildLaneVfxLayer` で作り直す。`vfx.list / get / create / apply {name, ops} / check / blocks`。apply は構造の検証を同期で返し、コンパイルとパイプラインの結果を revision つきで待って返す。宙に浮いた割り当てを警告で返す | vitest: `vfx.check` がライブの出力に触れない、ops の適用と undo（G0a の doc-ops）、宙に浮いた割り当ての警告、`vfx.blocks` に module・属性・param と制約が出る。e2e（MCP 経由）: AI がファイルなしで `vfx.create` → `vfx.apply` でエフェクトを作って描画される、壊れた apply は failed で前の見た目が残る | `apps/desktop/src/shared/api/methods-timeline.ts`、`apps/desktop/src/renderer/src/api/editor/timeline.ts`（同じ形で vfx 用を足す）、G0a の doc-ops、G1a の `rebuildLaneVfxLayer` | G0a、G1d |
| G2a | **済み（2026-12-22、ブランチ takumifukasawa/g2a）: codegen の custom module 呼び出し、別カーネルの update の削除、`p += v * dt` を post の先頭へ、組み込みの定数の加速度を `Accelerate` へ。module ファイルは compiler utility の `vfxModule:<id>` で compile し（`stage3/vfx/module-files.ts`）、`checkEffectDoc` / `parseEffectFile` / vfx-docs / lane-effects がエフェクトと一緒に読む。main は `vfx/*.glsl` を監視し、変わると名前を挙げるエフェクトのレーンを作り直す。sample の `vfx-pointcloud/update.glsl` は `sketches/vfx/pointcloudUpdate.glsl` へ移し、sample project は `vfx/` を配る。Rust の `vfx_template.rs` / `vfx_module_spike.rs` と wasm の `vfxUpdate` / `vfxTemplateLayout` / `compileVfxModuleSpike` を消した。e2e `vfx-custom-module.spec.ts`: 1M で post の GPU +0.000 ms、パイプライン作成 +1.0 ms（3 回の中央値）。エディターの関数は G2a-2** カスタム module を本番へ: codegen がスタックの custom module の呼び出しを出す（spike の文字列の差し込みを置き換える）。`ctx` を渡し、param は空きスロットに置く。ランタイムの WGSL エラーは module の開始位置のずれを引いてから `map_wgsl_to_glsl` で module ファイルの行に戻す。ユーザーの `update.glsl` を custom module に置き換える（既存の中身は update の先頭の module に移す: `velocity += update(...) * dt`）。別カーネルの update（`updateSlot`、`applyUpdateLaneGpu`、`vfx_template.rs`、`LiveUpdateFactory`）を消す。G-S1 の spike を消す | vitest: 2 module（同じ helper 名）を入れた post カーネルを naga で検証、組み込み 2 つの間に置いた順で呼ばれる、エラーの行が module ファイルの行になる。e2e `vfx-custom-module.spec.ts`（`gs1-custom-module.spec.ts` を置き換え、ファイル → G1c の経路）: Drag → module → Drag → AgeAndKill の速度が CPU の写しと 1e-6 以内（4096 / 1M）、1M 粒子の post の GPU 時間が module 無しと比べて +0.1 ms 以内（timestamp の刻みは 65 µs）、post のパイプライン作成が module 無しと比べて +3 ms 以内、壊れた module は行つきのエラーで前のレーンが残る。`functions.spec.ts`（`vfx.pointcloud.update` を編集する）を module の編集に書き換えて通す | `vfx/codegen.ts:150`（callBlock）/ `:235`（postKernel）/ `:397`（generateLaneShaders）、`vfx/spike/gs1-custom-module.ts:84`（spliceCustomModule。置き換える元）、`vfx/gpu/lane-gpu.ts:220`（createLaneGpu の 5 番目の引数 patchShaders を消す）/ `:373`（updateSlot）/ `:573`（applyUpdateLaneGpu）、`vfx/vfx-layer.ts:314`（applyUpdateVfxLayer）、`apps/desktop/src/renderer/src/stage3/vfx/vfx-layer.ts:30,59`、`apps/desktop/src/renderer/src/editor/functions/app-functions.ts:8`、`crates/shader-compiler/src/vfx_template.rs:148`、`crates/shader-compiler-wasm/src/lib.rs:159` | G0b、G0c、G1b、G1c |
| G2a-2 | **済み（2026-12-22、ブランチ takumifukasawa/g2a）: エフェクトが挙げる module ファイルごとに関数 `vfxModule.<name>`（`sketches/vfx/<name>.glsl`、slot `vfx.customModule`）。エディターはエフェクトファイルを読んで登録し、apply は出力ウィンドウの `applyModuleText` が名前を挙げるエフェクトを検査して作り直す（エラーは module ファイルの行）。名前の変更はエフェクトファイルの参照も書き換える。`vfx.<lane>.update`・`laneUpdateRetired`・`LANE_EFFECT_DEFAULTS.update`・slot `lane.update` を消した。古いプロジェクトの `vfx-<lane>/update.glsl` は移さず、Console に移し方の警告を出す** エディターの関数を module ファイルへ: `vfx.<lane>.update`（function-files の `vfx-<lane>/update.glsl`、`editor/functions/app-functions.ts`）を、エフェクトが名前を挙げる `vfx/<name>.glsl` の関数に置き換える。名前変更の参照（`shared/project-rename-refs.ts`）、export の manifest の既定、プロジェクトの取り込み、features の slot `lane.update` と `LANE_EFFECT_DEFAULTS.update`、`laneUpdateRetired`（`stage3/vfx/active-layer.ts`）を消す。architecture.md の Registry / Lanes の節（`vfx.<lane>.update` の記述）を書き直す | e2e `functions.spec.ts` の lane の部分を module ファイルの編集に書き換えて通す（今は apply が compile-failed を返すことを確かめている）。`project-files.spec.ts` の「lane が使うファイルの名前変更」を module ファイルで通す（sample に `vfx-pointcloud/update.glsl` はもう無い） | `editor/functions/app-functions.ts:8`、`shared/function-files.ts`、`shared/project-rename-refs.ts`、`packages/features` の `lane.update`、`stage3/vfx/active-layer.ts`（laneUpdateRetired） | G2a |
| G2b | **済み（2026-12-22、ブランチ takumifukasawa/g2b）: `packages/vfx/src/param-expr.ts`。`{bind}` は名前の表（`PARAM_BINDS`: `particle.age01` / `age` / `lifetime` / `size` / `random` / `speed`、`time`、`deltaTime`）から WGSL を直に出す。`{expr}` は 1 行の module ファイル（`exprModuleSource`）として `compileVfxModule`（compile id `xp_<module>_<param>`、`CustomModules` のキー `<module>.<param>`）でコンパイルし、`xp_<module>_<param>(&pt, &ctx)` を引数に置く。対象は initialize / update の float / int の param だけ。式の param は slot を持ったまま live param から外れる。エラーは `<stage>.<module>.<param>:<列>`。式が読む属性は module の reads に入る。`vfx.blocks` は `binds` と規則 `params.binding` を返す** param の式: `{bind: "particle.age01"}` と `{expr: "<GLSL の式>"}`。式は G0c のコンパイラで WGSL の式にし、呼び出しの引数に置く | vitest: bind / expr の生成 WGSL、式のエラーが `<module id>.<param>` と式の中の列で返る、式が読む属性が reads の検証に入る。e2e: 大きさを寿命で変える式が描画に出る（`vfx-custom-module.spec.ts` に 1 ケース） | `vfx/codegen.ts:135`（blockArgs）、`vfx/schema.ts:38`（ParamValue） | G2a |
| G2c | **済み、性能の受け入れだけ未証明（2026-12-22。G-R2 で行を実態に合わせた）: packages 側と app 側の配線が済み。Engine の simulation は `freeParticles` エフェクトのレーン（apply ごとに particle pool を引き継ぐレーンを作り、フレーム境界で差し替える。Throttle で眠らない）。`free-particles.acceleration` の apply は `host/free-particles-apply.ts` が module ファイルに包んで compile し、post カーネルと map を apply controller に渡す（診断の位置は変わらない）。描画は 80 B の粒子バッファを読む。stage1 / stage1-ux / particles の e2e は変更なしで通った。MIDI と解像度は module の host param（`hostMidi0..3`、`hostResolution`）で globals に渡す（Engine が毎フレーム `writeFreeHostGlobals` を呼ぶ。audio は前と同じく 0）。sdf.spec の early-out gain は、stage-3 の free レーンが眠っている間はレーンの step を止める挙動を戻して直した（f909aa29）。未証明: 1M 粒子のフレーム時間 +5% 以内（負荷 6 前後では row s の span の中央値は before 7.0 ms / after 6.2 ms だが揺れが大きい）。静かなマシンで測り直す項目として `docs/tech-debt.md` に残す**  free-particles を emitter モードへ: 最初に capacity まで埋めて kill しない emitter、`acceleration()` を custom module にし、Engine が持つ simulation を普通のエフェクトのファイルに置き換える | 段階 1 の受け入れの e2e（`stage1.spec.ts`、`stage1-ux.spec.ts`、`particles.spec.ts`）が変更なしで通る。1M 粒子のフレーム時間が今の free-particles と比べて +5% 以内（`scripts/measure.mjs`） | `vfx/effects/free-particles.ts`、`vfx/free/`、`stage3-runtime.ts:272`（createFreeParticlesPass）、`vfx/lanes.ts:132`（frameLaneController） | G2a、G1d |
| G3 | スタックの UI: ステージごとの module の一覧、param と式、オン / オフ、追加・削除・並べ替え、カスタム module のコードタブ。編集は全部 `vfx.apply` の ops を通す | vitest: UI の 1 操作が ops 1 つ・undo 1 step。e2e: 追加・並べ替え・param の変更が描画に出て、undo で戻る | **済み（2026-12-22）**。計画 [g3-vfx-stack-ui.md](../completed/g3-vfx-stack-ui.md)（G3-0〜G3-8）、結果は 0043「G3 result」、境界は `docs/architecture.md`「VFX stack panel」、e2e `apps/desktop/e2e/vfx-stack-ui.spec.ts` | G1c、G2a（式の欄が動くのは G2b の後） |

並列に回す組（同じファイルを 2 体が書き換えない組だけ）:

| 波 | タスク | 分け方 |
|---|---|---|
| 1 | G0a、G0b、G0c、G1a | G0a は `packages/timeline` と新しいパッケージ。G0b は `schema / blocks* / codegen / lanes / effects`。G0c は `crates/` と `packages/shader-compiler-wasm/src/types.ts`。G1a は `vfx-layer / gpu/lane-gpu / lane-params / spike/gs2*`、`packages/params`、apps の host・e2e。G0b が `ResolvedEffect` の形（`output` → `render` ほか）を変えるので、後から入る方が G1a の残す条件の関数を合わせる |
| 2 | G0d、G1b | G0d は `effects/`、`lanes.ts:56`、`packages/features`、app の lane-config。G1b は `gpu/trails-gpu.ts` と `gpu/lane-gpu.ts` の Trails の部分 |
| 3 | G1d | `vfx-layer.ts` と `packages/scene` を大きく変えるので単独 |
| 4 | G1c | apps の API と G0a のパッケージ。`vfx-layer.ts` は触らない |
| 5 | G2a | `codegen.ts`、`lane-gpu.ts`、`vfx-layer.ts`、apps の functions を横断するので単独 |
| 6 | G2b、G2c、G3 | G2b は `codegen.ts` と `schema.ts`。G2c は `effects/free-particles.ts`、`free/`、`stage3-runtime.ts`。G3 は apps の editor UI だけ |

spike の片付け:

- G-S2 は G1a で消す: `vfx/spike/gs2-lane-swap.ts`（+ test。中身は本番の関数へ移す）、`apps/desktop/src/renderer/src/host/vfx-lane-swap-probe.ts`、`apps/desktop/e2e/gs2-lane-swap.spec.ts`、`graph.vfxLaneSwapProbe`（`host/graph-test-hook.ts:29,91,197,1081-1084`）、`host/x1-boundary.ts:60`、`e2e/areas.json:395` と spec の行。`createLaneGpuAsync` / `takeOverLaneGpu` は本番として残す。
- G-S1 は G2a で消す: `vfx/spike/`（フォルダごと）、`host/vfx-module-probe.ts`、`e2e/gs1-custom-module.spec.ts`、`graph.vfxModuleProbe`（`graph-test-hook.ts:28,86,195,1076-1079`）、`x1-boundary.ts:59`、`areas.json:394,396` と spec の行、`crates/shader-compiler/src/vfx_module_spike.rs` と `tests/vfx_module_spike.rs`、wasm の `compileVfxModuleSpike`（`crates/shader-compiler-wasm/src/lib.rs:540-580`、`types.ts:221`）。`compile_glsl_edited` は G0c が使うので残す。atomics のテストは G0c で `tests/vfx_module.rs` へ移してある。

### マテリアル・ポスト（仮）

マテリアル（G4a / G4b）の計画は [f4-materials.md](f4-materials.md)（2026-12-23〜）。

マテリアル（G4a / G4b）の計画は [f4-materials.md](f4-materials.md)（2026-12-23〜）。

VFX スライスが終わってから受け入れ条件とタスクを書く。

| id | 内容 | VFX スライスから使うもの |
|---|---|---|
| G4a | マテリアルのファイル（`surface()` と同じ形の GLSL 関数 + param）、メッシュからの参照、マテリアルごとの G-buffer パイプライン、描画ごとの param の置き場 | G0c のコンパイラ（宣言の読み方と行対応）、G1a の非同期の作成と revision での差し替え、G1c の AI API の形、G0a の doc-ops |
| G4b | マテリアルのテクスチャ | G4a |
| G5 | ポスト: 挿入点 + priority のパスのファイル、コードからの拡張口、F3 での表示 | G0c のコンパイラ、G1a の差し替えの作り、G1c の AI API の形 |

## ユーザーが決めること

- **Q-G1 組み込みエフェクトのファイルの置き場**（G0d の前に要る）
  - (a) アプリにテンプレートとして同梱し、プロジェクトを作るときと既存のプロジェクトを移行するときにプロジェクトの `vfx/` へコピーする。プロジェクトのファイルだけが正になり、AI も人もそのまま編集できる。アプリ側でテンプレートを直しても既存のプロジェクトには届かない。
  - (b) アプリ同梱の読み取り専用のファイルを `builtin:point-cloud` のように参照する。編集するときはプロジェクトへ複製する。アプリの更新が届くが、読み取り専用と編集できるものの 2 種類ができる。
  - (c) 同梱を参照し、プロジェクトに同じ名前のファイルがあればそちらを使う。どちらが効いているかが見えにくい。
  - 推奨: (a)。正がプロジェクトのファイル 1 か所になり（0043 #1）、AI API に読み取り専用の分岐が要らない。
- **Q-G2 カスタム module のファイル先頭の宣言の書き方**（G0c の前に要る）
  - (a) 先頭のコメントに JSON を 1 つ書く（例: `/* rr-module {"reads": ["particle.velocity"], "writes": [...], "params": {"strength": {"type": "float", "default": 1, "unit": "1/s", "doc": "..."}}} */`）。`vfx.blocks` が返す形と同じキーにできる。
  - (b) 1 行ずつの指示（`// @reads particle.velocity`、`// @param float strength = 1.0 unit=1/s "..."`）。人が読み書きしやすいが、独自の構文の parser が要る。
  - (c) 宣言を書かず、reads / writes は IR から、params は `module()` の引数から求める。ずれは起きないが、doc / unit / 範囲を書く場所が無い。
  - 推奨: (a)。AI は `vfx.blocks` の出力をそのまま写せて、parser は JSON だけで済む。

## 決定ログ

- 2026-12-22: G1c で `vfx.*` の答え手を出力ウィンドウにした（レーンを持つ窓。apply の答えがレーンの revision を待てる）。エフェクトの文書（doc-history）も出力ウィンドウに置き、apply は検証 → ファイルの書き込み → 参照する全エンティティのレーンの作り直し → 差し替えを待って答える。検証に落ちた apply は `{status: failed, stage: validate}` を即答し何も変えない。作り直しに落ちたときは `{status: failed, stage: build}` で、ファイルは編集を持ち、レーンは前の見た目のまま（外部エディターで壊れたファイルを保存したときと同じ扱い）。`vfx.check` は同じ検査（ファイルの検証 + codegen、GPU なし）をコピーに対して行う。`vfx.create {name, from?}` は組み込み（既定 pointcloud）の複製を書く。宙に浮いた割り当ては MIDI の既定 targets と timeline の param トラックから `vfx.<lane>.*` を調べて警告にする。外からのファイルの変更は main の監視（ウィンドウ自身の保存は通知しない）で届き、同じ作り直しを通る。落選: (a) 編集用の窓（timeline と同じ）に文書を置き出力へ作り直しを頼む（apply の答えに窓をまたぐ待ちが要り、G1c の範囲では使う UI が無い。G3 で UI がエディターに来るときに文書を移すかを決める）、(b) 作り直しの失敗でファイルを元に戻す（外部エディターの保存と振る舞いが分かれる）。undo は `undoVfxDoc`（関数と vitest のみ。API のメソッドは G3 で UI と一緒に決める）。

- 2026-12-22: G1d で旧レーン 4 つ（pointcloud / voxels / trails / pointcloudAvoid）をシーンの `particles` エンティティにした。エンティティ id = 旧レーン id なので、param id `vfx.<entity id>.*` が旧 id `vfx.<effect id>.*` と同じになり、MIDI の targets と timeline の割り当ては移行後もそのまま効く。id が他のエンティティに取られていたときだけ `-2` などが付き、`rewriteVfxParamId` がその id へ書き換える。書き換えられない id（エンティティが無い、同じエフェクトを走らせるエンティティが複数）は警告にして割り当ては残す。既定のシーンも 4 つを持つ（stage-3 の e2e と、新規プロジェクトで今までと同じレーンが動くため）。落選: (a) 既定のシーンに入れず、要るテストで足す（今までのレーンが新規プロジェクトから消える）、(b) `particles.lane` を `effect` に改名（値は同じで、移行と UI の変更が増えるだけ）。`update.glsl` とエフェクトのファイルはエフェクトごとのままで、同じエフェクトを走らせる全エンティティに配る（G2a で module になるまで）。

- 2026-12-22: G0d でエフェクトのファイル名をエフェクト id にした（`vfx/pointcloud.vfx.json`、`vfx/pointcloudAvoid.vfx.json`。id の規則 `[A-Za-z][A-Za-z0-9_]{0,31}` に従うので `point-cloud` のようなハイフンは使えない）。落選: `point-cloud.vfx.json` のように別名にしてファイルの中の id で引く。レーン・param id（`vfx.pointcloud.*`）・MIDI の割り当てを変えずに済み、G1d でシーンがファイル名で参照するときも名前が 1 つで済むため。「初めて使うとき」= レーン設定のレーンがその組み込みを参照していて、プロジェクトに `vfx/<id>.vfx.json` が無いとき。今はレーン設定が 4 つとも持つので、stage-3 のビューを開くと 4 つともコピーされる。コピーは既存のスケッチの読み込み（無ければ fallback の文字列で作る）を通す。組み込みと同じ内容のファイルはレーンを作り直さない。違うときは `rebuildLaneVfxLayer` で作り直し、レーンの `update` のソース（`vfx-<lane>/update.glsl`）はそのまま使う。
- 2026-12-22: G1a で param の引き継ぎは「レーンの ParamSet を 1 つのまま schema を差し替える」（`reschemaParamSet`）にした。落選: 新しい ParamSet を作って registry の同じ名前空間を差し替える（行の記述）。ParamSet を直接持つ所（`createViewThrottleFollower`、UI、購読）が古い set に書き続けるため。値は id が同じで宣言の default が変わっていなければ live の値を引き継ぎ、default が変わった（ファイルが変えた）param は新しい default を取る。
- 2026-12-21: G-S2 の結果、レーンの作り直しは「`create*PipelineAsync` でレーン全体を別に作り、`RevisionSlot<LaneGpu>` でフレームの境目に差し替え、粒子プールは差し替えの時点で引き継ぐ」に決めた。同期の `createLaneGpu` はメインスレッドを 15 ms 止めるので G1 では使わない。数値と G1 の残りは 0043「G-S2 result」。
- 2026-12-21: G-S1 の結果、カスタム module は (c)（module 単位で GLSL → WGSL の関数にして WGSL のカーネルに差し込む）に決めた。組み込みブロックは 20 個とも WGSL のまま。数値と落選理由は 0043「G-S1 result」。
- 2026-12-21: 設計を 0043 で採用（ユーザーの回答: 範囲は VFX + マテリアル + ポストの挿入点、順序は任意 → VFX から、エンティティごとのプール、すぐ作り直す、人はスタックを全部編集、F4 は WebGPU だけ、free-particles は emitter モードへ。ポスト / レンダーグラフは UE5 を調べて挿入点 + priority に決めた）。
- 2026-12-22: G2a で位置の積分（`p += v * dt`）は module にせず、post カーネルの先頭（R416 の判定の前。消した update カーネルが動いていた所、同じ f32 の式）に暗黙に置いた。組み込みエフェクトの GLSL `update()` が返していた定数の加速度（pointcloudAvoid の z 3、voxels の y 0.1）は、速度だけを変える組み込み `Accelerate`（`v += a * dt`）を update の先頭に置いて持たせた。速度の変化が位置に効くのは次のフレームからになる（Drag などと同じ順。旧カーネルでは同じフレーム）ので、この 2 つだけフレームあたり a·dt² の差が出る。加速度 0 の pointcloud / trails は生成 WGSL が前と同じ（`codegen.test.ts` の G0b 比較と R416 の順序）。落選: (a) `Integrate` module（v と p をまとめて積分）をスタックに置く（スタックから外すと粒子が動かなくなる。統括の判断）、(b) エフェクトに定数の `acceleration` 欄を足す（schema が増える）。旧形式の `userUpdate` は読み捨てる（GLSL は custom module へ手で移す）。
- 2026-12-22: G2a を分けた。エディターの関数（function-files の `update.glsl` を module ファイルの関数に置き換える、名前変更の参照、プロジェクトの取り込み、features の `lane.update` の slot、`functions.spec.ts` の書き換え）は G2a-2 にする。G2a の間は `vfx.<lane>.update` を登録したままにし、apply は「もう動かない、module ファイルへ移す」の診断を返す（`laneUpdateRetired`、`stage3/vfx/active-layer.ts`）。表示を隠すより変更が小さく、export の manifest と function-files の形が変わらないため。
- 2026-12-22 (G2c 途中): free-particles のエフェクトは stage 1 の挙動をそのまま写す。(1) R416 と `particles.reset` は kill して空きを次の step で埋めるのではなく、その場で spawn し直す（`FreeSpawn` に `seedsSlot`）。kill だと 1 step の間 slot に発散した値が残り、`particles.spec` の「バッファの粒子は常に有限で境界の内側、reset 後は spawn と 1e-4 以内」を満たせない。(2) spawn は slot の番号で決める（spawn カーネルが slot を先に取る。rejects する module とは組めない）。(3) G2a で積分 `p += v * dt` を post の先頭に置いたので、加速度の module は `p0 = p - v * dt` で step 前の位置に戻して `acceleration()` を呼び、`p += dv * dt` を足す（stage 1 の `v += a * dt; p += v * dt` と同じ式）。in-place の再 spawn は積分の前に置く。落選: エフェクトに積分の順を選ぶ欄を足す（schema が増える）、kill + 次の step で補充（上の (1)）。
- 2026-12-22 (G2a-2): module ファイルの関数 id は `vfxModule.<ファイル名>`（SDF の `sdf.<名前>` と同じく、ファイルが関数の識別子。project.json の functionFiles には入れない）。落選: `vfx.<effect>.<module>`（同じファイルを複数のエフェクトが挙げると関数が重なる）。slot は `vfx.customModule`（feature の `vfx.module.<Module>` と取り違えないため `vfx.module` は使わない）。古いプロジェクトの `vfx-<lane>/update.glsl` は自動で移さず、`loadLaneSources` が Console に移し方を出す。採用理由: 旧 `update()` は加速度を返す形で、移すにはエフェクトファイルの update スタックを書き換える必要があり、ユーザーのエフェクトを黙って変えることになる。落選: 自動移行（エフェクトファイルの書き換えを伴う）。module ファイルの名前変更は、それを挙げるエフェクトファイルを main が書き換える（保存済みシーンと同じ二段階）。`vfx/` の外へ動く名前変更（`vfx` フォルダの名前変更を含む）は拒否する。VFX HUD のレーン行は関数を持たない（`functionId: null`。module のエラーはエディターと Console に出る）。
- 2026-12-22 (G2b): 式は専用のエントリを足さず、G0c の `compileVfxModule` に 1 行の module ファイル（`out float value` の local を書く）として渡す。Rust 側は変えない。式の中の `particle.age01` などは TS で GLSL に置き換えてからコンパイルし、置き換えの表で列を式の元の文字位置に戻す。対象は initialize / update の float / int の param（render の param は頂点シェーダーにあり呼び出しの引数ではないため、bool / enum は値の意味が数でないため）。落選: 式の param の slot を外す（数と式を切り替えるたびに他の param の slot がずれ、live param の id と値の対応が崩れる）。

## 進捗

- 2026-12-21: 下書き r1 → Fable のレビュー → r2 → ユーザーの回答 → 0043 と本計画。
- 2026-12-21: G-S1 済み。spike のコードは `vfx_module_spike.rs`、`packages/vfx/src/spike/`、`host/vfx-module-probe.ts`、`e2e/gs1-custom-module.spec.ts`（アプリの経路には入っていない）。
- 2026-12-21: G-S2 済み。spike のコードは `createLaneGpuAsync` / `takeOverLaneGpu`（`packages/vfx/src/gpu/lane-gpu.ts`）、`packages/vfx/src/spike/gs2-lane-swap.ts`、`host/vfx-lane-swap-probe.ts`、`e2e/gs2-lane-swap.spec.ts`（アプリの経路には入っていない）。
- 2026-12-21: VFX スライスのタスク G0a-G3（受け入れ条件・入口・依存・並列の波・spike の片付け）と未決 Q-G1 / Q-G2 を書いた。マテリアル・ポストは仮の行。
- 2026-12-21: G0a 済み。doc-ops / doc-history を `packages/doc-ops`（`@render-riff/doc-ops`）へ移した。`packages/timeline` は `index.ts` で再 export し、内部の import も新しいパッケージを指す。`RUNTIME_ALLOWLIST` に追加（doc-ops は依存なし、timeline は scene と doc-ops）。
- 2026-12-22 G1a merged. Orchestrator decisions: (1) the lit (Voxels, deferred) lane gets its own edit-to-swap limit of 300 ms at 1M particles (measured median 190 ms; 200 ms flakes under load), asserted from G1b on; (2) params carry by swapping the schema of the lane's one ParamSet in place (reschemaParamSet), not a new set under the same namespace, so holders of the set keep writing to the live one. Note: the first rebuild after launch is slower (4096: 66-100 ms before warm-up); the e2e warms up once.
- 2026-12-22 G1c merged. vfx.* is answered by the output window (effect docs live in stage3/vfx/vfx-docs.ts); undoVfxDoc exists as a function, no API method yet. Open for G3 (orchestrator decides at G3 design, or asks the user if it changes the UI): move the effect docs to the editor, or drive the output side with vfx.undo / redo API methods.
- 2026-12-22 G2a split (first implementer ran out of turns, work uncommitted in the g2a worktree). Orchestrator decisions: (1) the editor-function part (module-file editor functions replacing the update.glsl function: function-files, rename refs, project import, features slot `lane.update`, functions.spec rewrite) becomes G2a-2; G2a keeps the app working with the smallest stopgap. (2) No `Integrate` module in the stacks: position / velocity integration stays implicit in the kernel at the point the removed update kernel ran, so a user removing or reordering modules cannot freeze particles and behaviour and the R416 reseed timing stay unchanged.
- 2026-12-22 G-R2: review-G-spec の 3-6 を直した。G1d の残り（エディターの MIDI 行と HUD のエラーがレーンのエフェクトに従う）、G2c の行を実態に合わせた（1M の +5% は tech-debt に未証明として残す）、dock の panel ごとの error boundary（`shell/app-panels.tsx` の `guardedPanel`）、New custom module… が拒否されたときに作ったファイルをゴミ箱へ戻す、Inspector の Effect 行が一覧の無い理由を出す。
