# VFX の複数 instance の続き: 色見本・上書きの印・MIDI の割り当て

状態: 完了（2026-12-23、VO1 / VM1 を stage4 に merge）。前の計画: `docs/plans/completed/vfx-entity-instances.md`、`docs/plans/completed/free-particles-unify.md`。push しない。

## 決定（ユーザー、2026-12-23「諸々ok」= 推奨案）

- 複製しても `spawn seed` は変えない。動作中に seed を変えても粒子を置き直さない（今のまま）。
- 色を色見本つきの欄にする（VO1）。
- 上書きした行の印を強める（VO1）。
- 2 つ目以降の free-particles も MIDI の画面から割り当てられるようにする（VM1）。保存データの追加を含む。

## VO1: 色の欄と上書きの印

- module の定義が「この 3 つの param は 1 つの色」と宣言する（`OutputFreePoint` の slow / fast、`SetColor`）。**param の id・型・保存の形・timeline と MIDI の割り当て先は変えない**。まとめるのは表示と編集だけ。
- 行は kit の `ColorField`（sRGB の hex）+ 強さの数値欄。値は linear で 1 を超えうる: 強さ = max(1, 最大の成分)、hex = 色 / 強さ。hex を変えても強さは残り、強さを変えても色味は残る。値を触らずに確定しても保存値は変わらない（往復の丸めで書き換えない）。
- R / G / B の各行は、色の行の下に開閉できる形で残す（key の印、live 値、個別の上書き、Write to effect file、MIDI の確認のため）。
- 1 回の色の変更（ピッカーのドラッグ全体を含む）は 1 undo。ドラッグ中は今の数値欄と同じ preview、Esc で元に戻る。
- Inspector の Particles の行と VFX パネルの param の行の両方。VFX パネルで R / G / B のどれかが bind / 式なら色の欄は編集できず、理由を示す。
- 上書きの印: 一目で上書きと分かる強さにする。色だけに頼らない。行の高さと欄の位置は状態で動かさない。`docs/design/guidelines/` に従う。VFX パネルの既存の輪の点と意味をそろえる。

## VM1: MIDI の slot に param を割り当てる

- 保存先: `project.json` の `settings.midi.targets`（任意）。既定（`midi/targets.config.json`）と違う slot だけを持つ: `{ "<slot 0..15>": "<param id>" | null }`。無ければ今と同じ動作。CC → slot の対応（localStorage、機械ごと）は変えない。
- 落選: localStorage（entity の id は project のものなので、別の project や機械で意味を失う）、scene（MIDI の割り当ては scene をまたいで使う）。
- MIDI パネルの slot の行で割り当て先を選ぶ・既定に戻す・外す。候補は今の `bindable`、既定の割り当て、動いている全レーンの Throttle と float / int / bool / enum の param（entity 名で示す）。
- 出力側（`stage3-runtime.ts`、`engine-service.ts` の panic / reset / restart）と、Show のデッキ、Inspector の MIDI slot の表示が同じ実効の割り当てを使う。変更は再起動なしで効き、値は knob が動くまで飛ばない（今の「slot の値が変わったときだけ書く」規則）。
- 割り当て先の entity が今の scene に無いときは、その slot は何もせず、行に「今の scene に無い」と示す。割り当ては消さない。壊れた値はその slot だけ既定に戻して理由を出す。
- 既定の `vfx.free-particles.throttle` は今までどおり最初の entity。

## タスク

| ID | 内容 | 主なファイル |
| --- | --- | --- |
| VO1 | 色の欄、上書きの印 | `inspector/ParticlesOverrideRows.tsx`、`inspector/particles-overrides*`、`vfx-stack/ParamRows.tsx`・`model.ts`、`kit/`、`packages/vfx/src/blocks*.ts` |
| VM1 | MIDI の割り当て | `midi/**`、`inspector/MidiRows.tsx`・`inspector-model.ts`、`show/**`、`stage3/stage3-runtime.ts`、`host/engine-service.ts`、project の設定の読み書き |

## 決定ログ

- 2026-12-23 VO1: 強さは値から計算すると、強さ 4 で暗い色を選んだときに値に残らない（最大の成分が 1 に近いと強さ 1 の明るい色と同じ値になる）。値がユーザーの入力のままの間は入力した hex と強さを画面側で覚えて表示し、値が外から変わったら計算し直す。保存の形は変えない。落選: 強さを保存する（保存の形が変わる）。
- 2026-12-23 VO1: Inspector では、エフェクトファイルで bind / 式の成分は live param でないので、色の行を作らず残りの成分を数値の行で出す。VFX パネルでは色の欄を使えない状態で出し、どの成分が原因かを示す。
- 2026-12-23 VM1: 自分で割り当てた slot は、その entity だけを指す（同じ effect の別の entity には移らない）。既定の割り当ては今までどおり effect を動かす entity に付いていく。
- 2026-12-23 VM1: VFX レーンの enum の param は宣言が `midi: false`（`packages/vfx/src/lane-params.ts`）なので候補に出さない。上の設計の「enum」はこの点だけ外した。iPhone リモートの既定のページ（`remote.json` が無いとき）は組み込みの既定の割り当てのまま。
- 2026-12-24 VR1: Inspector の上書き済みの数値の行で、ダブルクリック / Backspace / Delete をメニューの「Revert to effect value」（Throttle は「Revert」）と同じ操作にする（ユーザー承認）。上書きのキーを scene から消し、1 undo。上書きの無い行では、live 値がずれていても何もしない（メニューの Revert も使えない状態）。R / G / B の行は保存の形が param ごとに 1 キーなので、その成分の上書きだけを消す。
  - effect の値は `vfx.live` の答えに無い（上書きがあると宣言の default が上書きの値になる）ので、上書きのある entity を表示している間だけ Inspector が `vfx.get` で読む（`vfx-stack/effect-values.ts`）。落選: `vfx.live` に effect の値を足す（2 Hz の答えが大きくなり、出力側の変更も要る）。
  - 表示中の値が effect の値と同じときは、vernia-ui が `onChange` を呼ばないので数値の欄からは消せない。メニューで消す。落選: `defaultValue` に NaN を渡して必ず呼ばせる（vernia-ui の仕様に無い使い方）。
  - VFX パネルの Throttle は上書きではなく live 値を動かす行なので変えない。
