# F4 M4: SDF へのマテリアル、テクスチャ、改名と作成

状態: **完了（2026-12-26）、ユーザーの試用待ち、未 push**。親: [f4-materials.md](../active/f4-materials.md)。前: [f4-m3-materials.md](../active/f4-m3-materials.md)。

## ユーザーの決定（2026-12-25）

- **SDF の質感**: マテリアルを選んだ SDF は、マテリアルの GLSL の `surface()` で描く。SDF のファイルの `surface()` は、マテリアルを選んでいないときと、GLSL を持たないマテリアル（値だけ）のときに使う。落選: 両方を順に適用（名前の付け替えが増え、エラーの位置が分かりにくい）、SDF 側を優先（マテリアルを変えても見た目が変わらない）。
- **テクスチャ**: 色 1 枚 + GLSL が宣言して読むテクスチャを先に作る。法線マップと roughness / metallic の画像も必ず要る。この slice ではできるところまで進め、残りは次に回す。
- **改名**: undo の履歴、保存していない live 値、`remote.json` の割り当てを新しい名前へ引き継ぐ。ポストパスも同じ。
- **作成**: Project パネルの `materials/` のメニューと、Inspector の Material の選択肢の末尾に New Material を置く。Inspector から作ると選択中のオブジェクトに付く。壊れた JSON を開くボタンも足す。
- 試用の感想を待たずに進める（週次の利用上限までに進めるため）。

## 設計

### S SDF

- S1 `sdf.data` に `material?` と `params?` を足す。形と検査は mesh と同じ関数を使う（写しを作らない）。**`material` の無い SDF は `default` を使わない**。今のシーンの見た目を変えないため。mesh との違いなので、Inspector と API の説明に書く。
- S2 `sdf.data.color` は mesh と同じ「省略できる上書き」にする。省略時はマテリアルの色、マテリアルも無ければ `DEFAULT_SDF_COLOR`。新しい SDF は `color` を持たない。今あるシーンの `color` は残る。Inspector で最初にマテリアルを選んだとき、`color` が既定の色のままなら同じ undo の 1 手で消す（消さないとマテリアルの色が出ない）。
- S3 GPU: SDF の group 2 に binding 3 = `readonly` の `MeshMaterial` の配列（112 B、[material.rs](../../../crates/shader-compiler/src/material.rs) と同じ並び）を足し、`rrObject` で引く。`Surface` の初期値は `o.color` と定数ではなくこの record から取る。これで値だけのマテリアルは新しいコンパイルなしで効く。record を詰める処理は mesh と共有する。
- S4 マテリアルの GLSL がある SDF は、SDF のファイル + マテリアルのファイルを 1 つに組み立てたシェーダーで描く。組は（map のファイル、マテリアルの GLSL）。
  - 両方のファイルに同じ名前の関数、定数、struct、`#define` があっても通す（`hash` や `noise` は両方が持つことが多い）。SDF のファイル側の `surface()` は使わない。
  - エラーの位置は、元のファイルの id と行で返す。
  - マテリアルの GLSL が使う `vNormal`、`vColor`、`vWorldPos`、`vObjectPos` は当たった点の値を入れた global として与える。
- S5 組ごとの pipeline は新しいファイルで持つ。map とマテリアルの両方のテキストが使えるようになってから作る。どちらかが変わると作り直し、失敗したら前のものを残す。一度も成功していなければ、map だけの pipeline にマテリアルの値を入れて描く。上限を超えたら診断を 1 件出す。使われなくなった組は手放す。device lost の後に作り直す。影は map だけの depth の pipeline を使い続ける（`surface()` は影に影響しない）。
- S6 timeline、script、MIDI、live 値、Inspector の行、`material.*` の API、改名の参照、書き出し（`manifest.ts`、`shaders.json`）を SDF にも通す。mesh 専用の名前の関数は、両方を扱うものだけ名前を変える。

### T テクスチャ

- T1 画像は `textures/<名前>.(png|jpg|jpeg|webp)`。`.material.json` に `"textures": {"color": "wood.png", "<宣言した名前>": "mask.png"}`。entity ごとの上書きは作らない。
- T2 GLSL の宣言: `rr-material` に `"textures": {"mask": {"doc": "...", "colorSpace": "srgb" | "linear"}}`（既定は linear）。宣言は 4 つまで。値が無ければ白の 1x1 を読む。
- T3 組み込みの枠: `color`（sRGB、値の色に掛ける）、後で `normal`、`roughness`、`metallic`（linear。roughness と metallic は値に掛け、roughness は G、metallic は B の成分を読む。glTF と同じ並びの 1 枚を両方に指定できる）。組み込みの枠の適用は `surface()` の前。
- T4 GLSL から読む関数（宣言した `mask` ごとに生成する）: `tex_mask(vec2 uv)`、`texLod_mask(vec2 uv, float lod)`、`texTri_mask(vec3 p, vec3 n)`（3 方向からの投影）。**`texture()` と微分は今どおり使えない**。mip は main の先頭で 1 回だけ求めた `vUv` の勾配（mesh）か、当たった点での 1 ピクセルの大きさ（SDF）から決める。uv を利用者が拡大したときのぼけや粗さは `uvScale` で避ける。
- T5 `vUv`: mesh は形状の uv x `uvScale`。SDF は法線の一番大きい軸から見た object 座標 x `uvScale`。SDF の組み込みの色は 3 方向からの投影で貼る。`uvScale` はマテリアルの組み込みの値（vec2、既定 [1, 1]）。record の `emissive.w` と `rm.z` / `rm.w` の空きに入れ、112 B を変えない（`color.w` は 1 のまま）。
- T6 GPU: group 3 = sampler 1 つ（repeat、linear、mipmap linear）と texture 8 枚の枠（組み込み 4 + 宣言 4）。使わない枠は 1x1。draw は（形状、pipeline、texture の組）で分ける。テクスチャの無いシーンのフレーム時間を増やさない（計って記録する。増えるなら、使わない pipeline を分ける）。
- T7 読み込み: main が大きさの上限つきで読む。`createImageBitmap` は色変換なし、premultiply なし。色は `rgba8unorm-srgb`、ほかは `rgba8unorm`。mip を作る。一辺 4096 を超えたら縮めて診断を出す。枚数は 32 まで。（ファイル、色空間）ごとに 1 枚を共有し、使われなくなったら手放す。外での変更は読み直す。読めない画像は前のものを残して診断を出す。device lost の後に作り直す。
- T8 画面: マテリアルの画面に texture の行（選ぶ、外す）。Project パネルに `textures/` を出し、画像を落とすと取り込む。改名で参照を書き換え、使用中の削除は今の規則に従う。
- T9 書き出し: 種類 `texture`。player は最初の描画の前に読み終える。

### R 改名と作成

- R1 改名で、doc-edit の undo / redo の履歴（中の id とファイル名も新しいものにする）、保存していない live 値、`remote.json` の param id を移す。対象は `materials/` と `post/`。
- R2 New Material: Project のメニュー（`materials/` と、その中のファイルの上）と Inspector の Material の選択肢の末尾。名前は既存の New Shader と同じ入力の仕方。中身は `{"version": 1, "id": ..., "values": {}}`。作った後はそのマテリアルを選ぶ。Inspector から作ったときは選択中のオブジェクトすべてに付け、選択はそのまま。
- R3 読めない `.material.json` / `.post.json` を選んだとき、エラーの文と、テキストで開くボタンを出す。

### 計画のレビューで決めたこと（2026-12-25、Fable。上の S / T と違う所はこちらに従う）

- V1 雛形とホストの bind group の並びは同じ commit で変える。テクスチャを使う雛形は別にし、使わない pipeline は今の 3 group のまま（メッシュの影、ワイヤ、組み込みも）。テクスチャを使うものだけ 4 group の layout を使う。
- V2 組のコンパイル要求は、2 つのテキストを 1 つの `code` にまとめる共通の関数を作り、ホストと player の両方が呼ぶ。id は `sdfMaterial:<map>:<material>`。どちらを編集しても、テクスチャの有無が変わっても、`shaders.json` の key が変わる。
- V3 SDF の pass は、object ごとに描画用と深度用（影、選択の縁取り）の pipeline を別々に受け取る。深度用は常に map だけのもの。
- V4 record の空き: `emissive.w` = 指定のある組み込みの枠の bit（1 色、2 法線、4 roughness、8 metallic）。指定の無い枠は読まない。`uvScale` は `rm.z` と `rm.w`、0 は 1 とみなす。詰める処理を共有のファイルへ移すのは M4S で、そのとき `uvScale` に [1, 1] を書く。M4T は値を入れるだけ。
- V5 どのマテリアルを使うかは 1 つの関数 `materialIdOf(type, data)` で決める（mesh = 省略時 `default`、sdf = 省略時は無し）。timeline の基準値、script の値域、Inspector、`default` の改名と削除の参照もこれを通す。
- V6 SDF の `color` が既定のままなら消す規則は scene の関数 1 つに置き、Inspector、API、New Material が呼ぶ。
- V7 mip は、mesh では `vUv` と `vObjectPos` の両方の微分、SDF では Camera の大きさから求める。`Frame.resolution` は Game view の大きさなので使わない。
- V8 組の診断は組ごとに持ち、ファイルごとにまとめてから出す（別の組や mesh の成功が、残っているエラーを消さないように）。
- V9 上限: 組は 32、テクスチャは 32 枚かつ合計 512 MB。超えた分は使わず、診断を 1 件出す。
- V10 画像はテキストの経路（utf8、256 KB、文字列の比較）を使わず、バイト列の読み込みと、大きさと更新時刻の比較を別に作る。書き途中のファイルは待って読み直す。書き出しでは 1 MB の目安と秘密の検査から外す。
- 変えなかったこと: `.material.json` の `version` は 1 のまま（配布済みのアプリが無いため。`textures` の入ったファイルを古いビルドで開くと組み込みの見た目になる）。`uvScale` は予約名になり、同じ名前の param を宣言した GLSL はエラーになる。

## タスク

同時に 2 体まで。実装は 1 タスク 1 体。Rust を触るタスクは並べない。

| id | 内容 | 依存 | 状態 |
|---|---|---|---|
| M4A | コンパイラ: S3 と S4 の雛形、T2 / T4 / T5 の宣言と生成（mesh と SDF）。型と WASM の口 | - | **済み（2026-12-25）**。まだ画面から使える機能は無い |
| M4R | R1〜R3 | - | **済み（2026-12-25）** |
| M4S | SDF: scene の型、record、組の pipeline、描画、timeline / script / live（S1〜S5、S6 の一部） | M4A | **済み（2026-12-26）** |
| M4T | テクスチャ: 読み込み、GPU の枠、mesh の描画、`color` と宣言したテクスチャ、API（T1〜T7） | M4A |  **済み（2026-12-26）** |
| M4U | 画面: SDF の Material の行、texture の行、`textures/` の表示と取り込み、改名（S6、T8） | M4R、M4S、M4T | **済み（2026-12-26）** |
| M4X | 書き出しと player（S6、T9）、SDF のテクスチャ | M4S、M4T | **済み（2026-12-26）** |
| M4N | 法線マップ（roughness / metallic の画像は M4A の雛形で反映済み。ホストは M4T） | M4T | **済み（2026-12-26）** |
| - | 最終レビューと修正 | 全部 | |

## 再開の手順

0. 統括は 2026-12-26 から `render-riff-main` のセッション（ユーザー）。始める前に、M4A / M4R の後に入った不具合の修正（RA2、SC1、DA2、SH2 など）で指示文の行番号と `mat4-common.txt` の並行作業の範囲がずれていないかを確かめる。
1. M4S と M4T を並行で始める（どちらも M4A に依存。互いに触るファイルはほぼ分かれる）。指示文は `.harness/state/instructions/m4s.txt` と `m4t.txt`、共通の規則は `mat4-common.txt`（git 管理外。無ければ「設計」と V1〜V10 から作り直す）。
2. シェーダーとの取り決めは [crates/shader-compiler/README.md](../../../crates/shader-compiler/README.md) の「Material variants (M4A)」。要求の id と `code` は [shader-variant.ts](../../../apps/desktop/src/shared/shader-variant.ts)。
3. M4A で残したもの: `uvScale` を param の予約名にするのは M4T（`packages/scene` の `materialReserved` の写しと一緒に）。group 3 を使う雛形は naga と Tint で通ることだけを確かめてあり、描画では未確認。画像の向きと mip は M4T と M4X で目で見る。

## 受け入れ条件の骨子

- `material` の無い SDF のシーンの描画結果が、変更の前後で同じ。
- 同じマテリアルを付けた mesh と SDF が、値も GLSL も同じ見え方の規則で描かれる。マテリアルのファイルを編集すると両方が変わる。
- 両方のファイルに `float hash(vec2)` があっても描ける。それぞれのファイルの誤りが、そのファイルの正しい行に出る。
- 画像 1 枚を指定しただけで GLSL を書かずに mesh に模様が出る。遠くの面がちらつかない（mip）。
- 改名の後に undo が効き、つまみで動かした値と iPhone remote の割り当てが続けて使える。
- 書き出した player で同じに見える。

## 決定ログ

- 2026-12-25: 上の「ユーザーの決定」。tech-debt のほかの項目は別セッションが並行して直す。`harness check --full` はそのセッションが最後に 1 回回す。
- 2026-12-25: M4A を取り込み（a80bb793）。名前の衝突は、SDF のファイルの global の名前に `rrMap_` を付けて避ける。落選: `#define`（naga がエラーの位置を `#define` の行にする）。マクロの呼び出しだけで宣言した名前は対象外で、衝突は普通のエラーになる。
- 2026-12-25: M4R を取り込み。改名の後に undo、live 値、`remote.json` が続く。読めない `remote.json` は書き換えず、結果に理由を出す。壊れた JSON は OS の既定のアプリで開く（Code タブは JSON を扱わないため）。Hierarchy では 1 行しか選べないので、複数の mesh に一度に付ける操作は今は画面から届かない（tech-debt）。
- 2026-12-25: 週次の利用上限のため、M4S から先は次のセッションに回した（ユーザー）。最終レビューも M4 の残りの後に 1 回で行う。
- 2026-12-26: M4S を取り込み（25635509）。SDF の Inspector には値の行がもう出る（`+ Track` で選べる値は行を持つ、という既存の検査があるため）。Material の選択は M4U。残したもの: 組のコンパイルはクラッシュの繰り返しを防ぐ印（crash-loop marker）の対象外、スクリプトが最初のマテリアルを付けたときは既定の色を消さない（V6 はエディタと API だけ）。
- 2026-12-26: M4T を取り込み（e88de592）。e2e は既存の spec に足す（`scripts/e2e-select.test.mjs` の選択数の上限 55 は変えない）。未確認: device lost、解放、512 MB の上限は偽の GPU でだけ確認。4096 px を超える画像の縮小はテストなし。
- 2026-12-26: M4U を取り込み（d7505639）。M4X を取り込み。書き出しでは、使っているマテリアルが名前を書いた画像はすべて要る（GLSL が宣言していない名前のものも、無ければ書き出しを止める）。スクリプトだけが実行中に切り替えるマテリアルは書き出されない。
- 2026-12-26: M4N の決定（統括）: 法線マップは glTF と同じ向き（+Y が上）。強さの値と向きの切り替えは作らない。mesh は tangent を持たず、fragment の微分から求める。
- 2026-12-26: M4N を取り込み。`--full` は M4N の前の 4022ee9f で pass=25 fail=0。SDF の丸い所では、3 方向の投影の混ぜ方のため法線の傾きが弱くなる（軸から 35 度の所で 30 度が 24 度）。法線マップを使ったときのフレーム時間は計っていない。
- 2026-12-26: 最終レビュー（e4bd23d0、4 観点）: 指摘 12 件（中 2、小 10）。M4F1 = 大文字小文字だけの改名の後の書き出しで画像が消える、画像の寸法を展開の前に調べる（一辺 16384 まで）、上限で待たされた画像の再試行。M4F2 = 読み込み順で書き出しに無い variant を要求する、描画に使っている SDF の組が解放される。M4F3 = Inspector の entity の `uvScale` の行、テストの不足 3 件。古い記述（CHANGELOG、architecture）は統括が直した。T6 のフレーム時間は未計測で、実装役が GPU を使っていないときに計る。
- 2026-12-26: M4F1（1d03275e）、M4F2（6a0d8088）、M4F3（1d23e855）を取り込み。残る制限: スクリプトが実行中に初めて指定したマテリアルが、使用中の GLSL を共有していて画像を持つと、Web player に shader missing の行が出ることがある。
- 2026-12-26: T6 の計測。テクスチャの無いシーン（mesh 48、SDF 12、1080p、このマシン）を M4 の前（350862be）と今（46c49f0c）で 9 回ずつ交互に計った。submit から GPU 完了までの中央値の中央値は 3.4 ms と 3.3 ms（各回は 2.8〜4.9 と 2.7〜4.9）。mesh の pass は両方 0.025〜0.029 ms、SDF の pass は両方 0.020〜0.025 ms。増加は見られない。ただし回ごとのばらつきが約 2 ms あるので、これより小さい差は判定できない。計測の spec は commit していない。
- 2026-12-26: `harness check --full` は 634136de で pass=24 fail=1。落ちたのは `design-ref.spec` だけで、M4F3 で足した UV Scale の行による意図した差だった。mesh と SDF の基準画像 2 枚を目で確かめて更新し（178a9c6d）、`design-ref.spec` は単独で 7 passed。製品のコードはその後変えていない。
- 2026-12-26: 続く検査で `project-files.spec` が 1 回落ち、M4 より前からある不具合（dockview の sash がメニューより手前にある）と分かったので直した（baa6b538）。`harness check --full` は baa6b538 で pass=25 fail=0。
