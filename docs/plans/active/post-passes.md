# G5 ユーザーのポストパス（`post/*.post.json`）

状態: 設計確定（2026-12-24、下書き → レビュー → ユーザーの回答）。P1、P1b、P2、P3a、P3、P4、P7 は済み（最初のバージョンの実装はそろった）。最終レビューの指摘も修正済み。次はユーザーの試用。関連: 決定 [0046](../../decisions/0046-user-post-passes.md)、[0043](../../decisions/0043-f4-effect-stacks.md) #1 / #9 / #12 / #14、[f4-node-graph.md](f4-node-graph.md) の P8 と G5 の行。

目的: プロジェクトの `post/` に GLSL と JSON を置くだけで、自作のポストパスを決まった 3 か所に足せるようにする。値は MIDI、timeline、API から動かす。

本文の Q1〜Q4 は「決めたこと」の項目を指す。行番号は 2026-12-24 のコードのもの。

## 決めたこと（2026-12-24、ユーザーは 4 つとも推奨案を採用）

- **Q1**: プロジェクトの `post/` の全ファイルを使う。シーンの volume からの上書き（P5）は試用の後に決める。
- **Q2**: `post.grade` と `post.fullpass` は両方残す。`post.grade` の移行（P6）は試用の後に決める。
- **Q3**: 最初のバージョンの UI は F3 の表示、function タブ、MIDI パネルまで。値の行はマテリアルの M3 と同じ部品で後から作る。
- **Q4**: 色以外の入力は `prev`（前フレームの自分の出力）だけ。depth / normal / velocity（P8b）は後で決める。

## 1. 現状（2026-12-24 にコードで確認）

パスの順（view ごと、queue `post`）。登録は `packages/render-graph/src/standard/post.ts:68-136` の `declarePost`、呼び出しは `apps/desktop/src/renderer/src/host/host-graph.ts:147`。

| 順 | パス | 読む → 書く | 値の範囲と色空間 | 場所 |
|---|---|---|---|---|
| 1 | `fullPass.scene`（`fullpass.mode = scene` のときだけ描く） | `scene` → `scene` | rgba16float、scene-linear Rec.709、1 を超える | `post.ts:84-94` |
| 2 | `bloom` | `scene` → `bloom` / `bloomCombine`（半分の解像度、8 mip） | HDR | `post.ts:95-103` |
| 3 | `tonemap`（bloom の加算もここ） | `scene` + `bloomCombine` → `tonemapped` | 出力は display-linear の 0..1、rgba16float | `post.ts:104-113` |
| 4 | `fullPass.post`（`mode = post`） | `tonemapped` → `tonemapped` | display-linear | `post.ts:114-124` |
| 5 | `grade`（CA → Recolor → LUT → Vignette → Blackout） | `tonemapped` → `gradeBuiltin` | display-linear | `standard/grade.ts:196-200` |
| 6 | `gradeUser`（`grade()` スロット。未適用なら copy） | `gradeBuiltin` → `graded` | display-linear、1 で clamp しない（`grade.ts:12`） | `grade.ts:245-251` |
| 7 | `post-fallback`（post のパスが失敗したか panic bypass のときだけ） | `scene` → `graded` | — | `host-graph.ts:148-156` |
| 8 | `encode` か `encode-fxaa`（queue `encode`、どちらか 1 つ） | `graded` → `encoded`（canvas の形式、sRGB OETF） | LDR、sRGB | `host-graph.ts:157-160` |
| 9 | queue `hud` のパス（別のファイルが足す）→ `present` | `encoded` → canvas | — | `present` の登録は `host-graph.ts:166-168` |

- **FXAA**: sRGB の encode と 1 つにまとめたパス。`aa.fxaa` が on で、view が post を回し、panic bypass でないときだけ `encode` の代わりに走る（`render-host.ts:964-981`）。
- **動的解像度（T419）**: view 全体に `activeScale`（0.5..1）がかかる（`render-host.ts:989`）。テクスチャの大きさは変えず、全パスが左上の active rect にだけ描く（`packages/render-graph/src/dyn-res.ts:1-6`）。ユーザーの fragment は Frame uniform の `rrSceneActive` で UV 0..1 を active rect に写す（`standard/fragment-contract.ts:15-19`）。
- **post を回す view**（4 つ。view ごとに描くので、ユーザーのパスの負荷は view の数だけかかる）:
  - 出力ウィンドウ `game`（`stage3/view/stage3-view.ts:435-436`）と Game view タブ `game-tab`（`stage3/view/game-tab-view.ts:186-187`）: 常に回す。動的解像度の対象。
  - Scene view `scene`: `post` の設定が on で、View Mode が画像を置き換えないときだけ（`stage3/view/view-mode.ts:82`、`scene-view.ts:93-95`）。動的解像度はかからない（`packages/render-graph/src/view.ts:19-21`）。
  - stage 1 の view: `queues` も `exclude` も無いので回す（`engine/engine.ts:311-316`、`render-host.ts:975`）。動的解像度はかからない。この view に描くのは `stage1-particles`（`writes: [scene]` だけ、`engine.ts:846-850`）で、depth と G-buffer には誰も書かない。
- **panic bypass**: queue `post` の全パスと `GraphPass.user` のパスを外し、fallback が `scene` を `graded` に写す（`render-host.ts:1017-1022`）。
- **スロット `post.grade`**: `post/grade.glsl` の `vec3 grade(vec3 color, vec2 uv)`（`functions/function-table.ts:172-181`）。`gradeUser` が使う。`rrParam(0..3)` は `grade.user0..3`（`packages/features/src/post.ts:356`）。
- **スロット `post.fullpass`**: `post/fullpass.glsl` の `void main()`（`function-table.ts:185-194`）。1 つの pipeline を `fullPass.scene` と `fullPass.post` が共有し、`fullpass.mode` に合う方だけ描く。`blend`、`scale`、`p0..p7`、前フレームの自分の出力を持つ（`standard/full-pass.ts:1-25`）。`fullpass.*` は volume に無い（`packages/scene/src/post-process.ts:65-91`）。
- どちらも適用は `host/user-passes.ts:48-89`。同梱サンプルに `post/` フォルダは無い。使っているのは e2e と player の単体テスト。
- **パスの追加口**: `addGraphPass(g, pass, {before | after})`（`packages/render-graph/src/graph.ts:302-330`）と `addPassRenderHost`（`render-host.ts:825-842`）。外す口 `removeGraphPass` はパスの `destroy()` を呼ぶ（`graph.ts:333-338`）。
- **ファイルの監視**: `SketchApi` は `load` / `list` / `save` / `onExternalChange` だけ（`shared/preload-api.ts:67-87`）。通知は load 済みのファイルの文の変更だけで、削除は main が無視し（`main/sketch-files.ts:297-301`）、追加の通知は無い。監視は 1 ファイルに `fs.watch` 1 つ（`sketch-files.ts:260-266`）。上限はフォルダ 1 つに 16 ファイル、renderer 1 つに 64 組（`main/sketch-watch-limits.ts:13-15`）。

## 2. 挿入点

| 名前 | 位置 | 読み書きするテクスチャ | 色 |
|---|---|---|---|
| `beforeBloom` | `fullPass.scene` の後、`bloom` の前 | `scene` | scene-linear HDR。1 を超える値は bloom に入る。alpha は人物のマスク（`docs/architecture.md:261`）で、テンプレートが入力のまま書く |
| `afterTonemap` | `fullPass.post` の後、`grade` の前 | `tonemapped` | display-linear 0..1。組み込みの grade が後からかかる |
| `final` | `gradeUser` の後、`post-fallback` の前 | `graded` | display-linear。FXAA と encode の直前 |

- 3 点とも rgba16float（`post.ts:80-82`、`user-fragment.ts:56`）なので、pipeline は挿入点に依らない。
- **描き方**: 共有の作業用テクスチャ `post.scratch`（rgba16float、render size、1 view に 1 枚）へ描き、active rect を対象へ `copyTextureToTexture` で戻す。1 パス = draw 1 回 + copy 1 回。`scratch` と 3 つの対象に `copy-dst` の usage を足す（既定は render / sampled / copy-src、`packages/render-graph/src/resources.ts:143`。3 枚は 1 回作り直される）。落選: `fullPass` と同じ 3 draw、2 枚の ping-pong（下流が読む名前が固定で、奇数個なら結局 copy が要る）。
- **1 ファイル = 1 `GraphPass`**（名前 `post:<id>`、queue `post`、`user: true`）。F3、パスごとの GPU 時間、Frame Debugger、panic bypass が今のまま効く。落選: 挿入点ごとに 1 パスにまとめる。
- **無効のパス**は `setGraphPassEnabled(false)` で外す。encode で何もしないだけだと `reads` / `writes` が残り、`scratch` が全 view に確保される（`graph.ts:372-374`、`556-558`）。
- **`point` / `priority` の変更で pipeline と履歴を失わない**: (1) pipeline の slot（`UserFragment`）と `prev` の履歴テクスチャは `GraphPass` の外（P3 の `host/post-passes.ts`、P1 では呼び出し側）が持ち、パスの `destroy()` では捨てない。(2) `graph.ts` に `moveGraphPass(g, name, at)` を足す。list の中の位置だけを変え、`destroy()` も失敗の状態の reset もしない。
- **stage 1 の view でも走る**（組み込みのポストと同じ扱い）。最初のバージョンは色と `prev` だけなので、書かれていない G-buffer を読む問題は起きない。
- **`prev`（前フレームの自分の出力）**: 今の contract の group 0 binding 1 に `rrPrevTex` と `rrPrevLod` / `rrPrevFetch` が既にある（`user-fragment.ts:127`、`crates/shader-compiler/src/fragment_template.rs:389,412-418`）。pipeline layout を変えずに入る。宣言 `"reads": ["prev"]` のあるパスだけ、view ごとに履歴テクスチャを 1 枚持つ（draw の後に `scratch` から copy）。宣言の無いパスには今の 1x1 の dummy を bind する。動的解像度の変化では新しい rect へ resample し（`full-pass.ts:14-18` と同じ）、render size の変更ではその フレームの入力で初期化する。
- **depth / normal / velocity は最初のバージョンに入れない**（Q4）。理由: (1) post のテンプレートに Camera の uniform が無く（group 0 は Frame、prev、capture、capture の深度、sampler、scene だけ、`user-fragment.ts:123-141`）、depth を距離に直せない。(2) alpha blend の粒子は depth に書くが G-buffer には書かない（`packages/vfx/src/gpu/lane-gpu.ts:944,949`、Trails も同じ）ので、depth と normal を組み合わせると粒子の縁に誤った線が出る。additive は depth にも書かない。(3) stage 1 の view では誰も書いていない。入れるときは Camera の bind、(2) の説明、G-buffer を書く view だけで走らせる絞り込みが要る（P8b）。
- 落選した挿入点: `afterBloom`（bloom の加算は `tonemap` の中）、`afterFxaa`（`encoded` は 8 bit の sRGB で HUD もそこに描く）。

## 3. ファイル形式

`post/<name>.post.json`（id = ファイル名）:

```json
{"version": 1, "id": "scanlines", "shader": "scanlines.glsl", "point": "afterTonemap",
 "priority": 0, "enabled": true, "mix": 1,
 "values": {"density": 240, "strength": 0.35, "tint": [1, 0.9, 0.8]}}
```

`post/scanlines.glsl`:

```glsl
/* rr-post
{"doc": "Horizontal scanlines.",
 "params": {
   "density":  {"type": "float", "default": 240, "min": 1, "max": 2000, "unit": "lines", "doc": "Lines per screen height."},
   "strength": {"type": "float", "default": 0.35, "min": 0, "max": 1, "doc": "0 = off, 1 = full."},
   "tint":     {"type": "vec3", "default": [1, 1, 1], "doc": "Linear RGB multiplier of the bright lines."}}}
*/
vec3 post(vec3 color, vec2 uv, float density, float strength, vec3 tint) {
    float wave = 0.5 + 0.5 * sin(uv.y * density * 6.2831853);
    return color * mix(vec3(1.0), tint * wave, strength);
}
```

- 役割の分け方はマテリアルと同じ: GLSL が param を宣言し、JSON が値を持つ（[f4-materials.md](f4-materials.md) D1）。1 つの GLSL を複数の `.post.json` から使える。`values` に無い param は宣言の既定値。`doc` は param ごとに必須（今の reader、`crates/shader-compiler/src/vfx_module.rs:412-420`）。
- `point`（必須）/ `priority`（有限の数値、既定 0、小さい順。同じ値なら id の文字コード順）/ `enabled`（省略 = true）/ `mix`（0..1、既定 1）は JSON に置く。コードから足したパスも同じ数直線に並ぶ。同じ挿入点の既存スロットは必ず先に走る。
- `mix`: テンプレートが `mix(color, post(...), mix)` をかける。MIDI でルックを徐々に入れられる。落選: 作者が毎回書く。
- 関数はスロットの扱い: `texture()` と微分は使えず、`rrSceneLod` / `rrSceneFetch` / `rrPrevLod` を使う（`fragment_template.rs:197-211`）。

### シェーダーとの取り決め（P1 の前に固定する。P1 と P2 が別々に進むため）

- pipeline layout は今の `fragmentShared` のまま（group 0: binding 0 Frame 192 B、1 prev、2 capture、3 capture の深度、4 sampler、5 = パスの入力）。group も binding も足さない。vertex は `vs`、fragment の entry は `main`。
- テンプレートの名前は `fragmentPost`（`FragmentKind::Post`）、fragment id は `post:<shader 名>`。
- 関数は `vec3 post(vec3 color, vec2 uv, <宣言順の param>...)`。`main` は入力の texel を読み、関数を呼び、`mix` をかけ、NaN / Inf を除き、alpha は入力のまま書く（`GRADE_MAIN`、`fragment_template.rs:700-706` と同じ形）。
- param は宣言の順に `paramsPacked[0..14]` へ隙間なく詰める（vecN は N 個、int / bool は float）。**`mix` は 16 番目（`paramsPacked[3].w`）**。ユーザーの param は合計 15 float までで、超えたら個数つきのエラー。Frame uniform は 192 B で空きが無く、4 つのテンプレートが並びを共有する（`fragment_template.rs:83,378-387`）ので、並びは変えない。
- `rrPrevTex` は `reads: ["prev"]` のあるパスだけ本物で、無ければ 1x1 の 0。`reads` のほかの値は P8b まで「未対応」のエラー。

### 共有するもの（コンパイラも文書の層も 3 つにしない）

| 層 | 共有するもの | post だけの差 |
|---|---|---|
| 宣言の読み取り | M2a が `rr-module` と `rr-material` で共有する reader。型は float / vec2 / vec3 / vec4 / int / bool、キーは `type` / `default` / `doc` / `unit` / `min` / `max`（`vfx_module.rs:388-451`）。**M2a 未確認** | 先頭の印が `rr-post`。最上位のキーは `doc` / `params` / `reads` だけ（`writes` / `user` は誤り）。`reads` の値は `prev`。param の予約名は `mix` / `enabled` / `priority` / `point` |
| 引数の照合 | 宣言と関数の引数の照合、行つきの診断。**M2a 未確認** | 先頭の固定の引数が `(vec3 color, vec2 uv)` |
| param の詰め方 | 宣言順に隙間なく詰める関数（[f4-materials.md](f4-materials.md)「シェーダーとの取り決め」）。**M2a 未確認** | 上限が 15 float（マテリアルは 16）。置き場が Frame uniform |
| fragment のテンプレート | `fragment_template.rs` の prelude、lint、`Assembler` | `POST_MAIN` を足す |
| ファイルごとの slot | M2b が `host/sdf-maps.ts` を一般化したもの（[f4-materials.md](f4-materials.md) D3）。**M2b 未確認** | pipeline の作り方は既定（fullscreen） |
| 文書の編集 | `packages/doc-ops`。`vfx-docs.ts` の共通化は M2 の最初に決まる（D6）ので従う | op の対象のキーが違うだけ |

確定したこと: 色の印は共有の書式に無い（キーは 6 つだけ、`vfx_module.rs:388`）。`min` / `max` は数値 1 つで vec の成分ごとには書けない（同 `436-450`）。よって MIDI の対象は `min` と `max` の両方がある float / int に限る。vec3 を色見本で出す印は post だけに足さず、3 つの書式で同時に決める。

## 4. どのパスを使うか

**プロジェクトの `post/` の全ファイルを読む。値は live param（`post.<id>.enabled` / `.mix` / `.<param>`）で動かす。Post Process Volume からの上書きは最初のバージョンに入れない。**

- 値の優先順: 宣言の既定 < `.post.json` < live param（MIDI、timeline の param track、`params.set`）。`.post.json` を編集したら、変わったキーだけを live param へ push する（volume と同じ規則、`host/post-volume.ts:4-8`）。
- volume の上書きを外す理由: volume は固定の項目表を検証し（`post-process.ts:65-91,171-192`）、authored の値が変わったときと winner が替わったときだけ push する作りで、常に効く上書きの層ではない。`passes.<id>` を足すと、上書きの無いシーンへ移ったときに値を戻すか、volume の無いシーンで走るか、ファイルの編集が MIDI の値を上書きするか、の 3 つを決める必要がある。試用の後に決める（P5）。
- **それまで VJ にできないこと**:
  - シーンを開いただけでルックが変わること。シーンファイルはパスの組み合わせも値も持たないので、シーンを替えても直前の状態が残る（シーンの切り替えで live param が既定へ戻るかは未確認）。
  - Inspector でシーンの値として保存すること、undo すること（live param は undo に入らない）。
- **今ある仕組みで補える範囲**: そのシーンの timeline に param track（`packages/timeline/src/bind.ts:143` の `'param'`）を置き、`post.<id>.enabled` と値を持たせる。手動なら MIDI。script から live param を書けるかは未確認。timeline を持たないシーンでは補えない。
- **注意**: `enabled: true` のファイルを置くと全シーンの出力がすぐ変わる（本番中に AI が書いた場合も）。`post.create` の既定は `enabled: false` にする。
- 落選: (b) シーンの volume に列挙したものだけ（切り替え時に初めてコンパイルするパスが出る）、(c) entity ごと（volume は範囲が無限で、位置に意味が無い）。

## 5. `post.grade` / `post.fullpass` と既存のプロジェクト

**最初のバージョンでは両方残し、`post.grade` の移行は試用の後に決める。** 既存のプロジェクトは何も変わらない。`final` のパスは `gradeUser` の後に走る。function id `post.grade` / `post.fullpass` と重なるので、shader 名 `grade` / `fullpass` は予約する。

`post.grade` を移行する場合の費用（全部コードで確認）:

- **シーンのバージョンの移行**: `grade.user0..3` は全シーンの volume に literal で入っている（`post-process.ts:86-89,155-160`、同梱の `sketches/scenes/main.scene.json` と `apps/player/fixture/scenes/default.scene.json` にもある）。id を変えるには `packages/scene/src/migrate.ts` に 1 段足し、シーンファイルが書き換わる。M1 系が触る scene パッケージと重なる。
- **既定の MIDI の表**: `apps/desktop/src/renderer/src/midi/targets.config.json:38-41`。保存済みの割り当てと timeline の track も書き換える。
- **`functionFiles`**: `post.grade` のファイルは `project.json` で別の場所に変えられる（`function-table.ts:245-250`、書き出しは `shared/export/manifest.ts:243-244`）。`.post.json` の `shader` は `post/` の中しか指せないので、改名済みのプロジェクトではファイルの移動か `shader` の書式の拡張が要る。
- **script の文字列**: script が `grade.user0` を文字列で持つ場合は機械で直せず、手で直す。
- ほかに、GLSL の先頭への宣言の追加、旧形 `grade(color, uv)` と `rrParam(i)` の受け入れ、e2e 3 本の書き換え、last-good との関係（未確認）。
- 利点: `gradeBuiltin` テクスチャ 1 枚と全画面の draw 1 回が view ごとに減る（`grade.ts:245-296`）。仕組みが 1 つ減る。

P6（移行）はほかのタスクから独立しているので、後で決めても手戻りは無い。`post.fullpass` は形が違う（fragment shader 全体、`blend` / `scale`）ので、どの案でも G5 では変えない。

## 6. 失敗したとき

| 事象 | 挙動 |
|---|---|
| コンパイル / pipeline のエラー | 前の pipeline で描き続ける（`user-fragment.ts:200-272`）。一度も成功していなければそのパスは外れたまま。診断は GLSL の行で出る |
| 描画中の例外 | グラフがそのパスを全 view で無効にする（`graph.ts:430`）。**変更が要る**: 今は queue `post` のパスが 1 つ無効になると fallback が全体を素の `scene` に置き換える（`render-host.ts:1010-1016`）。`GraphPass` に印（`optional`）を足し、`createUserPostPass` と `addPostPassRenderHost` が付ける。印のあるパスは判定から外し、飛ばすだけにする。名前の接頭辞では判定しない（コードから足すパスは名前が自由）。次の apply 成功か panic 解除で再試行 |
| device lost | 適用中の編集は「recovering」で失敗を返し（`user-fragment.ts:48-53`）、復帰後に最後に成功したソースを作り直す。読み直しは backoff つき（`sdf-maps.ts:63-64` の作り） |
| 使用中にファイルを削除 | フォルダの監視（P3a）が通知し、`.post.json` なら次のフレームの境目でパスを外して live param の登録を消す。`.glsl` だけなら前の pipeline で描き続けて診断 1 件。登録の消えた id を MIDI と timeline がどう扱うかは未確認（P3 で確かめる） |
| JSON が壊れた / `point` が未知 | 前の設定のまま走り、診断を 1 件出す |
| 上限 | `.post.json` 16 個、shader 16 個、param 15 float。`reads: prev` は 4 パスまで。履歴は 1080p で 1 枚約 16.6 MB、4 パス × 4 view で約 265 MB、4K なら約 1 GB になるので、履歴はそのパスを実際に描いた view にだけ確保する。超えたら診断 1 件で読まない |
| 重いパス | 自動では止めない（本番中に絵が勝手に変わるのを避ける）。F3 に GPU 時間が出る。出力と Game view は動的解像度が先に効く |

## 7. 監視、API、UI、書き出し

- **フォルダの監視（P3a が持つ）**: main が `post/` をフォルダ 1 つの `fs.watch` で見て、追加・削除・変更をファイル名つきで通知する口を `SketchApi` に足す。`post/` は最大 34 ファイル（JSON 16 + GLSL 16 + `grade.glsl` + `fullpass.glsl`）で、今の「1 フォルダ 16 ファイル」「1 ファイル 1 watch」には収まらない。マテリアルも同じ必要がある（AI が `materials/` に直接書く）。M2b が同じ口を作るならそれを使い、P3a は `post/` の登録だけにする。64 組の配分は P3a の最初に M2b と合わせて決める。**M2b 未確認**。
- **rename / delete の参照（P4 が持つ）**: Project パネルの Rename は `main/project-files-rename.ts:153-206` が参照を書き換える。M2d が足すマテリアルの分と同じ場所に、`.post.json` の改名（id が変わる → MIDI の割り当てと timeline の track の `post.<id>.*`）と `.glsl` の改名（`shader`）を足す。delete は参照を残して警告する。**M2d 未確認**。
- **API**（答え手は出力ウィンドウ、`shared/api/methods-vfx.ts:184-330` と同じ形）: `post.list` / `get` / `create` / `apply` / `check` / `blocks`。`blocks` は挿入点（位置、形式、色空間）、読める入力と注意（§2 の粒子と stage 1 の件）、param の型と上限を返す（0043 #12 の名前に合わせる）。GLSL の編集は既存の function の経路（id `post.<shader 名>`）。値は `params.set`。
- **コードからの拡張口**: `addPostPassRenderHost(host, {point, priority, pass})`。複数パスや compute は自分のテクスチャを宣言して使う。
- **UI（最初のバージョン、Q3）**: 新しいパネルは作らない。F3 の Render Graph パネルに `post:<id>` が挿入点・priority・GPU 時間・失敗の状態つきで出る。GLSL は function タブ。MIDI パネルの対象に live param が出る。値の行はマテリアルの M3 と同じ部品で後から作る。
- **書き出し**: `manifest.ts` が `post/*.post.json` と `shader` を全部入れる（上限が 16 なので。script が `enabled` を切り替える場合も拾える）。player は開始時に全部コンパイルし、終わるまで開始画面で待つ（D7 と同じ。player 側の作りは未確認）。feature id と coverage を足す。WebGPU だけ。

## 8. タスク

| id | 内容 | 受け入れ条件 | 主なファイル | 依存 |
|---|---|---|---|---|
| P1 | 土台（render-graph）: `POST_POINTS`、`post.scratch`、`createUserPostPass`（draw + copy、view ごとの Frame uniform、active rect、`mix` = 16 番目）、`moveGraphPass`、`optional` の印と fallback の判定、無効は `setGraphPassEnabled`、`addPostPassRenderHost` | vitest: 3 点の位置、priority と tie-break、move で `destroy()` が呼ばれない、無効のとき `scratch` が確保されない。e2e（probe に WGSL を直接渡す）: 3 点で既知の色、`beforeBloom` の 4.0 が bloom に入る、1 つを throw させても tonemap が残る、panic bypass で外れる、stage 1 の view でも描く | `packages/render-graph/src/graph.ts` / `pass.ts`、`standard/post.ts`、新 `standard/user-post.ts`、`host/host-graph.ts`、`host/render-host.ts` | §3 の取り決め |
| P1b | `prev`（Q4 が (a) か (b) のとき）: 履歴テクスチャ（パスの外が持つ）、resample、初期化、上限 | 残像が動的解像度の変化で崩れない。render size の変更で初期化。`priority` を変えても履歴が残る。NaN が戻らない | `standard/user-post.ts` | P1 |
| P2 | コンパイラ: `rr-post`、`FragmentKind::Post`、`fragmentPost`、引数の照合、15 float の上限 | 宣言の誤りが行つきで返る。宣言なしが通る。`texture()` が lint で止まる。`reads` の `prev` 以外は「未対応」。§3 のサンプルが通る | `crates/shader-compiler/src/fragment_template.rs`、`crates/shader-compiler-wasm/src/lib.rs`、`packages/shader-compiler-wasm/src/types.ts`、`shared/compiler-protocol.ts` | M2a |
| P3a | フォルダの監視と上限（§7） | `post/` に置いたファイルが `post.create` なしで通知される。削除も通知される。34 ファイルで上限に当たらない | `main/sketch-files.ts`、`main/sketch-watch-limits.ts`、`shared/preload-api.ts`、preload | M2b（同じ口の有無を先に確かめる） |
| P3 | ファイルと実行: schema と検証、`host/post-passes.ts`（slot と履歴の持ち主、live param の登録と解除、追加・削除、上限、device 復帰） | e2e: 2 つが priority の順で描かれる。`enabled` / `point` / `priority` の変更で pipeline を作り直さない。壊れた GLSL で前の絵が残る。外から足したファイルが効き、消すと外れる。17 個目で診断 1 件。device lost の後に戻る | 新 `packages/features/src/post-file.ts`、新 `host/post-passes.ts`、`host/engine-service.ts`、`functions/function-table.ts` | P1、P2、P3a、M2b |
| P4 | `post.*` の API と MCP、文書の編集、rename / delete の参照 | API だけでパスを作り、値を変え、`check` が出力を変えない。改名しても MIDI と track が切れない | 新 `shared/api/methods-post.ts`、`shared/api/methods.ts`、新 `api/output/post.ts`、`api/output/boot.ts`、`main/project-files-rename.ts` | P3、M2d |
| P7 | F3 の表示、Frame Debugger、書き出し、player、coverage | F3 に挿入点と時間が出る。書き出した player で同じに見える | `host/graph-describe.ts`、`host/frame-capture.ts`、`render-graph-view/model.ts`、`shared/export/manifest.ts`、`main/export/write.ts`、`packages/features/src/catalogue.ts` / `coverage.ts` | P3、M2e |

試用の後に決める（最初のバージョンの外）: **P5** volume の上書き（§4 の 3 点を決めてから）、**P6** `post.grade` の移行（§5）、**P8b** depth / normal / velocity（Camera の bind、粒子と stage 1 の扱い）。

- **マテリアルの完了前に始められる**: P1 と P1b。
- **同じファイルを触る**: P2 と M2a（`fragment_template.rs`、wasm の `lib.rs` / `types.ts`、`compiler-protocol.ts`）。P3a / P3 と M2b（`sketch-files.ts`、`sketch-watch-limits.ts`、`engine-service.ts`、`function-table.ts`、一般化した slot）。P4 と M2d（`methods.ts`、`boot.ts`、`project-files-rename.ts`）。P7 と M2e（`manifest.ts`、`write.ts`、`coverage.ts`）。P6 をやるなら M1 系（`packages/scene`）と M2c（`user-passes.ts`、`slots.ts`）。どれも対応するマテリアルのタスクの merge 後に始める。
- 順: 取り決めの固定 → P1 → P1b →（M2a の後）P2 →（M2b の後）P3a → P3 → P4 / P7。

残る未確認: stage 1 の view と `game` が同時に描かれる間の負荷、本番中のシーン切り替えでグラフとパスが作り直されるか（作り直されるなら履歴が消える）、tonemap と bloom が alpha をどう通すか。P1 / P3 の最初に確かめる。

## 進捗

- 2026-12-24: 設計を確定し、P1 を開始（Q1〜Q4 に依らない範囲）。P3a / P3 はマテリアルの M2b-2（ファイルごとの pipeline の差し替えの一般化）の後に始める。
- 2026-12-24: P1（`f36402af`）、P2（`77f59f37`）、P1b を取り込んだ。P1 の後に既存の描画系 e2e 13 本が通った（46 件）。
  - fragment id は `post.<shader 名>`（マテリアルの `material.<name>` に合わせた）。グラフのパス名は `post:<id>` のまま。
  - 履歴は copy ではなく NaN / Inf を除く描画で書くので、`prev` を読むパスは view ごとに全画面の描画が 1 回増える（GPU 時間は未計測）。そのパスが描かれないフレームが view で 1 回でもあれば、`prev` はパスの入力から始め直す。
  - Stage 3 を開いている間も裏の stage 1 の view が post を回すので、パスの負荷はそこでもかかる。P3 で負荷を測ってから止めるかを決める。
  - §8 の「残る未確認」の答え: シーンの切り替えでグラフとパスは作り直されない（出力ページの再読み込みでは失われる）。人物のマスクの alpha があるのは `beforeBloom` だけで、`afterTonemap` と `final` では 1。
- 2026-12-24: P3a はフォルダ単位の監視を `post/` と `materials/` の両方で使える形で作る（追加・変更・削除をファイル名つきで通知）。M2b-2 は作らない。両方を今の「1 ファイル 1 watch」で見ると最大 68 組で上限の 64 を超えるため。マテリアルは後でそれに載せ替える（別セッションと合意）。
- P3 の受け入れ条件に足す: `rr-post` のサンプルから作った WGSL を実際の WebGPU で描いて確かめる（P2 は naga の検証だけ）。Frame Debugger で `prev` を読むパスを開いて確かめる（P1b は偽の device だけ）。
- 2026-12-24: P3a を取り込んだ（`e2720558`、検査 pass=21 fail=0 skipped=4）。`sketch.watchFolder('post', {onFiles, onChange, onError})` が、最初に今あるファイルを、その後に追加・変更・削除をファイル名つきで返す。`materials/` は移行済み。
  - 1 フォルダで追うのは 34 ではなく 256 ファイルまでにした。34 で切ると、上限を超えたファイルを診断で名指しできないため。
  - アプリ自身の保存は、新しいファイルも含めて通知しない。P4 の `post.create` / `post.apply` は、書いた後に出力へ自分で伝える。
- 2026-12-24: P3 を始めた。P7（書き出しと player）は、マテリアルの書き出し（M2e）の後に始める。
- 2026-12-24: P3 を取り込んだ（`0702df06`、検査 pass=21 fail=0 skipped=4、`e2e/post-passes.spec.ts` は実際の WebGPU で通過）。`post/` に JSON と GLSL を置くと動く。Code タブにも「Post · <名前>」で出る。
  - §4 の未確認だった点: live の値はシーンの切り替えと再スタートでファイルの値へ戻る。直前の状態は残らない。
  - ファイルが消えた id: MIDI は警告を 1 回出して無視し、ファイルが戻ると次に動かしたときから効く。timeline も警告を 1 回出し、戻ると再び効く。
  - `enabled` と `mix` も MIDI に割り当てられる。MIDI が届くのは `bloom.*` と同じく Stage 3 の view が開いている間だけ。
  - GPU 時間（1080p、frame span、4 回の中央値、load average 11〜17）: 単純なパスが 1 つ約 0.07 ms、`prev` を読むパスが約 0.19 ms。8 パスと 4 パスの差から求めた値で、1 パスだけの差は計測の揺れ（約 0.4 ms）に埋もれる。
  - Stage 3 の後ろで描かれ続ける Stage 1 の view は、view 全体で 1〜2 ms かかる（ポストだけの値ではない）。今は止めていない。止めるかは未決定。
- 2026-12-24: P4 を始めた。P7 は M2e の後。P7 で要るもの: `compile-record.ts` の `functionFileOf` と `passUserFunctions` が `post.<名前>` を知らないので、書き出し前の「未適用」の検査がこのシェーダーを見ていない。
- 2026-12-24: P7 を始めた（起点 `4c85bc49`。M2e のマージ後）。
- 2026-12-24: P4 を取り込んだ（`de94781d`、検査 pass=21 fail=0 skipped=4。M2b-3 と合わせた状態で型検査と関係する vitest も通過）。`post.list` / `get` / `create` / `apply` / `undo` / `redo` / `check` / `blocks`。
  - 書く直前にファイルを読み直し、読んだときの内容と違えば `busy`（`data.reason: "conflict"`）で断る（IPC `sketch:replace`）。
  - Rename で追従するもの: ファイルの中の `id`、`shader`、MIDI の割り当て、timeline の track。追従しないもの: iPhone remote のレイアウトとプリセット、script の中の文字列。live の値はファイルの値に戻る。
  - 新しいファイルは hard link で置く。hard link の無いディスク（exFAT など）では `post.create` が失敗する見込み（未確認）。
  - MCP の実プロセスを通した確認はしていない。
  - 文書の層は `api/output/folder-docs.ts` にあり、M2d が使う。`vfx-docs.ts` は載せ替えていない。
- 2026-12-24: P7 を取り込んだ（`7efe3a34`、検査 pass=21 fail=0 skipped=4、CHANGELOG だけ競合を解いた。マージ後の型検査と関係する vitest も通過）。書き出した player を Chrome で開き、アプリと同じ色になることを e2e で確かめた。`enabled: false` のパスも書き出す。
  - `.post.json` が 16 個を超えると書き出しを止める。どの 16 個が動くかは追加された順で決まり、player がアプリと違うパスを動かしうるため。
  - 残り: コンパイルに失敗したシェーダーは、ファイルを消しても書き出しを止め続ける見込み（コードを読んだだけで未確認。マテリアルと SDF も同じ）。最終レビューの修正で直す。
- 2026-12-24: `f60714c5` の `harness check --full`: pass=24 fail=1 skipped=0。落ちたのは描画時間を測る e2e 2 件（sdf A5、grade A7。どちらも既知の揺れ）で、単独の回し直しでは通った。ほかの e2e は全部通った。
- 2026-12-24: 最終レビュー（計画との一致、同時操作と本番中の安全性）の指摘は 21 件（高 1、中〜高 1、中 3、低 16）。G5R で 20 件を直し、Rename と API の保存が数 ms 以内に重なる件（C11）は tech-debt に残す。マテリアルだけに残る分は M2d の後に直す。
- 2026-12-24: G5R を取り込んだ（`fc473068`、競合なし、検査 `--since c01356a2` は pass=21 fail=0 skipped=4、`export-web.spec.ts` 単独も通過）。指摘 20 件を修正。
  - 統括の diff の確認で、修正が入れた不具合を 1 件見つけて直した: `post/grade.glsl` を改名したプロジェクトで、未保存の grade の編集が書き出しを止めなくなっていた。使われているかどうかは、パスではなく関数で判定する。
  - `--full` は修正の後に回していない。次の `--full`（マテリアルの最終レビューの前）にまとめる。
  - 実機の GPU で確かめていないもの: 履歴を読むパスの準備（C8）、編集中のデバイス喪失（C1）。どちらもテストは疑似デバイスだけ。
  - 次: ユーザーの試用。その後に P5、P6、P8b、値のパネルをやるかを決める。
- 2026-12-24: Stage 3 を開いている間、隠れた Stage 1 の view を描かないようにした（S1H、`0dc1b22e`。ユーザーの了承。2026-12-24 の「止めるかは未決定」はこれで決定）。Stage 3 を開いた状態の 1 フレーム（submit から GPU の完了まで、1080p、3 レーン + ポスト、4 組）は平均 5.90 → 4.85 ms。検査 `--since 58ff79d` は pass=21 fail=0 skipped=4。
  - 閉じた後の最初の Stage 1 のフレームの負荷（描画先を確保し直す）は測っていない。
  - `engine.ts` だけを変えたときは `stage1-rest.spec.ts` が自動で選ばれないことがある。単独で回す。
