# free-particles を通常の VFX レーンに統合する（vfx-entity-instances の C）

状態: 採用 r2（2026-12-23）。2026-12-23 完了（FU1〜FU4、最終レビューの修正 FR1 / FR2）。ユーザーの決定（2026-12-23）: 実装まで進める。stage 1 の表示と既存の MIDI / timeline の割り当ては保つ。小さな判断は推奨で進めて決定ログに書く。保存済みデータの形を壊す変更は止めて聞く。
パスの省略: `R/` = `apps/desktop/src/renderer/src/`、`V/` = `packages/vfx/src/`。

## 目的

effect `freeParticles` のまま particles entity を複数置き、それぞれ色・位置・Throttle を変えて保存できるようにする。

## いまの構造

- 粒子は stage 1 の `Engine` が 1 本だけ持ち、step する（`R/engine/engine.ts`）。Stage 3 は `FreeParticlesPass` が Engine のバッファを借りて描く（`V/free/free-pass.ts`、`R/stage3/stage3-runtime.ts`）。
- `particles.lane = 'free-particles'` の entity は `vfxInstancesOf` が除外する。有効な entity が在るかどうかだけを見るので、2 つ置いても粒子は 1 つ。
- `acceleration()` の本文は function `free-particles.acceleration`。Engine が compile して差し替える。`midi[]` / `resolution` は Engine が module の `host*` param に毎フレーム書く。
- Stage 3 の Throttle は描く個数（`count × throttle²`）と Engine の停止にだけ効く。

## 決めたこと

Stage 3 では全 entity を通常のレーンにする。Engine は stage 1 の表示だけに残す。

- **instance**: `vfxInstancesOf` の既定は今のまま（`free-particles` を除く）。Stage 3 だけが引数で含める（timeline と MIDI の呼び手を変えないため）。
- **最初の entity**: scene 層 → runtime 層の階層順で最初の `freeParticles` entity（`enabled: false` も数える）。
- **`vfx.free-particles.*` は別名にする**: 最初の entity の ParamSet を、`vfx.<entity id>` に加えて `vfx.free-particles` でも登録する。値は 1 か所だけなので、Restart・開き直し・timeline の hold で食い違わない。
  - `world.*` は `vfx.free-particles.world` の小さな set に分ける。id は今と同じになる。
  - `pointSize` / `opacity` は `OutputFreePoint` の param を指すよう id を読み替える。
  - 落選: 互換用の ParamSet から値を転送する。Restart が「0 に戻す」を後から転送し、保存した Throttle を消す。
- **`world.*` と anchor**: `freeParticles` の全レーンに共通の行列にする（model = world.* の行列 × entity の world 行列）。2 つ目も 1 つ目と同じ場所と大きさから始まる。
- **Throttle**: `OutputFreePoint` は slot 番号が `capacity × throttle²` 未満の粒子だけを描く。落選: alive の先頭から N 個を描く。一覧の並びが毎 step 変わり、ちらつく。
- **def と module の出どころ**: `freeParticles` のレーンは専用に持つ。def は `freeEffect.def`、module は最後に applied になった compile 結果（無ければ既定の fixture）。effect ファイルを別に読み込まない（applied の本文が module ファイルの本文で上書きされるため）。作り直しは `rebuildEffectLanes`。
- **`acceleration()` の Apply / VFX パネルの編集**: Engine と全レーンの両方に効く。粒子は保つ。compile は 1 回。複製した effect は追従しない（今と同じ）。
- **`host*` param**: 毎フレーム各レーンへ書く。Inspector・`vfx.live`・上書きの一覧からは隠す。
- **古いファイル**: `vfx/freeParticles.vfx.json` の render が以前の出荷値（`{"id":"out","module":"OutputPoint"}`、params 無し）と一致するときだけ、読むときに `OutputFreePoint` として扱う。ファイルは次の編集まで書き換えない。
- **Engine の停止**: Stage 3 を開いている間は止める。device の復旧で runtime を作り直した直後も止め直す。
- **HUD**: 最初の entity の行は `free-particles` の 1 行だけにする。
- **`burst`**: `freeParticles` のレーンでは無視する。

受け入れる変化:

- Stage 3 の粒子は stage 1 と別のシミュレーションになり、Stage 3 を開くと spawn から始まる。
- Stage 3 を開くと、既定の scene でも GPU メモリが約 92 MB 増える（1M 粒子のプール 1 本）。
- 1M の step と描画は、起きている entity の数だけ増える。

落選案: Engine のレーンを無くして完全に 1 本化する。Engine の apply 経路と stage 1 の e2e を作り直すことになり、G2c の計測（tech-debt）も終わっていない。別の計画に残す。

## タスク

| ID | 内容 | 触るファイル | 受け入れ条件 | 依存 |
|---|---|---|---|---|
| FU1 | `vfxInstancesOf` の引数、最初の entity を求める関数、古い render の読み替え、`OutputFreePoint` の slot での間引き、`host*` を隠す、`pointSize` / `opacity` の id の読み替え | `packages/scene/src/vfx-instances.ts`、`V/{effect-file,codegen,lane-params}.ts` | vitest で各規則。既定の呼び方の結果は変わらない | VI1c、VI3 |
| FU2 | `freeParticles` のレーンの def / module の出どころ、Apply と effect の編集で全レーンを作り直す、`host*` を書く、`vfx.get` / `vfx.list` の `lanes` が entity id を返す | `R/host/{engine-service,free-particles-effect,free-particles-apply}.ts`、`R/stage3/vfx/{active-layer,vfx-docs-boot}.ts`、`R/stage3/stage3-runtime.ts` | effect ファイルの無い project でもレーンが出る。Apply の後に古い本文へ戻らない。player は compile せず fixture を使う | FU1 |
| FU3 | 全 entity を通常レーンにする。`FreeParticlesPass` を外し、Engine を止め、別名と `world.*` の行列、HUD、VFX パネルの Throttle、test hook をつなぎ直す | `R/stage3/**`、`R/vfx-stack/panel-model.ts`、`V/free/free-pass.ts`、関係する e2e | stage 1 の e2e（stage1 / stage1-ux / particles / restart）が変更なしで通る。`vfx.free-particles.throttle` の MIDI と `params.set` が最初の entity を動かす。保存した Throttle が起動・Restart・device の復旧の後も残る | FU2 |
| FU4 | e2e（`free-particles` の entity 2 つ、色・位置・Throttle が違い、開き直しても同じ）、負荷の前後比較、docs（architecture、0043 の追記） | `apps/desktop/e2e/`、`docs/` | e2e が通る。計測できなければ未証明と書く | FU3 |

FU2 と FU3 は続けて取り込む。FU2 だけの状態では見た目は変わらない（レーンはまだ出さない）。

## 決定ログ

- 2026-12-23: 下書き r1（Fable）→ 反証レビュー（Fable、高 4、中 8、低 4）→ r2。転送を別名に、alive の先頭 N 個を slot での間引きに変えた。「2 つ目以降だけ通常レーン」の中間状態は、最初の entity を切ると二重に描かれるので通らない。
- 2026-12-23: FU1 を取り込んだ。`OutputFreePoint` の間引きは effect の複製にも効くので、複製でも Throttle が描く個数を決める。Throttle 0 の `burst` は何も描かない（Throttle の意味に合わせた）。
- 2026-12-23: 以前の出荷値のままの `freeParticles.vfx.json` は、`vfx.get` と VFX パネルにも `OutputFreePoint` と見せ、最初の編集でそのまま書き出す（FU2）。落選: ファイルの `OutputPoint` を見せる（param を 1 つ変えると読み替えの条件から外れ、白い点に戻る）。
- 2026-12-23: FU2 を取り込んだ。`audio[8]` は今の Engine でも 0 のままなので、レーンにも 0 を渡す。
- 2026-12-23: web player の書き出しに `vfx/freeParticles.vfx.json` を含める（FU4）。FU3 の後は player にも free-particles が出るため。落選: 含めない（編集した effect が出荷値で再生される）。
- 2026-12-23: FU3 を取り込んだ。計画と変えた点と、計画に無かった点:
  - 別名は ParamSet の二重登録ではなく、id 単位の別名（`setParamAliases`）にした。一覧と保存には entity 側の id だけが出る。以前のセッションの `vfx.free-particles.*` の値は、復元のときに最初の entity へ移す（entity 自身の値があればそちらを使う）。
  - 行列は `entity の world 行列 × world.*`。entity を動かす・回す・拡大するとまとまりごと動く。上の「world.* の行列 × entity」は誤り。
  - Stage 3 を開いている間、stage 1 の canvas には粒子を描かない。`failure.spec.ts` の「開いたまま stage 1 も描く」の確認を、「開いている間は粒子が止まり、閉じると描かれて動く」に変えた（受け入れ条件どおり）。
  - free-particles の entity を動かしてある以前の scene は、Transform が効くようになり見た目が変わる（Console に 1 回だけ警告）。
  - 負荷の前後比較は未計測（FU4 で行う）。
- 2026-12-23: FU4 を取り込んだ。書き出しは project に `vfx/freeParticles.vfx.json` があるときだけ含め、無ければ出荷値で再生する。書き出し形式のバージョンは変えていない。player が compile なしで編集済みの effect から始められるよう、`EngineServiceDeps.freeEffect` を足した。負荷の前後比較は、比較元（`82a622a6`）を計測したときの load が 7.6〜8.4 だったため結果なし（`docs/tech-debt.md`）。
- 2026-12-23: 最終レビュー（設計と保存値、実行時と GPU、操作と API の 3 体）。高 0、中 9、低 15（重なりを含む）。直したもの: 起きているレーンを消すとそのフレームの描画が捨てられる、Stage 3 を開く途中の失敗で stage 1 が止まったままになる、最初の step の `resolution` / `midi[]` が 0、step の無いフレームでの差し替え（FR1）。複数選択での Inspector の古い値、キーの印が別名の track を見ない、動いていない理由と上書き中の表示、Duplicate as... の切り替え、文言（FR2）。
- 2026-12-23: 直さず `docs/tech-debt.md` に残したもの: 2 つ目の free-particles を MIDI の画面から割り当てられない、色が数値の欄 3 つ、Throttle 0 でも 1 つ約 92 MB、scene を毎フレーム書く間のレーン同期。FU3 前後の負荷は計測した（約 75 → 104 fps、`docs/tech-debt.md`）。
- 2026-12-23: ユーザーに聞くもの: entity の複製で `spawn seed` を変えるか（今は同じ値なので、同じ場所に重なって 1 つに見える）、動作中の seed の変更で粒子を置き直すか（今は reset まで変わらず、説明文だけを足した）。
