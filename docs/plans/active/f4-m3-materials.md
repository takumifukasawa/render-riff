# F4 M3 マテリアルのファイルの編集画面と MIDI

状態: 実装と最終レビューの修正は済み（2026-12-25、`stage4` の 51e1e9dd、push 済み）。残りはユーザーの試用（修正後の `harness check --full` は決定ログの最後の行）。

親の計画: [f4-materials.md](f4-materials.md)（D1〜D7、Q-M1〜Q-M3 は回答済み）。

## 目的と受け入れ条件

1. Project パネルで `<id>.material.json` を選ぶと、Inspector に値の行が出て、ドラッグでそれを使う全 mesh が変わる。離すとファイルに保存され、undo できる。
2. マテリアルの値を MIDI のつまみと timeline の param track から動かせる。動かしてもファイルは変わらない。
3. ポストパスの値の画面を、後から同じ部品で作れる（post-passes.md Q3 の決定）。M3 では作らない。

## 現状（コードで確認したこと）

- Inspector は選択（`selection/selection.ts` の `SelectionItem {kind, id}`）で中身が決まる。いまの kind は `entity` だけ。Project パネルの選択は `ProjectPanel.tsx` のローカルな state で、共通の選択とは別。
- 文書の編集・保存・undo は output 側にある（`api/output/material.ts` → `folder-docs.ts`）。editor から呼ぶ口は `vfx.call` だけで、`material.*` には無い。
- VFX パネルのドラッグは「動かす間は live param へ書く（`vfx.preview`）、離したら `vfx.apply` を 1 回」（`vfx-stack/store.ts`）。
- ポストパスは `post.<id>.*` を live param として登録し、MIDI、timeline、`params.set` が使う（`host/post-passes.ts` の `makeParams`、`host/post-params.ts` の `followPostPassSets`）。Restart とシーン切り替えでファイルの値へ戻る。MIDI の対象は min と max の両方がある float / int だけ。
- マテリアルの値は `material-files.ts` の `MaterialEntry.now.values`。変わると `revision` が進み、全 instance を詰め直す（1000 個で 120 fps、p95 9.9 ms は script が entity の色を変えた計測。マテリアルの値を変える経路は未計測）。`revision` が進むたびに `material.files` が editor へ送られる（`tellChange`）。
- instance ごとの `MeshMaterial`（112 B）の `rm.z` / `rm.w` は未使用。
- `emissive` は上限の無い vec3 なので、組み込みの発光を MIDI で動かす口が無い。

## 設計

### D8 live param `material.<id>.<param>`

- 優先順: 宣言の既定 < ファイルの `values` < live param < entity の `color` / `params` < script / timeline の entity への書き込み。entity が自分の値を持つ mesh には live は効かない。
- set の寿命は `MaterialEntry` に合わせる（一度読んだマテリアルは、使われなくなっても残す）。`referenced` に合わせると、script や timeline がマテリアルを切り替えるたびに live の値と track の解決が失われ、読み込み待ちの間に前の見た目がファイルの値へ跳ぶため。
- ファイルの値へ戻すのは Restart とシーンを開いたときだけ。ファイルを編集したら、変わった param だけを live へ書く。
- 値を 2 つに分ける。描画用（live 込み。packer と出力側の timeline の base が読む）と、ファイルの値（`material.files` と `tellChange` の key が読む）。live の変更は `dirty` を立てず、該当 entry と描画用の revision だけを進める（つまみを動かす間に送信や `material.apply` の待ちを起こさないため）。
- 型: `color` は `vec3`（0〜1、sRGB のまま）。live param の `color` 型（線形）は使わない。vec4 は post と同じく float 4 つに割る。
- 置き場は `host.post.registry`（MIDI、timeline、session、script の `resolveParam` が読む）。`addPostPassSet` を名前に依らない形にして共用する。
- `default` のファイルが無くても、使う mesh があれば `material.default.*` を組み込みの値で登録する。
- ページの再読み込み: 再読み込み後の最初の同期で使われているマテリアルにだけ前の live の値を戻す。Restart で捨てる。
- 改名: `shared/project-doc-folders.ts` の material に `params: 'material'` を足す（MIDI、track、削除の警告が post と同じ経路で動く）。

### D9 編集画面

- `SelectionItem` に kind `material` を足す。共通の選択に入れるのは Project パネルの click と Enter だけ。矢印キーと Tab の通過では入れない（Project パネルは focus と選択が同じなので、つなぐと通過だけで mesh の選択が外れる）。改名では選択が追従し、削除で外れる。
- mesh の Inspector の Material の行に「Edit」を置く。
- 中身: Shader のファイル名と Code タブで開くボタン（shader の差し替えは入れない）、組み込みの行、宣言した param の行、使っている mesh の数。ファイルに無い値は薄く出し、「既定に戻す」でキーを消す。
- 行にはファイルの値を出し、live の値が違うときだけ併記する（Q-M5）。live の値は `hud.tick`（4 Hz）で既に届いている。ドラッグは表示中の live の値から始める。Esc ではドラッグ前の live の値へ戻す。timeline が動かしている行は「Driven by timeline」の印を付けて編集不可にする（entity の行と同じ）。
- mesh の `+ Track` と Record の最初の key も live 込みの値から取る。
- undo: focus が Inspector の中にあり、選択が `material` のときだけ、その文書を戻す（VFX パネルと同じ決め方）。

### D9b 編集の store と口

- 文書の種類に依らない小さい store（順番待ち、入力値の保持、リンク切れ、ドラッグ）を新しく書き、マテリアルを最初の利用者にする。`vfx-stack/store.ts` は式・stage・module と一体なので触らない。
- 口は `doc.call {api: 'material', ...}` と、変更の通知 `doc.changed {api, name, rev}`（API や外部の編集を画面に反映するため）。post は後から足す。

### D10 発光の強さ

- 組み込みの値に `emissiveIntensity`（float、既定 1、0〜10）を足す。詰めるときに `emissive` へ掛けるだけにし、シェーダーの取り決めは変えない。`intensity` にしないのは、ユーザーの GLSL が同じ名前を宣言しているとコンパイルエラーになるため。
- ファイルの version は 1 のまま（古いビルドは警告して無視する）。

### D11 `rrMidi(i)` / `rrAudio(i)`

- `surface()` にはつながない（統括の決定）。宣言した param に MIDI を割り当てれば同じことができ、後からつないでも互換は壊れない。

### D12 色の印

- 宣言の param に `"ui": "color"`（vec3 だけ）を足す。値は線形で保存し、画面が hex と変換する。シェーダーへ渡る値は変わらない。
- 対象は material と post の宣言。VFX は既に別の色の印を持つので、`ui` を書いたら誤りにする。

## タスク

| id | 内容 | 受け入れ条件 | 依存 |
|---|---|---|---|
| M3a | D8 | CC で roughness が変わり、自分の値を持つ mesh は変わらない / param track が動かし Stop で戻る / 使用→未使用→使用で値と track が残る / 読み込み待ちで見た目が跳ばない / Restart と再読み込みの規則 / 改名で割り当てが切れない / 値の変更で pipeline を作り直さず `material.files` も送らず `material.apply` も待たない / player で track が動く / 1000 個 × 16 マテリアルの計測 | なし |
| M3b | D9b（画面なし） | vitest: 順序、ドラッグ、Esc、失敗、リンク切れ、外部の変更の通知 | なし |
| M3c | D9 | ファイルを選ぶ → ドラッグで 2 個の mesh が同時に変わる → 離すと 1 回保存 → undo で戻る / Esc / 出力が未接続の表示 / 外部の変更に追従 / 選択中の改名と削除 / Timeline に focus があるときの Cmd+Z は timeline のまま / `design-ref.spec.ts` | M3a、M3b |
| M3d | D10 | 既存のシーンの見た目が変わらない。MIDI で光る | M3a |
| M3e-1 | D12 の reader と型（Rust） | int / float に付けると行つきのエラー。player が読める | なし |
| M3e-2 | D12 の色見本、`emissiveIntensity` の行 | mesh とマテリアルの両方の画面に出る | M3c、M3d、M3e-1 |

並列: M3a、M3b、M3e-1。M3a と M3b はどちらも `host/engine-service.ts` を触るので、M3b は `host/output-boot.ts` 側の別ファイルに書き、呼び出し 1 行だけにする。マージは M3a が先。最後に最終レビュー 1 回と `harness check --full`。

## 外すもの

ポストパスの値の画面、shader の差し替え、テクスチャ、SDF（M4）、プレビュー球、金属の映り込み（環境マップ）、球の分割数。

## 回答済みの質問（ユーザー 2026-12-24、4 つとも推奨案）

- **Q-M4** Project パネルでマテリアルを選んだとき: Hierarchy の選択を外し、Inspector をマテリアルに切り替える。click と Enter だけ。落選: mesh の選択を残して中に出す（同じ名前の行が 2 組並ぶ）。
- **Q-M5** MIDI / timeline が動かしている値の見せ方: ファイルの値と今の値を併記する。落選: ファイルの値だけ（ドラッグの開始で絵が跳ぶ）。
- **Q-M6** 発光の強さ: `emissiveIntensity` を組み込みの値に足す。落選: 足さず GLSL で宣言する。
- **Q-M7** 色見本: M3 に入れる。落選: 後にする。

## 決定ログ

- 2026-12-24: 計画を確定。機械の負荷が高いので、M3a と M3b を並列で始め、M3e-1 はその後にする。
- 2026-12-24: M3b（73d84117）、M3e-1（02856a98）、M3a（79eabe07）をマージ。`reschemaParamSet` が timeline の持つ値をファイルの値で上書きする不具合（ポストパスと VFX にもあった）を M3a で修正した。1000 個 × 16 マテリアルを毎フレーム動かしても p50 8.3 ms / p95 9.2 ms で静止時と同じだったので、部分的な詰め直しは入れない。
- 2026-12-24: M3c と M3d を並列にする。`emissiveIntensity` の行（mesh とマテリアルの画面）は M3e-2 に移し、M3c と M3d が `inspector/` で重ならないようにした。`doc.call` の実機の e2e は M3c で確かめる。
- 2026-12-24: M3d（71123445）と M3c（d4e36e27）をマージ。M3c の行は「欄 = live の値、違うときだけ横にファイルの値」にした（D9 の文の逆。ドラッグは欄の値から始まるので、live の値から始めるには欄が live を持つ必要がある）。timeline が持つ param の id を `hud.tick` の `held` で editor に送る。
- 2026-12-24: M3e-2 を開始。その後に最終レビューと `harness check --full`。
- 2026-12-24: M3e-2（f9136c05）をマージ。最終レビューは 2 本（仕様、並行性）。重大 0、高 1（MIDI パネルの割り当て先の一覧にマテリアルの値が出ず、`project.json` を手で書くしかなかった）、ほかは中と低。
- 2026-12-25: 指摘の修正 M3R1（ad0ec3ee、画面と MIDI）と M3R2（51e1e9dd、live の値と保存）をマージ。決めたこと: (1) 行の「⋯」に「Save the live value to the file」と「Back to the file's value」を足した。つまみで決めた値をそのままファイルに書く方法が無かったため。(2) session に残すのは、ファイルの値と違う live の値だけ。同じ値も残すと、出力を閉じている間のファイルの変更が隠れる。`post.<id>.*` も同じにした。(3) ドラッグ中にファイルの値が変わったら、Esc はその新しい値に戻す。始めから live の値がファイルと違うドラッグは、始めの live の値に戻す。(4) `material.files` に `shaderProblems` を足し、宣言が同じままのシェーダーのエラーも editor に伝える。
- 2026-12-25: 直さずに残したものは `docs/tech-debt.md` の「Materials: what the M3 review left open」。検査: M3R2 と `stage4`（M3R1、PL1 を含む）を合わせた 8870c74d で `--since ad0ec3ee` が pass=21 fail=0 skipped=4。マージ後の中身はこれと同じ。
- 途中の `--full`（2026-12-24、実行中に `stage4` が 194ddbef の前後から 877ecefb へ動いた）は pass=24 fail=1。落ちたのは `project-picker.spec.ts` で、一覧の読み込みを待たないテストの書き方が原因。M3R2 で直した。
- 未確認: 実機の MIDI 機器と iPhone remote からの操作、マテリアルの画面の design-ref の画像（無い）、矢印キーと Tab で選択が変わらないことのテスト（無い）。
- 2026-12-25: 修正後の `--full`（be7854d0 で開始）は pass=24 fail=1。e2e は全部通った。落ちたのは vitest の 4 件で、どれも RD1 のテスト。検査の途中で RD1（cbedec07）が `stage4` に入り、新しいテストと古いコードが混ざったため。cbedec07 で該当の 3 ファイルを回し直すと 33 件とも通った。途中で中身が変わったので、1 つの commit に対する全部の検査としては、次の `--full`（SV1、RD1、MS1、UD1、FP1 の後に別セッションが回す）で確かめる。
