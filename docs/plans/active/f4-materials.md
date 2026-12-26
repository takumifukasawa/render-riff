# F4 マテリアル（G4a / G4b）の計画

状態: M1a〜M3 は実装済み（[f4-m3-materials.md](f4-m3-materials.md)）、試用待ち。M4 は 2026-12-26 に完了、試用待ち（[f4-m4-materials.md](../completed/f4-m4-materials.md)）。
元になる決定: [0043](../../decisions/0043-f4-effect-stacks.md) #10、[f4-node-graph.md](f4-node-graph.md) の P8。

## 目的

コードを書かずに質感の違うメッシュを並べられ、必要なら GLSL で独自の質感を書ける。値はファイル、AI API、Inspector、timeline のどれからでも変えられる。

## ユーザーの了承済み（2026-12-23）

1. GLSL が param を宣言し、`.material.json` が値を持ち、entity が上書きする。
2. color / roughness / metallic / emissive を持つ組み込みのマテリアルを 1 つ用意する。
3. `scene.surface`（全メッシュ共通のスロット）はマテリアル 1 つに移行して廃止する。
4. 最初はメッシュだけ。SDF は次、VFX の Voxels は後。
5. sphere / plane を同じ slice に入れる。glTF は別の slice。

対象外: 透明、頂点の変形、glTF、ノードのキャンバス。テクスチャは M4。

## 現状（2026-12-23 にコードで確認）

- `mesh` の data は `color` だけ、kind は `cube` だけ（`packages/scene/src/core.ts:125`）。
- 描画は pipeline 1 つ、instanced draw 1 回。instance は 80 B（行列 + 線形の色）で、scene の revision が変わると全部詰め直す（`apps/desktop/src/renderer/src/stage3/scene/mesh-pass.ts`、`mesh-instances.ts`）。
- 影は同じ頂点を深度だけで描く（`mesh-pass.ts` の `drawShadowMeshPass`）。影の範囲は単位立方体の箱から求める（`mesh-instances.ts` の `meshInstanceBounds`）。
- cube の形に依存する所はほかに: 選択の縁取り（`stage3/view/selection-outline.ts` の `OUTLINE_MASK_WGSL`）、ワイヤ表示（`stage3/view/mode-pass.ts` の `cubeWireIndices`、36 頂点が前提。SDF の proxy の箱も同じ instance の並びを使う）、picking と選択の箱（`scene-view/gizmo-target.ts` の `boundsOf`、`gizmo-math.ts` の `rayBoxT` / `boxCorners`）、影の e2e の CPU 参照（`shadow-fit.ts` の `shadowedByBoxes`）。
- cube の頂点の表は既に 3 つある: `stage3/background/cube.ts`、`packages/vfx/src/mesh.ts` の `MESHES`、`sdf.ts` の `sdfProxyCubeVertices`。
- kind の切り替え（`packages/scene/src/registry.ts` の `switchedKindData`）は、両方の kind の default に有るキーだけを残す。省略可のキーは消える。
- `surface()` のテンプレートは `crates/shader-compiler/src/fragment_template.rs` の `surface_prelude`。既定は roughness 0.5 / metallic 0 / emissive 0。`rrParam(i)` は 16 個の枠があるが、メッシュでは空を渡している（`prepareMeshPass` の `params: []`）。
- SDF は map ファイルの中の `surface()` を raymarch の fragment に組み込む（同ファイルの SDF テンプレート）。object ごとの record は storage buffer（`packages/render-graph/src/standard/sdf.ts`）。
- 1 ファイル = 1 スロットの非同期の作成、差し替え、失敗の分離、device lost の後の再試行、ファイル数の上限は `apps/desktop/src/renderer/src/host/sdf-maps.ts` に既にある。
- script / timeline の書き込みは override patch を通る（`packages/scene/src/override.ts`）。authored に無いキーは、最上位なら数値 / 真偽 / 文字列 / 数値配列を書ける。入れ子は親が authored に無いと拒まれるので、`params` の無いメッシュの `params.roughness` は今は書けない。VFX の `params` / `throttle` への書き込みは live param に誘導して拒む（`vfxOverrideWriteProblem`）。
- timeline の tuple の curve は要素数を authored の配列長から取る（`packages/timeline/src/bind.ts`）。authored に無いと 1 になる。
- web player のファイルの一覧は `apps/desktop/src/shared/export/manifest.ts` がシーンの component から集める。`shaders.json` は出力が実際に送ったコンパイル要求から作る（f6-export.md の F6-3）。

## 設計

### D1 ファイル

`materials/<name>.material.json`（id = ファイル名）:

```json
{
  "version": 1,
  "id": "stripes",
  "shader": "stripes.glsl",
  "values": {"color": [1, 0.4, 0.1], "roughness": 0.2, "metallic": 0, "emissive": [0, 0, 0], "width": 0.1}
}
```

`shader` は省略できる（省略 = 組み込みの質感だけ）。1 つの GLSL を複数のマテリアルから使える。`values` に無い param は宣言の既定値になる。

`materials/<name>.glsl`:

```glsl
/* rr-material
{"doc": "World-space stripes.",
 "params": {"width": {"type": "float", "default": 0.1, "unit": "m", "doc": "Stripe width.", "min": 0.001}}}
*/
Surface surface(Surface s, float width) {
    s.albedo *= step(0.5, fract(vWorldPos.y / width));
    return s;
}
```

- 宣言の書式は `rr-module` の `params` と同じ。`reads` / `writes` は無い。宣言の無いファイルは param 0 個として読むので、今の `surface.glsl` はそのまま通る。
- 組み込みの 4 つ（`color` / `roughness` / `metallic` / `emissive`）は全マテリアルが持ち、`surface()` に入る `s` の初期値になる。宣言で同じ名前は使えない。

### D2 メッシュからの参照と値の優先順

- `mesh.data.material`: マテリアルの id。省略できる。
- 省略時は `materials/default.material.json` が有ればそれ、無ければ組み込みの既定値。
- `mesh.data.params: {"<param>": 値}`: entity の上書き。
- 優先順: GLSL の宣言の既定 < `.material.json` の `values` < entity の上書き < script / timeline / MIDI。
- 合わない上書き（無い param、型違い）は 1 件だけ捨てて Console に 1 回警告し、データは消さない（VFX と同じ）。
- 値の検査: scene パッケージはマテリアルの宣言を知らないので値の形だけを見る。宣言との照合は instance を詰める側でする。
- `mesh.data.color` は省略できる上書きとして残す（Q-M1 (a)）。`validate` で省略を許し、`defaultData` から `color` を外して `DEFAULT_CUBE_COLOR` を組み込みの既定の色にする（外さないと新しいメッシュが必ずマテリアルの色を上書きする）。`packLayer`、Inspector、timeline の base の値と要素数は、マテリアルまで見た値を使う。

### D3 GPU

- マテリアルの GLSL ごとに pipeline を 1 つ作る。値だけが違うマテリアルは pipeline を共有する。
- スロットの作りは `sdf-maps.ts` を一般化して使う（写しを作らない）。function id は `material.<name>`。
- param は instance ごとの storage buffer（固定長: 組み込み 4 つ + ユーザーの 16 float）に入れ、頂点シェーダーから instance の番号を flat で渡して fragment で読む。SDF の pass が同じ作り（`sdf.ts` の `instance_index` と `SdfObject`）。`vColor` は既存の GLSL が読むので残す。上限を超えた宣言は数つきのエラーにする。
- draw は（形状、pipeline）で分ける。instance をその順に並べ、`firstInstance` で範囲を描く。形状が先なので、影とワイヤは形状ごとに 1 回で描ける。
- 詰め直しの条件は scene の revision とマテリアルの値の revision。値だけの変更では pipeline を作り直さない。
- pipeline は `createRenderPipelineAsync` で作り、フレームの境目で差し替える。失敗したら前の pipeline を残し、一度も成功していなければ組み込みで描く。panic bypass は全部を組み込みで描く（entity の値は使う）。

**シェーダーとの取り決め**（M1b と M2a が別々に進むため、2026-12-24 に固定）:

- group 0 = Camera、group 1 = Frame（どちらも今のまま）、group 2 binding 0 = `readonly` の storage buffer。instance ごとに 112 B の `MeshMaterial`: `vec4 color`（線形、w = 1）、`vec4 emissive`（線形、w = 0）、`vec4 rm`（x = roughness、y = metallic）、`vec4 user[4]`。
- 頂点シェーダーは今の location 0〜5 に加えて location 6 に `flat uint`（instance の番号）を渡す。`vColor`（location 2）には `color` と同じ値を入れる。
- ユーザーの param は宣言の順に `user` の 16 float へ隙間なく詰める（vecN は N 個。整列のための空きは作らない）。`int` / `bool` は float で入れて読む側で変換する。合計が 16 を超えたら個数つきのエラーにする。
- テンプレートの名前は `fragmentMaterial`、fragment id は `material.<name>`。今の `fragmentSurface` は M2c まで残す。

### D4 形状

`cube` / `sphere` / `plane`。どれも単位立方体（-0.5..0.5）に収め、今の影の範囲の計算をそのまま使う。sphere は UV sphere、plane は XZ 平面で法線 +Y、裏面も描く（今の mesh pass は cull なし）。頂点は position + normal + uv（uv は M4 のテクスチャ用）。形状の表は `packages/gpu-pass` に置き（vfx、render-graph、app が依存している）、今ある cube の頂点の表はそこから作る（4 つ目の cube を作らない）。VFX の `OutputMesh.mesh` の選択肢は cube のまま変えない。picking は形状ごとに変える（plane は薄い箱、sphere は球）。plane を単位の箱で判定すると、床の上の低い物を選べなくなるため。

### D5 `scene.surface` の移行

プロジェクトを開いたとき、`scene.surface` のファイル（`settings.functionFiles` を先に引く）の中身が、コメントと空白を除いて既定の文と違い、`default.material.json` が無ければ、そのファイルを `shader` にした `default.material.json` を作る。参照の無いメッシュは全部これを使うので、見た目は変わらない。中身が既定のままなら何も作らない。コメントを除くのは、同梱の `sketches/materials/surface.glsl` が今の既定の文とコメントだけ違うため。見るのはディスクのファイルだけで、last-good は見ない。移行の後 `functionFiles` の `scene.surface` の行を消す。作ったファイルは普通のマテリアルで、編集も削除もできる（消すと組み込みに戻る）。

その後 `scene.surface` のスロットと関数の登録を消す（`slots.ts`、`function-files.ts`、`user-passes.ts`、`frame-capture.ts` の Frame debugger の対応、`engine-service.ts`）。

### D6 AI API と UI

- `material.list / get / create / apply / check`。`check` は出力に触れない。形と revision の返し方は `vfx.*` に合わせる。param の一覧は `get` が返す。
- 編集の土台は `packages/doc-ops`。`vfx-docs.ts` から文書 1 種類に依らない部分を共通にするかは M2 の最初に決める（写しを作らない）。
- Inspector の Mesh セクション: Shape、Material の選択、param の行。上書きした行には VFX と同じ印を付け、戻す操作を置く。
- マテリアルのファイルの値の編集（M3）: Project パネルでファイルを選ぶと Inspector に出す（Q-M2 (a)）。

### D7 web player への書き出し

- `manifest.ts` が `material` → `.material.json` → `shader` の 2 段を集める。`material` の無いメッシュが有れば `default.material.json` も入れる。
- 参照されたマテリアルは SDF と同じく自動で読み込んでコンパイルする。そうすれば `shaders.json` に載る。
- player は最初のコンパイルが終わるまで開始画面で待つ（開始直後に質感が変わって見えるのを防ぐ）。
- 0030 の feature id と `packages/features/src/coverage.ts` にマテリアルを足す。

## slice とタスク

M1b 以降の入口は、着手する前に埋める。

| id | 内容 | 受け入れ条件の骨子 | 依存 |
|---|---|---|---|
| M1a | **済み（2026-12-24）。** 形状の表と sphere / plane（scene の kind、追加メニュー、mesh pass、影、縁取り、ワイヤ） | cube の描画結果が変わらない。3 形状の影・縁取り・ワイヤが形に合う。床の plane の上の低い物を選べる。Shape を変えても色と `enabled` が残る（`switchedKindData` を直す） | なし |
| M1b | **済み（2026-12-24）。** 組み込みのマテリアルの値を entity が持つ（D2 の上書き、D3 の param の buffer）。Inspector の行 | roughness / metallic / emissive が違う 3 つが別々に描かれる。保存して開き直しても、Shape を変えても同じ。panic bypass でも値が効く。`color` の無いメッシュが黒にならない。1000 個で値を毎フレーム変えたときのフレーム時間を記録する | M1a |
| M1c | **済み（2026-12-24）。** script / timeline から上書きの無い param を書ける（`params` が無ければ空の group として扱う） | `params` の無いメッシュで timeline と script から roughness が動き、Stop で authored に戻る。`color` の無いメッシュの color track が 3 要素で動く | M1b |
| M2a | **済み（2026-12-24）。** コンパイラ: `rr-material` の宣言、param の引数、行の対応 | 宣言の誤りがファイルの行つきで返る。宣言なしの既存ファイルが通る | なし |
| M2b | **済み（2026-12-24）。** マテリアルのファイル、参照、pipeline の作成と差し替え | GLSL の違う 2 つが同時に描かれる。コンパイル失敗で前の表示が残る。device lost の後に戻る。値だけの変更で pipeline を作り直さない。ファイル数の上限を超えたら診断が 1 件出る | M1b、M2a |
| M2b-3 | **済み（2026-12-24）。** 値を保存していない mesh の基準値を、使っているマテリアルから取る（timeline、script、Inspector）。Inspector でマテリアルを選ぶ行と、宣言した param の行。`+ Track` と Keep after Stop の対応 | ファイルの値を持つマテリアルの mesh で、1 チャンネルだけキーを打っても残りはファイルの値のまま。Stop でファイルの値に戻る。Inspector でマテリアルを変えると絵が変わる | M1c、M2b |
| M2c | **済み（2026-12-24）。** マテリアルの GLSL を Code タブで編集する。`scene.surface` の移行と廃止 | 編集済みの `surface.glsl` を持つプロジェクトの見た目が開いた前後で同じ（`functionFiles` で改名済みの場合も）。同梱サンプルでは `default.material.json` が作られない | M2b |
| M2d | **済み（2026-12-24）。** `material.*` の API、rename / delete の参照 | API だけでマテリアルを作ってメッシュに付けられる。改名してもシーンの参照が切れない | M2b |
| M2e | **済み（2026-12-24）。** web player への書き出し（D7） | 書き出した player で同じに見える | M2c |
| M2F / F4R | **済み（2026-12-24）。** 最終レビューの前の修正と、最終レビューの指摘（高 1、中 3、低 11）の修正 | 決定ログの M2F と F4R の行 | M2e |
| M3 | **実装済み（2026-12-25）。** マテリアルのファイルの編集 UI、MIDI の割り当て | [f4-m3-materials.md](f4-m3-materials.md) | M2 |
| M4 | SDF への適用、テクスチャ（G4b）、改名と作成 | [f4-m4-materials.md](../completed/f4-m4-materials.md) | M3 |

### M1a の入口

- kind と追加メニュー: `packages/scene/src/core.ts` の `registerComponentType` の `mesh` と `registerAddPreset` の `cube`。kind の切り替え: `packages/scene/src/registry.ts` の `switchedKindData`。
- 頂点の表: `packages/vfx/src/mesh.ts` の `buildCube`、`apps/desktop/src/renderer/src/stage3/background/cube.ts`、`packages/render-graph/src/standard/sdf.ts` の `sdfProxyCubeVertices`。
- 描画と影: `apps/desktop/src/renderer/src/stage3/scene/mesh-pass.ts`、`mesh-instances.ts`。縁取り: `stage3/view/selection-outline.ts`。ワイヤ: `stage3/view/mode-pass.ts`。
- picking: `apps/desktop/src/renderer/src/scene-view/gizmo-target.ts` の `boundsOf`、`gizmo-math.ts` の `rayBoxT` / `pickEntity`。
- e2e: `scene-render.spec.ts`、`shadow.spec.ts`、`viewmodes.spec.ts`、`scene-outline-engine.spec.ts`、`scene-gizmo.spec.ts`。

M1a ではシェーダーの材質（`MESH_FRAGMENT_WGSL`、`surface()`）と、`color` が必須であることは変えない。

### M1b の入口

- データ: `packages/scene/src/types.ts` の `MeshData`、`core.ts` の `mesh` の `validate` / `defaultData`、`DEFAULT_CUBE_COLOR`。
- 詰める側と描画: `apps/desktop/src/renderer/src/stage3/scene/mesh-instances.ts` の `packLayer`、`mesh-pass.ts` の `MESH_VERTEX_WGSL` / `MESH_FRAGMENT_WGSL` / `meshShared`。`MESH_VERTEX_WGSL` を共有する `stage3/view/mode-pass.ts`。手本は `packages/render-graph/src/standard/sdf.ts` の object の record。
- Inspector: `apps/desktop/src/renderer/src/inspector/EntityRows.tsx` の `registerComponentSection` の `mesh`。上書きの印と戻す操作の手本は `ParticlesOverrideRows.tsx`、色の行は `vfx-stack/ColorParam.tsx`。
- 一緒に直す: 負の scale の法線（頂点側の `det < 0` と fragment 側の `front_facing` で二重に反転している疑い。再現テストから）、sphere / plane のアイコン（`apps/desktop/src/renderer/src/hierarchy/actor-icon-shapes.ts`）。

### M2b の入口

M2b は 2 つに分け、どちらも済み（2026-12-24）。M2b-1: ファイル形式、値の検査と計算、詰め込み（`packages/scene/src/material-*.ts`、GPU なし）。M2b-2: 読み込み、pipeline、描画（`host/file-slots.ts`、`host/material-files.ts`、`mesh-instances.ts`、`mesh-pass.ts`）。以下は M2b-2 の着手時の入口。

- ファイル単位の pipeline: `apps/desktop/src/renderer/src/host/sdf-maps.ts` を一般化して使う（読み込み、last-good、再試行、上限、改名での解放）。入口は `host/engine-service.ts` の `createSdfMaps` / `syncSdfMaps` / `applySdfMaps`、`functions/function-table.ts`、`shared/function-files.ts`、`host/frame-capture.ts`。
- 宣言: compile の結果の `material`（doc と params の offset / size）を renderer まで渡す。同じ宣言を `resolveMaterialValues` / `resolveMeshMaterial` / `packMaterialParams` に渡す（シェーダーが無い = 引数なし、まだ parse していない = `null`）。
- 上限: `MAX_MATERIAL_FILES`（16）は `default` を数えないので、pipeline の枠は 17 要る。
- ファイルの監視: `apps/desktop/src/main/sketch-watch-limits.ts` のフォルダごと 16 ファイルの上限から `materials/` を外す。
- M2a の `fragmentMaterial` テンプレートは実際の WebGPU pipeline でまだ動かしていない。M2b-2 の e2e で確かめる。
- CHANGELOG の `mesh.material` の行は、描画に使われる M2b-2 で書く。
- `apps/desktop/e2e/design-ref.spec.ts` は変えた spec だけの検査では選ばれない。Inspector の行を変えるタスクは、マージ前にこの spec も回す。

## リスク

- draw が 1 回から（pipeline × 形状）回に増える。普通の数（10 種類程度）なら問題ない見込みだが、未計測。
- 値を毎フレーム動かすと revision が変わり、全 instance を詰め直す。M1b で測り、必要なら param の buffer だけを更新する。
- `scene.surface` を使う e2e（`lighting.spec.ts`、`frame-debugger.spec.ts`、`functions.spec.ts`）は M2c で書き換えが要る。
- 大きい plane を置くと影の範囲が広がり、小さいシーンで影の解像度が下がる可能性がある（未計測）。plane の範囲を薄く計算して抑える。

## 回答済みの質問（ユーザー 2026-12-24、3 つとも推奨の (a)）

- **Q-M1** 今の `mesh.color`: (a) 省略できる上書きとしてそのまま残す（有れば `color` の上書き、無ければマテリアルの色。シーンも timeline も書き換え不要）/ (b) `params.color` に移す（形は揃うが、シーンと timeline の参照の移行が要る）。推奨 (a)。
- **Q-M2** マテリアルのファイルの値を編集する場所: (a) Project パネルでファイルを選ぶと Inspector に出る（Unity 型）/ (b) VFX タブと並ぶ専用パネル。推奨 (a)。M3 まで決めなくてよい。

- **Q-M3** マテリアルのファイルの値（それを使う全メッシュに効く）を MIDI / timeline で動かすか: (a) M3 で live param `material.<id>.<param>` として出す / (b) entity ごとの値だけにする。推奨 (a)。MIDI は live param しか動かせないので、(b) だと MIDI から質感を変えられない。

## 決定ログ

- 2026-12-23: 上の「了承済み」5 点をユーザーが了承。下書き r1。
- 2026-12-23: Fable のレビューを反映して r2。直した主な点: override の現状の記述、`color` の省略で壊れる所、kind の切り替えで値が消える件、移行の誤判定、picking、`sdf-maps.ts` の一般化、書き出し（D7、M2e）。
- 2026-12-24: ユーザーが Q-M1〜Q-M3 に推奨の (a) で回答し、計画を確定した。M1a を開始。
- 2026-12-24: M2a（e7a693f4）と M1a を `stage4` に取り込んだ。残り: `packages/vfx/src/mesh.ts` の cube を `gpu-pass` の表から作る（別セッションが `packages/vfx` を触っているため後回し）。M1b を開始。
- 2026-12-24: M1b（4c4ac202）と M2b-1（8e5aebf3）を `stage4` に取り込んだ。M1a で漏れていた `design-ref` の基準画像（`screen-details-mesh`）は M1b で更新した。M1c は最後の検査中。M2b-2 は別セッションの VX1c が `stage4` に入った後に始める（どちらも `host/engine-service.ts` を変えるため）。
- 2026-12-24: M2b-2（30a2208f）、M1c（a8b3026d）、M2c（c137a2a3）を `stage4` に取り込んだ。M2e と M2b-3 を並列で開始（触るファイルがほぼ重ならないため）。M2d はその後。
- 2026-12-24: M2c の決定。移行したプロジェクトの `project.json` に `settings.surfaceMigrated` を書く（無いと、`default.material.json` を消しても次の起動でまた作られる）。`materials/` に `*.material.json` が 1 つでもあれば移行しない（`surface.glsl` を別のマテリアルのシェーダーとして編集したとき、全メッシュの見た目が変わるのを防ぐ）。
- 残り: `fragmentSurface` テンプレート（`crates/**`、`packages/shader-compiler-wasm`）はアプリから使われなくなった。別に消す。
- 残り: `timeline.spec.ts` の C4（音の開始時刻）が M1c の検査の外で 2 回落ちた。`stage4` を取り込んだ後は 3 回とも通過。原因は未特定。
- 2026-12-24: M2e（74bc3195）を `stage4` に取り込んだ。player は開始のクリックの後、`export.ready` が揃うまで（最大 10 秒）開始画面を "loading" のまま残してから再生する（組み込みの質感で描かれるコマを見せないため）。M2d は、同じ構造の `post.*` の API（G5 P4）のマージ後に、その共通部分を使って作る。
- 残り: Safari で、この待ちの後に timeline の音が鳴るかは未確認。script だけが実行時に名指しするマテリアルは書き出されない（SDF map と同じ）。
- 2026-12-24: M2b-3（24432439）を `stage4` に取り込んだ。int の param は、timeline の値を最も近い整数に丸める（マテリアルは小数を受け付けず、キーの間でファイルの値に戻ってしまうため）。bool の param には数値のカーブを使えない。
- 2026-12-24: Keep after Stop は、timeline だけが動かしている値には効かないまま残した（Stop が受け取るのは script と Play 中の編集の値だけで、マテリアル以外の項目も同じ）。
- 残り: アプリ自身が作った `.material.json` は、マテリアルが次に読まれるまで Inspector の Material の選択肢に出ない（フォルダの監視がアプリ自身の保存を除くため）。M2d で `material.create` を足すときに直す。
- 2026-12-24: M2d（d0e54f95）を `stage4` に取り込んだ。文書の履歴・保存・改名の追従は `post.*` と共通（`api/output/folder-docs.ts`、`shader-docs.ts`、`shared/project-doc-folders.ts`）。
- 2026-12-24: `default` から / への改名は断らず、マテリアルを名指ししない mesh があるときだけ実行前に確認する（断ると「このマテリアルを既定にする」操作ができなくなるため）。
- 残り（最終レビューの前に直す。G5 のレビューの指摘のマテリアル側）: 使われなくなった GLSL の診断がファイルを消した後も残る / `materials/` の New Shader が SDF の雛形を書く / 使えない名前の `.material.json` が黙って無視される。
- 残り（最終レビューで見る）: 使用中のマテリアルを改名した直後の数フレーム、組み込みの見た目になる可能性（未計測）。
- 2026-12-24: 最終レビュー前の修正（M2F、5585c8e6）を取り込んだ。改名や切り替えの直後に組み込みの見た目へ戻る問題は実際に起きていた。新しいマテリアルの読み込みとコンパイルが終わるまで、mesh は前のマテリアルと、そのときの `color` / `params` で描く。その間、timeline や script による `color` / `params` の変化は絵に出ない（同じ名前の param を前のシェーダーに渡さないため）。位置と形は追従する。残り 2 件（使えない名前の知らせ、New Shader の雛形）も直した。消した GLSL の診断は G5R（56d9c4b7）で直った。
- 2026-12-24: 最終レビューの指摘を直した（F4R）。決めたこと: (1) 値域の外へ出た script / timeline の値は、読み込みではなく合成のときに一番近い限界で止める。`int` への小数も丸める。(2) 移行の対象が無いプロジェクトにも `settings.surfaceMigrated` を書き、新しいプロジェクトは最初から持つ（後から書いた `surface.glsl` を既定の見た目として取り込まないため）。(3) シーンを切り替えたら、前のシーンの見た目は残さない。(4) 適用して保存していない GLSL は、ファイルを改名しても新しい名前で動き続ける。SDF map、`materials/`、`post/` で共通（`host/file-slot-rename.ts`、要求は `function.rename`）。(5) timeline の bind は、マテリアルの宣言が変わったときだけやり直す（値だけの変更ではしない）。
- 残り: `surface()` の `rrMidi(i)` / `rrAudio(i)` は常に 0（mesh の描画に入力を渡していない）。説明文は 0 と書いた。渡すかは M3 で決める。
- 2026-12-24: F4R を `stage4` に取り込んだ（e337c50e）。検査: 修正の前の `--full`（69d693e2）は pass=24 fail=1。落ちたのは映像の向きのテスト T315 だけで、単独では 3/3 回通った（tech-debt 2026-12-24）。修正の後は `--since 69d693e2` が pass=21 fail=0 skipped=4。修正の後の `--full` は回していない。
- 計測（F4R、1 回だけ、load average 7.5〜9.5）: 1000 個の cube の色を script で毎フレーム変え、マテリアル 16 個を使っても 120 fps。フレーム間隔の p95 は 9.9 ms、色を変えないときは 9.1 ms。GPU の完了までの時間は p50 で約 2.2 ms 増える。
- 未確認: 実機の GPU での device lost の後の復帰（偽の device を使うテストだけ）、Safari で開始の待ちの後に timeline の音が鳴るか。
