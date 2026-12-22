# VFX を entity ごとに変える（param の上書きと Transform）

状態: 採用 r2（2026-12-23、Q1〜Q4 は全部 (a)）。2026-12-23 完了（VI1ab〜VI5、最終レビューの修正 FR1 / FR2）。
きっかけ: ユーザー 2026-12-22「同じパーティクルを使うが色だけ違うものを 2 つ置く、ができないのでは」。

## 目的

1 つの effect ファイルを使う particles entity を 2 つ置き、色などの param と位置をそれぞれ変え、保存して開き直しても同じに見えるようにする。

## いまの動き（2026-12-22 に確かめた）

- effect を複製すれば 2 色は同時に描ける（e2e `vfx-two-colours.spec.ts`: `freeParticles` を `freeRed` / `freeBlue` に複製し、`SetColor` を足して entity 2 つに割り当て、各 5 万粒子が両方描かれる）。
- 複製した 2 つは `FreeSpawn` の `seed` も同じなので粒子が完全に重なり、**片方の色しか見えない**（実測: 赤だけが描かれ、青の画素は 0）。`seed` を変えると両方見える。位置は分けられない。
- 複製は元の見た目を引き継がない。`free-particles` の色（速さで青→橙）、加算、点の大きさは専用の描画（`packages/vfx/src/free/render.ts`）が付けている。複製は通常のレーンの `OutputPoint`（1 px、白、alpha blend）で描かれる。
- 同じ effect を使う entity 2 つは、プールと ParamSet は別（決定 0043 #6）。しかし値の既定は effect ファイルの 1 つで、entity ごとの値は `param.set` の live 値だけ。シーンに残らない。
- entity の Transform はどのレーンの粒子にも効かない（`stage3/scene/scene-systems.ts` の先頭コメントに「Not wired」とある）。
- 使える土台: `VfxLaneInstance.params`（`packages/vfx/src/vfx-layer.ts`、`{module: {param: value}}`）はレーン作成時と作り直し時に既定値へ重ねる処理まで有るが、シーンからは渡していない。

## G3 の落選案を戻す理由

G3 では「エンティティごとの param の上書きをシーンに保存」を「エフェクトの複製で代わりになる」として落とした（`docs/plans/completed/g3-vfx-stack-ui.md` の落選案）。複製では足りないことが分かった。複製は粒子が重なって片方が見えない、`free-particles` の見た目を引き継がない、元の effect を直しても複製には反映されない。採用したら 0043 に追記する。

## A. entity ごとの param の上書き

- **データ**: `particles` の data に省略可の `params: {"<module id>": {"<param>": 値}}`。`VfxLaneInstance.params` と同じ形。data のキーは `.` を含めない決まり（`packages/scene/src/override.ts`）なので、平らな `"color.r"` にはしない。検証は `lane` と `enabled` しか見ないので、scene の version は上げずに通る。古いビルドは無視する（保存し直したときにキーが残るかは VI1a で確かめる）。
- **優先順**: effect ファイルの値 < entity の上書き < live 値（MIDI、HUD、`param.set`）< timeline の hold。上書きは ParamSet の既定値になる。上書きを変えると live 値は新しい上書きの値に戻る（Q-G34 (a) と同じ規則）。
- **effect ファイルの値を変えたとき**: 上書きの有る param は既定値が変わらないので、その entity の値を保つ。上書きの無い param は新しい値になる。
- **対象**: live param（`laneParamSchema` が宣言するもの）だけ。codegen の param と `{bind}` / `{expr}` の param は対象外。throttle は Q4。
- **壊れた上書き**（無い module / param、範囲外）: その 1 件だけ捨てて Console に警告を 1 回出す。レーンは止めない。データは消さない。
  - 今の `effectForLane` は無い module で throw し、codegen と `{bind}` を区別しない（`packages/vfx/src/lanes.ts`）。上書きを live param の一覧で絞って `{applied, dropped}` を返す純関数を作り、作成と作り直しの両方で使う。
- **反映（粒子を保ち、作り直さない）**: `reschemaParamSet` だけでは足りない。`applyLaneParam` が schema の元になる `raw` を書き換え、`LaneGpu` は effect の参照を持つため。専用の関数で、`entry.params` を更新 → schema 用に別の resolve → `reschemaParamSet` → 今の effect へ `applyLaneParam` の順に行う。進行中の作り直しは古い上書きで作られているので、commit のときに今の上書きを当て直す。
- **レーンの同期**: `syncSceneLanes` は effect 名しか比べない。上書きの値も比べる（revision では比べない。script が動かすと毎フレーム変わる）。
- **script / timeline**: Stage 3 が読む scene は script の override patch を当てた後のもの。`data.params` を毎フレーム書くと live 値が毎フレーム消えるので、`params` への script / timeline の書き込みは拒み、`vfx.<entity id>.<module>.<param>` を使うよう知らせる。
- **VFX パネルのドラッグ（`vfx.preview`）**: 全レーンに書くので、上書きの有るレーンにプレビューの値が残る。その param を上書きしているレーンは飛ばす。
- **UI**: Inspector の Particles セクションの行（`inspector/ParticlesRows.tsx`）の書き先を上書きにする（Q1）。
  - 行は 3 つの状態を区別する: effect の値 / 上書き / live 値がずれている（MIDI など）。欄に出すのは live 値。
  - 行の Menu に「Revert to effect value」「Write to effect file」。
  - ドラッグ中は `vfx.preview` を 1 レーンだけに広げて使う（`param.set` は Esc で戻せず G3 で落選）。離したときにシーンの op 1 つ（undo 1 step）。
  - VFX パネルの点（live 値とファイルの差）は、上書きの有る entity では上書きと比べる。
  - 出力が動いていないと param の一覧が無いので編集できない（今の行と同じ「Not running」）。
- **Play 中**: Play の写しに書かれ、Stop で消える。残すには既存の「Keep after Stop」を使う（`packages/scene/src/keep.ts`）。
- **AI API**: 既存の `scene.apply` で `components.<id>.data.params` を書く。新しい method は足さない。

## B. Transform を粒子に効かせる

- **適用する場所**: 描画時に粒子の位置へ entity の world 行列を掛ける。シミュレーションは今までどおり（entity のローカル空間で動く）。entity を動かすと粒子全体が一緒に動く。
- **全 effect に適用し、effect ファイルに切り替えは足さない**（Q2）。既定の entity は単位行列なので見た目は変わらない。
- **データの流れ**: レーンごとの uniform（model と前フレームの model）。`simulateVfxLayer` は step が 0 のとき早く戻り、描画は view ごとに呼ばれるので、更新は 1 フレームに 1 回、この return の前で行う。行列は `worldMatrices` から取る（scene と runtime の両方の層）。
- **触るシェーダー**: `OutputPoint`、`OutputQuad`、`OutputMesh`（forward / G-buffer / 影）、`OutputStrip`。
  - 法線は逆転置行列で変換する。velocity には前の model を足す（entity の動きの分）。
  - quad と strip の幅は view 空間で付くので、3 軸の scale の幾何平均を掛ける。`OutputPoint` は 1 px のまま。
  - voxel の snap はローカル空間で掛かる。格子は entity と一緒に回転・拡大する。
- **capture から湧く effect**（既定の 4 つ）と、共有の 3D 場を使う `SplatDensity` / `AvoidDensity`: world 座標で湧くか world 座標を読むので、Transform を動かすと人・背景・場からずれる。「点群をずらして置く」用途には使える。Inspector に注意を 1 行出す。
- **既存シーン**: particles entity の Transform を動かして保存してあると見た目が変わる。読み込み時に単位行列でない particles entity があれば Console に 1 回知らせる。
- **`free-particles`**: 専用の `world.*` param を持つので B の対象外（C で扱う）。`scene-systems.ts` の先頭の古いコメントも直す。

## C. `free-particles` を通常のレーンにする（後回し）

0043 の落選案に「free-particles を特別なレーンのまま残す」があり、最終的には無くす。ただし次の 2 つが先に要る。

- 専用の見た目（加算、速さの色、px 単位の大きさ、opacity）を `render` の module として通常のレーンで使えるようにする。これが無いと、複製したときに見た目が変わる問題も残る。
- stage 1 の表示（Stage 3 を開かなくても描く）と `acceleration()` の `midi[]` / `resolution` を通常のレーンに渡す。

前者だけを先に作る案がある（Q3）。

## タスク（回答後に確定）

| ID | 内容 | 依存 |
|---|---|---|
| VI1a | `packages/scene`: `params` の形の検証、`VfxInstance.params`、script / timeline の書き込みの拒否、保存で残ること | Q1 |
| VI1b | `packages/vfx`: 上書きを絞る純関数、作成 / 作り直しでの使用、上書き変更の反映、進行中の作り直しとの競合 | Q1、Q4 |
| VI1c | アプリ: `scene-lanes.ts` の比較と反映、`vfx.preview` の除外と 1 レーンのプレビュー | VI1a、VI1b |
| VI2 | Inspector の行（3 つの状態、Menu、ドラッグ）と VFX パネルの点 | VI1c |
| VI3 | B の uniform と全 render module、影、velocity（A と並列にできるが `vfx-layer.ts` を VI1b と共有するので順に行う） | Q2、VI1b |
| VI4 | `OutputFreePoint`（加算、速さの色、px の大きさ）と `freeParticles` の複製の見た目 | Q3 |
| VI5 | e2e: 1 つの effect、entity 2 つ、色と位置（と Q4 なら Throttle）が違い、開き直しても同じ。複製の e2e `vfx-two-colours.spec.ts` を置き換える | VI1〜VI4 |

## 質問

- **Q1 Inspector の行の書き先**: (a) entity の上書き（シーンに保存、undo できる）/ (b) 今の live 値のまま、別に「Keep on this entity」ボタン。推奨 (a)。(b) は保存し忘れて値が消える。どちらも Play 中の編集は Stop で消え、残すには「Keep after Stop」が要る。
- **Q2 Transform の空間**: (a) 全 effect を描画時に動かす / (b) effect ファイルに `space: local | world` を足し、`local` だけ動かす。推奨 (a)。(b) は動かない effect が残り、理由を UI で説明する必要がある。(a) では capture から湧く effect も動くので、人や背景とずれる置き方もできてしまう。
- **Q3 専用の見た目の module（VI4）を先に作るか**: (a) A と B と一緒に作る / (b) C まで待つ。推奨 (a)。今は複製した瞬間に白い 1 px の点へ変わる。
- **Q4 Throttle も entity に保存できるようにするか**: (a) できるようにする。上書きが無ければ既定は今までどおり 0 / (b) 保存しない。推奨 (a)。(b) だと、開き直すたびに 2 つとも消えていて、手で Throttle を上げる必要がある。

## 決定ログ

- 2026-12-22: 下書き r1。Fable のレビュー（高 5、中 9、低 4）を反映して r2。レビューから足した質問は Q4。
- 2026-12-23: ユーザーの回答: Q1〜Q4 は全部 (a)。朝まで進められるだけ進める。A と B が終わったら C（free-particles の統合）を設計・レビュー・実装まで続ける（stage 1 の表示と既存の MIDI / timeline の割り当ては保つ）。設計に無い小さな判断は推奨で進めてここに書く。保存済みデータの形を壊す変更だけは止めて聞く。push はしない。`sketches/vfx/freeParticles.vfx.json` は commit する。
- 2026-12-23: VI1a と VI1b は 1 つのタスク（VI1ab、packages だけ）にまとめ、VI4 と並列に進める。VI3 は VI1ab と VI4 の後（同じシェーダー生成とレーンのファイルを触るため）。
- 2026-12-23: VI4 の `OutputFreePoint` は色を live param で持つ（`slowR/G/B`、`fastR/G/B`。既定は今の青と橙）。`particle.color` も掛ける。落選: 色を定数のままにして `SetColor` を足させる（effect に module を足さないと色を変えられず、entity の上書きだけで 2 色にできない）。
- 2026-12-23: C は別の計画 [free-particles-unify.md](free-particles-unify.md) に分けた（FU1〜FU4）。
- 2026-12-23: VI1ab と VI4 を取り込んだ。VI4 の実装役が見つけた `export-web.spec` の失敗は、sample の `freeParticles.vfx.json` を commit したことで出た。原因は 2 つ: 出荷値と `"enabled": true` だけ違うファイルを編集済みとみなして起動時に作り直していた（比較を直した）、effect ファイルの検査で compile した module が同じ id で shader 表に入る（spec が `source` で選ぶようにした）。
- 2026-12-23: VI1c を取り込んだ。Stage 3 を閉じている間に scene の Throttle を変えたら、閉じる前の live 値でなく scene の値で開く（採用）。落選: 閉じる前の値を常に戻す（保存した値が効かない）。
- 2026-12-23: Throttle の Inspector の行（VI2）は `vfx.live` に throttle を足し、`vfx.preview` は `lane` を付けたときだけ throttle を受ける。VFX パネルと HUD の Throttle は live 値だけを書く。落選: ドラッグに `param.set` を使う（Esc で戻せない）。
- 2026-12-23: VI3 を取り込んだ。Inspector の注意表示（capture や 3D field を読む effect は entity を動かすと人物や背景とずれる）は入れていない。editor がその情報を持っておらず、`vfx.list` か `vfx.live` に印（例 `readsWorld`）を足す必要がある。lit・影・ribbon の Transform は WGSL の test だけで、画素では確かめていない（VI5 で見る）。
- 2026-12-23: VI2 を取り込んだ。Play 中の「Write to effect file」は effect ファイルを書き換えるが、上書きは Play の写しからだけ消える（Stop で戻る。残すには「Keep after Stop」）。上書きした行の印は「⋯」ボタンの押された状態で出す（既存の部品だけで作る。目立たせるかはユーザーに聞く）。
- 2026-12-23: VI5 を取り込んだ（`16632601`）。A・B の実装は終わり。C は `free-particles-unify.md`。
