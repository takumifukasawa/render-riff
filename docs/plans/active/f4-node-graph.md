# F4 Node graph → effect stacks（段階 5、E4）

状態: 設計済み（2026-12-21、decision [0043](../../decisions/0043-f4-effect-stacks.md)。下書き r1 → Fable のレビュー → r2 → ユーザーの回答）。G-S1 済み（2026-12-21、(c) を採用、0043「G-S1 result」）。G-S2 済み（2026-12-21、レーン全体の非同期の作り直しと revision での差し替え、0043「G-S2 result」）。次は G0 以降の受け入れ条件とタスクを書く。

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

順番は VFX → マテリアル → ポスト（0043 #14）。G-S1 / G-S2 の結果で G0 以降の中身が変わるので、spike の後に各スライスの受け入れ条件とタスクを書く。

| slice | 内容 | 受け入れ条件の骨子 |
|---|---|---|
| G-S1 | spike: カスタム GLSL module の実現方法（a 別カーネル / b カーネル全体を GLSL で Naga / c 関数単位の変換）| 組み込み 2 つの間にカスタム module を 1 つ挟んで動く。コンパイル時間を測る。Trails / Field の atomics を通せるか。結果を 0043 に追記（組み込みブロックの言語も）。**済み（2026-12-21）: (c) を採用。naga の GLSL は atomics を通さないので (b) は不可。(a) は module 1 つで 1M 粒子あたり GPU +0.75 ms。組み込みは 20 個とも WGSL のまま** |
| G-S2 | spike: レーン全体の非同期の作り直し | 出力を止めずに差し替える（フレーム時間の山を測る）。失敗時に前のレーンが残る。param の引き継ぎ。**済み（2026-12-21）: `create*PipelineAsync` でレーン全体を作り、revision でフレームの境目に差し替える。1M 粒子でフレーム時間の山は定常の揺れの中（メインスレッドは差し替えのフレームで 0.9 ms、同期で作ると 15.3 ms）。編集から差し替えまで 25 ms（4096）/ 81 ms（1M）。失敗時は前のレーンが残る。粒子プールの引き継ぎと param の引き継ぎも GPU で確認。Trails は未対応（0043「G-S2 result」）** |
| G0a | doc-ops / doc-history を共通パッケージへ | timeline の既存テストがそのまま通る |
| G0b | スタック形式: emitter の分離、`particle.*` / `local.*`、reads / writes（宣言と本体のずれを検出するテスト）、param の doc / unit / 制約、組み込み 4 つをファイルへ、0030 C8 の改訂 | 4 エフェクトの見た目が変わらない（既存 e2e）。検証エラーに module id |
| G0c | シーンの参照の移行: `particles` がファイルを参照、エンティティごとのプール（instancing）、param id のエンティティ基準化と MIDI / timeline の割り当ての移行、free-particles を emitter モードへ | 段階 1 の e2e が通る。既存シーンと割り当てが移行後も同じに動く |
| G1 | ファイル変更で作り直す、`vfx.list / get / create / apply / check / blocks` | AI がファイルなしで新しいエフェクトを作れる（MCP で確認）。宙に浮いた割り当てを警告で返す |
| G2 | param の式（`bind` / `expr`）、カスタム module（`update.glsl` を置き換え） | エラー位置が module のファイルと行で返る |
| G3 | スタックの UI（param と式、オン/オフ、追加・削除・並べ替え、コードタブ） | undo が 1 操作 1 step |
| G4a / G4b | マテリアル: ファイル、メッシュからの参照、param / テクスチャ | 2 つのメッシュが別のマテリアルで描ける |
| G5 | ポスト: 挿入点 + priority のパスのファイル、コードからの拡張口、F3 での表示 | ファイルを足すだけでパスが増える |
| G6 | ノードのキャンバス | G3 の試用後に要るかを決める |

## 決定ログ

- 2026-12-21: G-S2 の結果、レーンの作り直しは「`create*PipelineAsync` でレーン全体を別に作り、`RevisionSlot<LaneGpu>` でフレームの境目に差し替え、粒子プールは差し替えの時点で引き継ぐ」に決めた。同期の `createLaneGpu` はメインスレッドを 15 ms 止めるので G1 では使わない。数値と G1 の残りは 0043「G-S2 result」。
- 2026-12-21: G-S1 の結果、カスタム module は (c)（module 単位で GLSL → WGSL の関数にして WGSL のカーネルに差し込む）に決めた。組み込みブロックは 20 個とも WGSL のまま。数値と落選理由は 0043「G-S1 result」。
- 2026-12-21: 設計を 0043 で採用（ユーザーの回答: 範囲は VFX + マテリアル + ポストの挿入点、順序は任意 → VFX から、エンティティごとのプール、すぐ作り直す、人はスタックを全部編集、F4 は WebGPU だけ、free-particles は emitter モードへ。ポスト / レンダーグラフは UE5 を調べて挿入点 + priority に決めた）。

## 進捗

- 2026-12-21: 下書き r1 → Fable のレビュー → r2 → ユーザーの回答 → 0043 と本計画。
- 2026-12-21: G-S1 済み。spike のコードは `vfx_module_spike.rs`、`packages/vfx/src/spike/`、`host/vfx-module-probe.ts`、`e2e/gs1-custom-module.spec.ts`（アプリの経路には入っていない）。
- 2026-12-21: G-S2 済み。spike のコードは `createLaneGpuAsync` / `takeOverLaneGpu`（`packages/vfx/src/gpu/lane-gpu.ts`）、`packages/vfx/src/spike/gs2-lane-swap.ts`、`host/vfx-lane-swap-probe.ts`、`e2e/gs2-lane-swap.spec.ts`（アプリの経路には入っていない）。
