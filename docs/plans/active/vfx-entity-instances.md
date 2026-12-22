# VFX を entity ごとに変える（param の上書きと Transform）

状態: 下書き r1（2026-12-22）。ユーザーの回答待ち。回答の前に実装しない（backlog-sweep の進め方）。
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

## A. entity ごとの param の上書き

- **データ**: `particles` の data に省略可の `params: {"<module id>": {"<param>": 値}}`。`VfxLaneInstance.params` と同じ形。data のキーは `.` を含めない決まり（`packages/scene/src/override.ts`）なので、平らな `"color.r"` にはしない。省略可のキーなのでシーンの version は上げない。
- **優先順**: effect ファイルの値 < entity の上書き < live 値（MIDI、HUD、`param.set`）< timeline の hold。上書きは ParamSet の既定値になる。
- **effect ファイルの値を変えたとき**（Q-G34 (a) の規則）: 上書きの有る param は既定値が変わらないので、その entity の値を保つ。上書きの無い param は今までどおり新しい値になる。
- **対象**: live param（`laneParamSchema` が宣言するもの）だけ。codegen の param と `{bind}` / `{expr}` の param は対象外。throttle も含めない（既定 0 はユーザー決定）。
- **反映**: 上書きの変更は、レーンを作り直さず ParamSet の既定値と値を差し替える（`reschemaParamSet`）。粒子は保たれる。
- **壊れた上書き**（無い module / param、範囲外）: その 1 件だけ捨てて Console に警告を 1 回出す。レーンは止めない。データは消さない（undo や別の effect への切り替えで戻るため）。
- **UI**: Inspector の Particles セクションの live の行（`inspector/ParticlesRows.tsx`）の書き先を、live 値から上書きへ変える（Q1）。上書きの有る行に印を出し、行の Menu に「Revert to effect value」「Write to effect file」。ドラッグ中は `param.set`、離したときにシーンの op 1 つ（undo 1 step）。
- **AI API**: 既存の `scene.apply` で `components.<id>.data.params` を書く。新しい method は足さない。

## B. Transform を粒子に効かせる

- **適用する場所**: 描画時に粒子の位置へ entity の world 行列を掛ける。シミュレーションは今までどおり（entity のローカル空間で動く）。entity を動かすと粒子全体が一緒に動く。
- **全 effect に適用し、effect ファイルに切り替えは足さない**（Q2）。既定の entity は単位行列なので見た目は変わらない。
- **データの流れ**: レーンごとの uniform（model と前フレームの model）。step を回さないフレーム（一時停止中）でも描画されるので、step 用の `Lane` uniform とは分ける。
- **触るシェーダー**: `OutputPoint`、`OutputQuad`、`OutputMesh`（forward / G-buffer / 影。法線と velocity を含む）、`OutputStrip`。大きさ（quad / mesh / strip の幅）には scale を掛け、`OutputPoint` は 1 px のまま。
- **例外**: 共有の 3D 場を使う `SplatDensity` / `AvoidDensity` は world 座標で読み書きするので、Transform を変えると描画位置と場がずれる。v1 は Inspector に注意を出すだけにする。
- **capture から湧く effect**（point cloud など）: 人の点群そのものが entity の Transform で動く。
- **既存シーン**: particles entity の Transform を動かして保存してあると見た目が変わる。読み込み時に単位行列でない particles entity があれば Console に 1 回知らせる。
- **`free-particles`**: 専用の `world.*` param を持つので B の対象外（C で扱う）。

## C. `free-particles` を通常のレーンにする（後回し）

0043 の落選案に「free-particles を特別なレーンのまま残す」があり、最終的には無くす。ただし次の 2 つが先に要る。

- 専用の見た目（加算、速さの色、px 単位の大きさ、opacity）を `render` の module として通常のレーンで使えるようにする。これが無いと、複製したときに見た目が変わる問題も残る。
- stage 1 の表示（Stage 3 を開かなくても描く）と `acceleration()` の `midi[]` / `resolution` を通常のレーンに渡す。

前者だけを先に作る案がある（Q3）。

## タスク（回答後に確定）

| ID | 内容 | 依存 |
|---|---|---|
| VI1 | A のデータ、検証、レーンへの受け渡し、上書き変更の反映（`packages/scene`、`packages/vfx`、`scene-lanes.ts`） | Q1 |
| VI2 | A の Inspector（印、Revert、Write to effect file、ドラッグ） | VI1 |
| VI3 | B の uniform と全 render module、影、velocity | Q2 |
| VI4 | `OutputFreePoint`（加算、速さの色、px の大きさ）と `freeParticles` の複製の見た目 | Q3 |
| VI5 | e2e: 1 つの effect、entity 2 つ、色と位置が違い、開き直しても同じ | VI1〜VI3 |

## 質問

- **Q1 Inspector の行の書き先**: (a) entity の上書き（シーンに保存、undo できる）/ (b) 今の live 値のまま、別に「Keep on this entity」ボタン。推奨 (a)。(b) は保存し忘れて値が消える。
- **Q2 Transform の空間**: (a) 全 effect を描画時に動かす / (b) effect ファイルに `space: local | world` を足し、`local` だけ動かす。推奨 (a)。(b) は動かない effect が残り、理由を UI で説明する必要がある。
- **Q3 専用の見た目の module（VI4）を先に作るか**: (a) A と B と一緒に作る / (b) C まで待つ。推奨 (a)。複製した瞬間に白い 1 px の点へ変わるのは、今回の用途で最初に困る点になる。

## 決定ログ

- 2026-12-22: 下書き r1。
