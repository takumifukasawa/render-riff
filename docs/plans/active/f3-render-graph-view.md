# F3 Render graph view（E3）— 下書き r2

r2（2026-12-21、レビュー）: r1 の主張をコードと照合し、revision 方式を「見えている間だけ 2 Hz で取り直す」に替え、view ごとの実行状況・失敗の内容・古い時間の扱い・compute の未計測を足し、Q-F33 の前提の誤りを直し、Q-F37 を F4 G5 に移し、Q-F38 / Q-F39 を足し、タスクの依存を組み直した。

回答（ユーザー 2026-12-21）: Q-F31 (a) 表 / Q-F32 (a) 独立パネル / Q-F33 (a) 既定のレイアウトに入れない / Q-F35 (a) 平均だけ / Q-F38 (b) compute を計る。Q-F34 (a)・Q-F36 (a)・Q-F39 (a) は推奨どおり（統括が決定、異論があれば戻す）。

下書き 2026-12-21（統括）。`stage5-roadmap.md` の F3 行（「グラフのパスとリソースを表示する。Frame Debugger はすでにパスごとに 1 フレームを見せている」）と順序 4（F3 と F5 は独立、並行してよい）から。ユーザーの回答の前なので、ここに決まったことは無い。回答後に決定記録を 1 つ書き、本計画の受け入れ条件とタスクを確定する。`R` = `apps/desktop/src/renderer/src/`、`RG` = `packages/render-graph/src/`、`S` = `apps/desktop/src/shared/`。

## 目的

レンダーグラフの構造（パス、リソース、読み書きの辺）と、いま動いている状態（パスごとの GPU 時間、動的解像度の active rect、どの view がどのパスを回しているか）を 1 つのパネルで見られるようにする。グラフはコードのまま（0011 #10、0043 #9）で、このパネルから並べ替えや追加はしない。F4 G5 で挿入点に足されたパスもここで見える（`f4-node-graph.md:86`、`:120`）。

## コードで確かめた前提（r2）

- view は 3 つとも出力側の 1 つの `RenderHost` に登録される: `game`（`R/stage3/view/stage3-view.ts:189`、`:895`）、`scene`（`R/stage3/view/scene-view.ts:85`、`:471`）、`game-tab`（`R/stage3/view/game-tab-view.ts:43`、`:206`）。グラフは 1 つで、出力側に聞けば全 view が分かる。
- `self.views` は `HostView`（`render-host.ts:160-200`、関数を持つ）で、`graphToJSON` が受け取る `View` ではない。`View` はフレームごとに `renderGraphRenderHost`（`render-host.ts:931-977`）の中で作られ、そこで `exclude` に `encode` / `encode-raw` / `encode-fxaa` / `present-monitor` の入れ替えが足される（`:953-957`）。r1 の「`self.views` を渡す」はそのままではできない。
- view が回すパスは、グラフの関数を呼ばずに変わる: Scene view の Show Flags（`HostView.exclude` は毎フレーム読まれる、`render-host.ts:181-185`）、Scene view のポスト off（`queues`）、`aa.fxaa`、モニター窓の開閉、panic bypass（`:988`）。r1 の `revision`（グラフを変える関数の中で加算）ではこれらを拾えない。
- GPU タイマーの記録は消えない: `passTimerStats`（`RG/timers.ts:210`）は一度計ったラベルを残すので、off にしたパスや閉じた view の `<view>/<pass>` が最後の平均のまま HUD に載り続ける。
- `compute` フェーズ（フレームに 1 回、view に属さない、`RG/graph.ts:513-527`）には GPU タイマーの印が無い。印は `encode` の後だけ（`:575`、`:589`）。`<view>/<pass>` の時間に compute（VFX lane のシミュレーションなど）は入っていない。
- 失敗は 2 種類ある: `encode` / `compute` の例外はパスを無効にする（`failed: true`）。`prepare` / `prepareFrame` の例外は無効にせず毎フレーム飛ばす（`RG/graph.ts:397-405`、`:569-572`）。今の `GraphJSON` には後者もエラー文も出ない。
- リソースは pooling / aliasing をしない（0011 #10、`RG/resources.ts:7`）。宣言 1 つ = view ごとに GPU オブジェクト 1 つ（`scope: 'global'` は全 view で 1 つ）。view のどのパスも使わないリソースはその view では確保されない（`RG/graph.ts:534-536`）。
- 動的解像度は target の大きさを変えず、描く範囲（active rect）だけを縮める（`RG/view.ts:19-24`）。最後に回ったときの active rect と render size は view 名ごとに `g.lastActive`（`RG/graph.ts:215`、`:533`）に残っている。Scene view は対象外（`HostView.dynamicResolution`、`render-host.ts:174-178`）。
- `graphJSONRenderHost`（`render-host.ts:927-929`）の `views` は「最後のフレームで回った view」の意味で test hook が使っている（`R/host/graph-test-hook.ts:298`）。意味を変えると hook が壊れるので、F3 用は別の関数にする。

## 受け入れ条件

- A1 パネルを開くと、グラフの全パスがグラフの順（queue の順）に並び、各パスの queue、reads / writes、状態が見える。
- A2 各パスに view（`game` = 出力、`game-tab` = Game view タブ、`scene` = Scene view タブ）ごとの印が付く。回していない view には理由が出る: 対象外（パスの `views`）/ queue off / exclude / off / failed。登録されていない view の列は出ない。
- A3 各パスの GPU 時間が view ごとに 4 Hz で更新される（`<view>/<pass>` の rolling mean 16 フレーム）。その view がいま回していないパスは古い値を出さず「—」にする。TBDR で合計が過大になる注記（S402）を出す。timestamp-query が無い環境では「—」と理由を出す。compute を持つパスには「compute は含まない」印を出す（Q-F38 で計るなら数字に替える）。
- A4 view の帯に、render size、resolution scale、実際のレート（HUD の `viewFrames` の差から fps）、動的解像度の対象か、active scale と active rect（例 `1440×810 / 1920×1080, 0.75`）が出る。Scene view は「動的解像度の対象外」と出る。
- A5 リソースごとに format・大きさ・scope（view / global）・external と、書くパス → 読むパスの辺が見える。帯は「最初の書き込みから最後の読み込みまで使われる区間」で、メモリの再利用を意味しない（aliasing は無い）と凡例に書く。`validateGraph` の警告（書かれる前に読まれる texture）がそのパスの行に出る。
- A6 パネルを閉じている間、出力側に増えるのは「回った view 1 つにつき `Map.set` 1 回（割り当て無し）」だけで、JSON の組み立て・IPC・HUD の項目は増えない。editor 側は何も増えない（下の「性能」）。
- A7 AI が MCP から同じ内容を JSON で読める（`graph.get`）。
- A8 グラフまたは view の実行内容が変わる（パスの追加・削除・有効化、失敗、view の開閉、Show Flags、FXAA、panic、F4 のポストのファイル追加）と、開いているパネルが 1 秒以内に追従する。
- A9 失敗したパスの行に、フェーズ（prepare / encode / compute）、エラー文、回数が出る。

## 何を見せるか

- **パスの列**（主表示）: グラフは線形で並べ替えが無い（0011 #10）ので、上から下へのリストにする。queue ごとに見出しを付ける（`R/frame-debugger/model.ts:244` の `groupByQueue` と同じ区切り方。あちらは `GraphCapture` を受け取るので、`GraphJSON` 用は F3-3 で書く）。1 行 = 1 パス: 名前、view ごとの印と GPU ms、状態（off / failed / error）、警告。
- **リソースの列**（右側）: 列 = リソース、行 = パス。パスがそのリソースを書くセルに W、読むセルに R を描き、最初の書き込みから最後の読み込みまでを縦の帯でつなぐ（RenderDoc の Resource usage、UE の RDG Insights と同じ形）。これが辺の表示になる。既定は texture の列だけで、buffer の列は切り替えで出す（buffer はホストが書くものが多く、列が増えるだけになる）。view を 1 つに絞ったときは、その view が回すパスだけで帯を描く。
- **詳細**（選んだパスまたはリソース）: パス = queue、reads / writes、フェーズ（compute / encode）、view ごとの状態と理由、エラー、出所（WGSL ファイル、ユーザー関数。`appPassSource`、`R/host/frame-capture.ts:87`）。リソース = format、size（scale または固定）、mips、usage、scope、external、view ごとの実寸（size の指定 × その view の render size。editor 側で計算する）、その view で確保されているか。
- **view の帯**（上端）: A4 の内容と、panic（bypass / blackout）と post fallback の状態（HUD の `host.panic`、`host.postFallback`。bypass 中はポストのパスがすべて「exclude」になるので、理由を帯で示す）。
- **F4 の挿入点**: F4 G5 の設計で決める（下の Q-F37 の注）。

## 操作

- パスを選ぶ → 詳細を出し、そのパスが触るリソースの列を強調する。リソースを選ぶ → 書く / 読むパスの行を強調する。
- 「Frame Debugger で見る」（Q-F36）: game view のパスなら、Frame Debugger の Capture を走らせてそのパスを選んだ状態で開く。`game` が回していないパス（Scene view だけのギズモなど）ではボタンを無効にし、理由を出す（キャプチャは `FRAME_CAPTURE_VIEW = 'game'`、`R/host/frame-capture.ts:35`、`:98`）。キャプチャ側のパスは index で選ぶので（`selectPassFrameDebugger`、`R/frame-debugger/store.ts:108`）、名前から index を引く入口を足す。
- 出所のファイルを開く: Frame Debugger と同じ手順（`R/frame-debugger/FrameDebuggerPanel.tsx:241` 付近、`panel.show {id: 'code'}`）。
- 編集はしない。パスの有効 / 無効の切り替えを置くかは Q-F34。
- 表示の切り替え: view の絞り込み（すべて / 1 つ）、無効なパスを隠す、buffer の列を出す。
- Show レイアウトには置かない（0013: Show に developer readouts を置かない）。

## データの出どころ / API

- **構造（`RG`）**: `graphToJSON`（`RG/graph.ts:1075-1121`、型 `GraphJSON` は `:124-162`）に足す。どれも任意の項目で、`version` は 1 のまま。
  - `passes[]` に `phases`（`compute` / `encode` を持つか）と `error`（`graphErrors` の `phase` / `message` / `count`、無ければ省く）。
  - `views[]` に `activeScale` と `active`（`viewActiveRect`、`RG/view.ts:51`）。
  - `issues`: `validateGraph(g, views)`（`RG/graph.ts:365`）の errors / warnings。
  - `revision` は足さない（上の前提 3 つ目）。
  - 実装した型（F3-1、`RG/graph.ts` の `GraphJSON`）: `passes[].phases?: ('compute' | 'encode')[]`（持つフェーズを compute → encode の順で。`graphToJSON` は常に入れる）、`passes[].error?: { phase: PassPhase; message: string; count: number }`（`PassPhase` は `prepareFrame` / `compute` / `prepare` / `encode` / `afterSubmit`）、`views[].activeScale?: number`（`View.activeScale ?? 1`）、`views[].active?: ActiveRect`（`{x, y, width, height}`）、`issues?: GraphIssues`（`{ errors: string[]; warnings: string[] }`、`graphToJSON` に渡した views で検査）。
  - compute の時間（Q-F38 (b)、F3-1）: compute フェーズの前に開始の印 1 つ、各 compute の後に印 1 つを書き、`compute/<pass>` のラベルで `<view>/<pass>` と同じ `graphTimings().passes` に入る（CPU ms も同じラベル）。compute を持つパスがそのフレームに 1 つも回らなければ印は増えない。timestamp-query が無ければ `gpuMs` は null。
- **出力側（`R/host`）**: 新しい `describeGraphRenderHost(self)`。`graphJSONRenderHost` は変えない。
  - host に `lastViewByName: Map<string, View>` を足し、`renderGraphRenderHost` で view を作ったときに入れる（`render-host.ts:958-969`。すでに作っているオブジェクトの参照を置くだけ）。view を外すとき（`:829-834`）と device を作り直すときに消す。登録済みで一度も回っていない view は `ran: false` として名前だけ返す。
  - `graphToJSON(g, [...lastViewByName.values()])` の結果の各 view に、host だけが知る項目を足す: `ranLastFrame`（`lastViews` に居るか）、`divisor`、`dynamic`（`HostView.dynamicResolution` かつ `dynResOn`）。型は `HostGraphJSON`（`GraphJSON` を広げる）。
  - 実装した型（F3-2、`R/host/graph-describe.ts`。F3-3 の `R/render-graph-view/model.ts` の `HostGraphJSON` と同じ形）: `Omit<GraphJSON, 'passes' | 'views'>` + `passes[].source?: PassSource`（`GraphPass.source` と `appPassSource` を合わせたもの、無ければ省く）+ `views[].ranLastFrame` / `divisor` / `dynamic`。`views` は登録順の全 view。回ったことのある view は最後に回ったときの値、一度も回っていない view は `HostView` から作った普通の項目（resolution、renderSize、queues、exclude、`passes: []`、`ranLastFrame: false`）。view がパスを回さない理由は JSON に載せず、`passSkipReason(pass, view)`（`'failed' | 'off' | 'not-in-view' | 'queue-off' | 'exclude'`、この順に判定。host の encode の入れ替えと panic bypass は `exclude`）で JSON から求める。`issues` は `lastViewByName` の view で検査する。 **protocol の返り値は別の型**: `graph.describe` の res は DTO `GraphDescribe`（`R/host/protocol/graph-describe.ts`。X1 の C4 で protocol は renderer の型を import できず、C5 で editor から見えるコードに `wgsl` の名前を書けない）。`HostGraphJSON` と同じ形で、`passes[].source` だけが `{ shaders?: {language, path}[]; functions?: string[] }`（言語付きのファイル）になる。handler が `graphDescribeOf` で変換する。F3-4 は `source.shaders` を読む（`model.ts` の `source?: PassSource` に合わせるには `model.ts` 側を DTO の形に替えるか、決定記録を付けて X1 の baseline を増やす）。
  - 新しい request `graph.describe {} -> HostGraphJSON | null`（`R/host/protocol.ts:286` の `frameDebugger.capture` の隣、handler は `R/host/engine-service.ts:774` の隣）。出所は editor 側で `appPassSource` を引けないもの（ユーザー関数の割り当て、`engine-service.ts:775-781` の `functionsOf`）があるので、handler でパスごとに `source` を足す。
- **取り直し**: パネルが見えている間だけ、`hud.tick` 2 回に 1 回（2 Hz）`graph.describe` を呼ぶ。返ってきた JSON を前回と文字列で比べ、違うときだけ行と列を作り直す。HUD に項目は足さない。
- **時間**: 4 Hz の `hud.tick` にすでに入っている `engine.host.timings.passes`（`hostTimings`、`render-host.ts:259-270`、`name` = `<view>/<pass>`）。Developer パネルの `TimingsControl`（`R/ui/TimingsControl.tsx:7`）と同じ読み方をする。`views[].passes` に無い組は表示しない（古い値）。
- **レート**: HUD の `host.viewFrames`（`render-host.ts:1114`、登録済みの全 view）の差。HUD の `host.render.views` は最後のフレームで回った view しか入らない（`:1103`）ので使わない。
- **Frame Debugger と共有するもの**: 出所（`appPassSource`）だけ。`groupByQueue` と `resourceText`（`model.ts:269`）は `GraphCapture` の型を受け取るので、同じ見た目になる `GraphJSON` 用の関数を F3-3 に書く。

## 性能

- 閉じているとき: 出力側は回った view ごとに `Map.set` 1 回。`graph.describe` は呼ばれず、HUD は変わらない。パスの GPU タイマーはもともと常に動いている（`RG/graph.ts:589`、動的解像度の入力でもある）ので、F3 のために増えない。Q-F38 で (b) を選ぶと、compute を持つパス 1 つにつき timestamp の書き込みが毎フレーム 1 回増える（閉じていても増える）。
- 開いているとき: `graph.describe` が 2 Hz。40 パス・30 リソース・3 view で JSON は数 KB、組み立てはフレームの外（IPC の handler）で走る。描画は 4 Hz で時間の数字だけを差し替え、行と列は JSON が変わったときだけ作り直す。
- 測り方: 閉じた状態で `graph.describe` が 1 回も呼ばれないことと HUD の形が変わらないことを vitest で確かめる。開いた状態の予算は `npm run measure:budget`（`scripts/measure-budget.mjs`）の行 a を、パネルを開いた回と閉じた回で比べ、interval p95 の差が 0.5 ms 以内（0011 #24）であること。パネルを開いて回す入口が `measure-budget.mjs` に無いので F3-7 で足す。
- 測定結果（F3-7、2026-12-21、`node scripts/measure-budget.mjs --rows a,g --no-doc --no-build` を 5 回、各回で行 a（パネルを閉じる）→ 行 g（行 a と同じ構成 + Render Graph パネルを表示、`graph.describe` 2 Hz）の順。1920x1080、120 Hz、1 行 35 s = 5 s ウォームアップ + 30 s）。負荷は 4.1〜15 で、1 回目だけ高い（10.8〜15）。
  - interval p95（ms）a / g: 10.00/10.10、10.10/10.10、10.10/10.10、10.10/10.10、10.10/10.10。差 g − a は +0.1、0、0、0、0（中央値 0.0、最大 +0.1。rAF の刻みが 0.1 ms 単位なので +0.1 は 1 刻み）。予算 0.5 ms（0011 #24）に対して最大 +0.1 ms。interval の中央値は全 10 行で 8.30 ms。3 vsync 以上の interval は全 10 行で 0。
  - frame span p95（ms）a / g: 8.5/8.1、7.9/7.5、7.7/7.7、8.0/8.5、8.9/8.6。差 g − a の中央値 −0.3、範囲 −0.4〜+0.5（ばらつきの範囲内で、開いたことによる増加は読めない）。
  - GPU busy p95（ms、レーンの compute + ポスト。参考）差 g − a: −0.004、−0.012、+0.012、+0.016、+0.045（中央値 +0.012）。
  - editor 側（行 g のみ）: describe は 2.0 回/s（予定どおり）。editor ページの long task（50 ms 以上）は行 a / g とも 0 回、editor の rAF は 120.5〜120.8 回/s で差なし。
  - compute タイマー（Q-F38 (b)）は行 a にも入っている（閉じていても常時）。F3-7 では (b) 追加前との差は測っていない。パスごとの GPU タイマーはもともと常時動いており、行 a の GPU busy p95 は 0.55〜0.66 ms（負荷 4.5 の 3 回は 0.56〜0.60）。
  - compute タイマーの閉じた状態の費用（F3R M3、2026-12-22、`measure-budget.mjs --rows a --no-doc --no-build` を 5 組、各組で compute タイマー有り（現状）と無し（`graph.ts` の `timedComputeEncoder` を一時的に外した別ビルド。コミットしていない）を交互に 1 回ずつ。1 行 35 s）。**負荷が 16〜87（1 分平均、G0b が並行で走っていた）で、全 10 行が「LOADED」。値は負荷に支配され、差を判定できない。**
    - interval p95（ms）有り / 無し: 16.8/16.7、16.2/25.0、25.1/33.3、33.6/33.4、25.3/33.3。差（有り − 無し）+0.1、−8.8、−8.2、+0.2、−8.0（中央値 −8.0）。
    - GPU busy p95（ms）有り / 無し: 1.446/1.389、1.401/4.256、3.781/3.785、4.747/5.308、1.348/4.739。差 +0.06、−2.86、0.00、−0.56、−3.39（中央値 −0.56）。
    - frame span p95（ms）有り / 無し: 59.2/58.0、51.3/84.2、83.7/92.3、108.4/104.8、85.9/98.0。差 +1.2、−32.9、−8.6、+3.6、−12.1（中央値 −8.6）。
    - 読み: 有りのほうが遅い組は無かった（差が正の組は interval +0.1 / +0.2 の 2 組だけで、rAF の刻み 1〜2 つ分）。ただし負荷のばらつきが差より桁違いに大きく、「費用は 0.5 ms 未満」とは言えない。静かなマシン（負荷 4 未満）での再測定が要る。再測定の手順: `graph.ts:540` で `timedComputeEncoder` を外したビルドと現状のビルドを `out-e2e` に交互に置き、上のコマンドを交互に 5 回。
    - 表示: パスごとの値の揺れ（E2EFIX の period-3 パターン）はこの測定では見ていない。表は 2 桁のままにし、凡例に「パスごとの時間は目安（Apple GPU で揺れる）」を足した（`model.ts` の `LEGEND`）。1 桁表示への切り替えは、揺れを測ってから決める。
  - 言える限界: このマシン・この構成（3 レーン + bloom + tonemap、40 前後のパス、3 view 以下）で、パネルを開いても interval p95 は +0.1 ms 以内（5 回中 4 回は差 0）、editor の long task は出ない。これ以上の view 数・パス数・低い負荷余裕では測っていない。行 s（baseline）は同じ実行に入れていないので、A6 の判定行としては使っていない（開閉の差だけを見る）。
  - 閉じた状態の vitest: `host/graph-describe.test.ts`（回った view 1 つにつき `Map.set` 1 回、`graphToJSON` を呼ばない、HUD の項目が固定）と `host/engine-service.test.ts`（F3-2: HUD 4 tick、F3-7: 60 tick で describe を作らない、`hud.tick` の項目が全 tick で同じ）、`render-graph-view/store.test.ts`（非表示 / 閉じている間は要求を出さず HUD の購読を外す）。
  - 測定の入口: `measure-budget.mjs` に行 g（opt-in、`--rows a,g`）を足した。Production レイアウトにして Window > Panels > Render Graph（`panel:render-graph`）を開き、行を抜けるときに Code タブへ戻して Show レイアウトに戻す。行ごとに editor の long task / rAF / describe 回数も出す。注意: シーンモニターのボタン（`monitor-scene`）は toolbar から無くなっているため行 c / m / o は開けずタイムアウトする（F3-7 以前から。開いているかの読み取りだけグラフから読むように直した）。

## MCP / コマンド

- API method `graph.get`（新しい `S/api/methods-graph.ts`、`S/api/methods.ts:19` の一覧に足す。書き方は `diagnostics.get`、`S/api/methods-document.ts:291`、実装は `R/api/editor/diagnostics.ts` と同じ置き方）: `HostGraphJSON` + 各パスの view ごとの `gpuMs`（HUD と同じ値、いま回していない組は null）。パネルが開いていなくても答える（呼ばれたときだけ `graph.describe` を 1 回送る）。
- コマンド: `panel.show {id: 'render-graph'}`（既存）、`renderGraph.selectPass {pass}`（パネルを開いて選ぶ）、`renderGraph.openInFrameDebugger {pass}`（Q-F36）。どれも undo の対象にならない。
- AI が使う場面: 「ポストを足したのに効かない」を `graph.get` で、パスが無い / off / failed / その view で exclude / 書かれる前に読まれる、のどれかに切り分ける。

## v1 に入れないもの

- リソースの VRAM の概算（format × 実寸 × mips）: パスごとのコストではなくリソースごとの量で、format ごとのバイト数の表が要る。要望が出たら詳細欄に足す。
- GPU 時間の履歴のグラフ: HUD は平均 1 つしか運ばない。

## 落とした案（理由を残す）

- ノードのキャンバス（dagre などの自動配置）: グラフは線形（0011 #10）で、行と列の表で辺がすべて読める。新しい依存と、ズーム / パンの操作の定義が要る。F4 G6 のキャンバスを作るなら、そのときに見直す。
- Frame Debugger のキャプチャを構造の元にする: game view の 1 フレームだけで、Scene view / Game view タブのパスが出ない。キャプチャは最大 96 MB の読み戻しを伴い、開くたびに走らせられない。
- 構造を HUD に載せて常に送る: 閉じていても数 KB を 4 Hz で送り続ける。
- `revision` をグラフに持たせ、変わったときだけ取り直す（r1）: view の `exclude` / `queues`、FXAA、モニター、panic はグラフの関数を通らずに変わるので拾えない。拾うにはフレームごとに plan を比べる処理が要り、閉じているときのコストになる。
- パネルから並べ替え・追加: 0011 #10 と 0043 #9（グラフはコード、挿入点 + priority）に反する。

## 未決の質問（推奨を先に書く）

- Q-F31 表示の形: (a) パスの行 × リソースの列の表、使う区間を帯で描く（推奨）; (b) ノードのキャンバス; (c) パスの一覧だけ（リソースは詳細欄）。
- Q-F32 置き場: (a) 独立したパネル `render-graph`（コアの機能なので `PANEL_MODULES` には入れない）（推奨）; (b) Frame Debugger パネルの中のタブ; (c) Developer パネルの 1 節。
- Q-F33 既定の配置: (a) 既定のレイアウトには入れず、Window > Panels と `panel.show` で開く（推奨。`frame-debugger-view` が同じ扱いで、`S/panels.ts:52`。下段のタブはすでに 5 つある、`R/shell/layouts.ts:52`）; (b) Production の下段のタブに足す。r1 は「保存済みの dock が 1 回既定に戻る」と書いたが、`MIGRATED_PANELS`（`layouts.ts:129`）に id を足せば保存済みの dock は残り、パネルだけが足される（`panelsToMigrate`、`:141`）。(b) のコストは全員の下段にタブが 1 つ増えることだけ。
- Q-F34 パスの on/off をパネルから切り替えるか: (a) v1 は見るだけ（推奨）; (b) 実行中だけの切り替え（保存しない、`setGraphPassEnabled`、`RG/graph.ts:339`）を置く。「このパスを切ると何 ms 浮くか」を試せるが、`encode` 系など切ると絵が出なくなるパスの扱いが要る。
- Q-F35 GPU 時間の数字: (a) rolling mean（16 フレーム）だけ、合計は出さない（推奨: TBDR で 9-10 倍の過大、S402、0011 #24）; (b) min / max も出す（タイマーに保持を足す。閉じていても毎フレームの比較が増える）; (c) (a) に加えて、同じ view の中での割合の棒を出す（過大でもパス同士の比は読める。ただし TBDR では比も崩れうる）。
- Q-F36 Frame Debugger への連携: (a) 「Frame Debugger で見る」で Capture してそのパスを選ぶ、game view のパスだけ（推奨）; (b) v1 は無し; (c) Frame Debugger に Scene view / Game view タブのキャプチャも足し、どの view のパスでも飛べるようにする（`frameCaptureView` の拡張、別タスクの大きさ）。
- Q-F38 compute の GPU 時間（r2 で追加）: (a) v1 は「compute は含まない」印だけ（推奨しない案の基準）; (b) グラフの compute の後に印を足し、`compute/<pass>` として計る（推奨: VFX lane のシミュレーションはパスごとのコストの大きな部分で、抜けたままだと表が実態より軽く見える。閉じていても compute を持つパスごとに timestamp が毎フレーム 1 回増えるので、F3-7 の計測で確かめる）; (c) Stage 3 パネルの lane HUD への案内だけを出す。
- Q-F39 開いていない view の扱い（r2 で追加）: (a) 登録されている view だけを列にする。Scene view タブを閉じれば `scene` の列は消える（推奨）; (b) 3 つの列を常に出し、閉じている view は灰色にする（どのパスがその view で回る予定かは、view が無いと計算できないので空になる）。

Q-F37（F4 の挿入点の見せ方）は質問から外した。挿入点の名前・priority・ファイルの持ち方は F4 G5 がまだ設計していないので、F3 では決められない。0043 #9 が求めるのは「挿入されたパスが F3 で見える」ことで、挿入されたパスは普通のパスとして A1 で出る。区切り線や priority の表示は G5 の計画に入れる。

## タスク

| ID | タスク | 触るファイル | 依存 | 状態 |
|---|---|---|---|---|
| F3-1 | `GraphJSON` の追加（`passes[].phases` / `error`、`views[].activeScale` / `active`、`issues`）+ vitest。Q-F38 が (b) なら compute の印もここ | `RG/graph.ts:124-162`、`:513-527`、`:1075-1121`、`RG/graph.test.ts`、（Q-F38 (b)）`RG/timers.ts` | - | 済（2026-12-21。`timers.ts` は変更不要だった） |
| F3-2 | 出力側: `lastViewByName`、`describeGraphRenderHost`、`HostGraphJSON`、`graph.describe` request（`source` 付き）+ vitest。`graphJSONRenderHost` は変えない | `R/host/render-host.ts:372`、`:829-834`、`:927-977`、`R/host/protocol.ts:286`、`R/host/engine-service.ts:774` | F3-1 | 済（2026-12-21。新規 `R/host/graph-describe.ts`） |
| F3-3 | 表示のモデル（純粋な関数）: queue の区切り、行・列・帯、view ごとの状態と理由、`<view>/<pass>` の時間の結合（古い値を落とす）、実寸、警告とエラーの割り当て + vitest。型は F3-1 の `GraphJSON` と、F3-2 と先に合意した `HostGraphJSON` の形（本計画の「データの出どころ」）で書く | 新規 `R/render-graph-view/model.ts`、`model.test.ts`。参考 `R/frame-debugger/model.ts:244-275`、`R/ui/timings-model.ts` | F3-1 | 済（2026-12-21） |
| F3-4 | パネル: store（見えている間だけ 2 Hz で describe）、`RenderGraphPanel.tsx`、`PANEL_IDS` / `PANELS` への追加、Q-F33 の配置、コマンド `renderGraph.selectPass` + React テスト、e2e 1 本（出力側のグラフが editor に出る、窓をまたぐ配線） | 新規 `R/render-graph-view/store.ts`、`RenderGraphPanel.tsx`、`S/panels.ts:7-60`、`R/shell/app-panels.tsx:78`、（Q-F33 (b)）`R/shell/layouts.ts:52`、`:129`。参考 `R/frame-debugger/store.ts:1-80` | F3-2、F3-3 | 済（2026-12-21。開くと Code の群のタブ: `CENTRE_PANELS`） |
| F3-5 | Frame Debugger への連携（Q-F36）: パス名で選ぶ入口、コマンド `renderGraph.openInFrameDebugger` | `R/frame-debugger/store.ts:78-115`、`R/render-graph-view/RenderGraphPanel.tsx` | F3-4 | 済 |
| F3-6 | API: `graph.get` + テスト、CHANGELOG | 新規 `S/api/methods-graph.ts`、`S/api/methods.ts:19`、新規 `R/api/editor/graph.ts`。`R/render-graph-view/model.ts` は読むだけ | F3-2、F3-3 | 済（2026-12-21） |
| F3-7 | 性能の確認: 閉じた状態（describe が呼ばれない、HUD が同じ）の vitest、パネルを開いた `measure:budget` 行 a | `scripts/measure-budget.mjs`、`R/host/engine-service.ts` のテスト | F3-5 | 済（2026-12-21） |

並行できる組: F3-1 の後に F3-2 と F3-3（`R/host/` と `R/render-graph-view/model.ts` で重ならない）。その後に F3-4 と F3-6（F3-6 は `S/api/` と `R/api/editor/` だけを触り、コマンドは F3-4 / F3-5 に置いたので重ならない）。F3-5 と F3-7 は順に 1 つずつ。

## 残るリスク

- Q-F38 (b) の印が Apple の TBDR でどれだけ正しい値を返すかは測っていない（compute は render pass ではないので S402 の過大は出ないはずだが、未確認）。
- `lastViewByName` の `View` は `external` に canvas の texture を持つ。describe では読まないが、view を外したときに必ず消す（消し忘れると texture を持ち続ける）。
- `measure-budget.mjs` にパネルを開く入口があるかは未確認（行の定義は `:65-71`）。無ければ F3-7 が大きくなる。
- `R/api/editor/` に method を足す手順と、コマンドの登録先のファイルは未確認（F3-4 / F3-6 の実装役が最初に確かめる）。

## 決定ログ

- （回答待ち）

## 進捗

- 2026-12-21: 下書き r1。
- 2026-12-21: r2（コードと照合したレビュー。変更点は冒頭の 1 行）。
- 2026-12-21: F3-1 済。形は「データの出どころ」の計画どおり（実装した型を同節に追記）。compute の時間は `compute/<pass>`。
- 2026-12-21: F3-3 済。`R/render-graph-view/model.ts`（`buildGraphViewModel`、`HostGraphJSON` 型を同ファイルに定義: `views[]` に `ranLastFrame` / `divisor` / `dynamic`、`passes[]` に `source?`）。
- 2026-12-21: F3-2 済。`HostGraphJSON` は F3-3 の `model.ts` と同じ形（「データの出どころ」に型を追記）。
- 2026-12-21 F3-2 merged. Decision (orchestrator): `passes[].source` follows the protocol DTO `GraphDescribe` (`host/protocol/graph-describe.ts`: `{shaders?: {language, path}[]; functions?: string[]}`); model.ts is aligned in F3-4. Rejected: keep `wgsl` names in editor-visible code (would widen the X1 C5 baseline and need a decision record for no user benefit).
- 2026-12-21: F3-4 済。`R/render-graph-view/store.ts`（`connectRenderGraph`: パネルが `shown` の間だけ `hud.tick` を聞き、表示時に 1 回 + tick 2 回に 1 回 describe）、`page.ts`、`RenderGraphPanel.tsx`、`commands.ts`（`renderGraph.selectPass`、`editor-commands.ts` で起動時に登録）。`model.ts` の `HostGraphJSON` は protocol の DTO `GraphDescribe` そのものにした。配置: 既定のレイアウトに入れず、開くと Code の群のタブになる（`layouts.ts` の `CENTRE_PANELS`）。`MIGRATED_PANELS` は既定のレイアウトが置くパネルにしか効かないので足していない（保存済みの dock はそのまま読める。`layouts.test.ts` で確認）。
- 2026-12-21: F3-6 済。`graph.get {view?, includeBuffers?}`（`S/api/methods-graph.ts`、`R/api/editor/graph.ts`、`boot.ts` で登録）。editor が呼ばれたときだけ `graph.describe` を 1 回送り、最後の `hud.tick` の timings を足す。形は `buildGraphViewModel` の行 / 列から作る（パネルと食い違わない）。出力が無い・graph が null のときは `noOutput`、未知の view は `invalid`。MCP は `rr-mcp` がカタログから `graph_get` を作る（読み取り専用の扱い）。
- 2026-12-21: F3-5 済。`openPassFrameDebugger`（`R/frame-debugger/store.ts`: capture が無い / 10 秒より古い / そのパスが無いときに撮り直して名前で選ぶ。無ければメッセージ）、`R/render-graph-view/link.ts`（行のボタンの有効 / 無効と理由、`openInFrameDebugger`）、コマンド `renderGraph.openInFrameDebugger {pass}`。リンクの対象 view は Frame Debugger が撮る view（`game`、無ければ最初の view: `frameCaptureView`）に合わせた。e2e は `render-graph.spec.ts` に 1 段足した。
- 2026-12-22: F3R（最終レビュー M1〜M4・L1）。M1: divisor n の view は直近 n ホストフレーム以内に回っていれば `ranLastFrame`（`host/graph-describe.ts`、`viewRates.lastRanIndex`）。M2: `openInFrameDebugger` は先に describe を 1 回。M4: `compute/<pass>` はいずれかの view が 'ran' のときだけ。L1: リンクは 2 s より古い capture、または前回のリンク capture 以降にグラフが変わったとき撮り直す。M3: 測定は負荷 16〜87 で判定不能（性能節）。L2〜L4 は記録のみ（L2: 「閉じた状態の保証」は強すぎる表現、L3: editor が隠れていても describe は 2 Hz、L4: lastViewByName の canvas texture は removeView まで保持）。
