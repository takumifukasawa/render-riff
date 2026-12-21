# F3 Render graph view（E3）— 下書き r1

下書き 2026-12-21（統括）。`stage5-roadmap.md` の F3 行（「グラフのパスとリソースを表示する。Frame Debugger はすでにパスごとに 1 フレームを見せている」）と順序 4（F3 と F5 は独立、並行してよい）から。ユーザーの回答の前なので、ここに決まったことは無い。回答後に決定記録を 1 つ書き、本計画の受け入れ条件とタスクを確定する。`R` = `apps/desktop/src/renderer/src/`、`RG` = `packages/render-graph/src/`。

## 目的

レンダーグラフの構造（パス、リソース、読み書きの辺）と、いま動いている状態（パスごとの GPU 時間、動的解像度の active rect、どの view がどのパスを回しているか）を 1 つのパネルで見られるようにする。グラフはコードのまま（0011 #10、0043 / F4 P8）で、このパネルから並べ替えや追加はしない。F4 G5 で挿入点に足されたパスもここで見える（`f4-node-graph.md:86`、`:120`）。

## 受け入れ条件

- A1 パネルを開くと、出力側のグラフの全パスがグラフの順（queue の順）に並び、各パスの queue、reads / writes、有効 / 無効 / 失敗が見える。
- A2 各パスに、それを回す view（`game` = 出力、`game-tab` = Game view タブ、`scene` = Scene view タブ）が印で付く。開いていない view の列は出ない。
- A3 各パスの GPU 時間が view ごとに 4 Hz で更新される（`<view>/<pass>` の rolling mean）。TBDR で合計が過大になる注記（S402）を出す。timestamp-query が無い環境では「—」と理由を出す。
- A4 動的解像度が働いている view では、render size・active scale・active rect（例 `1440×810 / 1920×1080, 0.75`）が見える。
- A5 リソースごとに format・大きさ・scope（view / global）・external と、書くパス → 読むパスの辺が見える。`validateGraph` の警告（書かれる前に読まれる texture）がパスの行に出る。
- A6 パネルを閉じている間は、出力側にも editor 側にもフレームごとの処理が 1 つも増えない（下の「性能」）。
- A7 AI が MCP から同じ内容を JSON で読める（`graph.get`）。
- A8 グラフが変わる（パスの追加・削除・有効化、失敗、view の開閉、F4 のポストのファイル追加）と、開いているパネルが 1 秒以内に追従する。

## 何を見せるか

- **パスの列**（主表示）: グラフは線形で並べ替えが無い（0011 #10）ので、上から下へのリストにする。queue ごとに見出しを付ける（Frame Debugger の `groupByQueue`、`R/frame-debugger/model.ts:244` と同じ区切り）。1 行 = 1 パス: 名前、view の印（game / game-tab / scene）、view ごとの GPU ms、状態（off / failed）、警告。
- **リソースの列**（右側）: 列 = リソース、行 = パス。パスがそのリソースを書くセルに W、読むセルに R を描き、最初の書き込みから最後の読み込みまでを縦の帯でつなぐ（RenderDoc の Resource usage、UE の RDG Insights と同じ形）。これが辺の表示になる。グラフは線形なので交差する線が出ない。
- **詳細**（選んだパスまたはリソース）: パス = queue、reads / writes、views、enabled / failed、出所（pass の `source`: WGSL ファイル、ユーザー関数。Frame Debugger と同じ `appPassSource`、`R/host/frame-capture.ts:87`）。リソース = format、size（scale または固定）、mips、usage、scope、external、view ごとの実寸。
- **view の帯**（上端）: view ごとに render size、resolution scale、動的解像度の active scale と active rect、最後のフレームで回ったか（Scene view は半分のレートなので回らないフレームがある）。
- **F4 の挿入点**（G5 の後）: 挿入点（`beforeBloom` など）を空でも区切り線として出し、そこに入ったパスにファイル名と priority を付ける（Q-F37）。

## 操作

- パスを選ぶ → 詳細を出し、そのパスが触るリソースの列を強調する。リソースを選ぶ → 書く / 読むパスの行を強調する。
- 「Frame Debugger で見る」（Q-F36）: game view のパスなら、Frame Debugger の Capture を走らせてそのパスを選んだ状態で開く。`game` を回さないパス（Scene view だけのギズモなど）ではボタンを無効にし、理由を出す（キャプチャは `FRAME_CAPTURE_VIEW = 'game'` だけ、`R/host/frame-capture.ts:35`、`:98`）。
- 出所のファイルを開く: `source` の WGSL / GLSL のパスを Code タブで開く（ユーザー関数は既存の関数 id で開く）。
- 編集はしない。パスの有効 / 無効の切り替えを置くかは Q-F34。
- 表示の切り替え: view の絞り込み（すべて / 1 つ）、無効なパスを隠す。

## データの出どころ / API

既存のものをそのまま使い、足すのは 2 つだけにする。

- **構造**: `graphToJSON`（`RG/graph.ts:1075-1121`、型 `GraphJSON` は `:124-162`）がすでに E3 用にある。今は test hook だけが使っている（`R/host/render-host.ts:927-929` の `graphJSONRenderHost`、`R/host/graph-test-hook.ts:1021`）。足すもの:
  - `views[]` に `activeScale` と `active`（`viewActiveRect`、`RG/view.ts:51`）、`dynamic`（`HostView.dynamicResolution`）、`ranLastFrame`。
  - `graphJSONRenderHost` は `self.lastViews`（最後のフレームで回った view だけ、`render-host.ts:977`）を渡しているので、半分のレートの Scene view が抜けるフレームがある。登録済みの全 view（`self.views`）を渡し、回ったかは `ranLastFrame` で示す。
  - `issues`: `validateGraph(g, views)`（`RG/graph.ts:365`）の errors / warnings。
  - `revision`: グラフの構造が変わるたびに 1 増える整数（`addGraphPass` / `removeGraphPass` / `setGraphPassEnabled` / `declareResource` / `undeclareResource` / パスの失敗と `resetGraphPass` / `rebindGraph`）。view の集合と大きさは revision に入れず、HUD の `render.views` で比べる。
- **出力側 → editor**: 新しい request `graph.describe {} -> GraphJSON`（`R/host/protocol.ts:286` の `frameDebugger.capture` の隣、handler は `R/host/engine-service.ts:774` の隣）。パネルが見えている間だけ、開いたときと revision / view の集合が変わったときに 1 回呼ぶ。
- **時間と動的解像度**: すでに 4 Hz の `hud.tick` に入っている。`engine.host.timings.passes`（`hostTimings`、`render-host.ts:259-270`、キーは `<view>/<pass>`）と `engine.host.render.views` / `render.dynRes`（`render-host.ts:1100-1116`）。Developer パネルの `TimingsControl`（`R/ui/TimingsControl.tsx:7`）と同じ読み方をする。HUD に足すのは `host.graphRevision`（整数 1 つ）だけ。
- **Frame Debugger と共有するもの**: queue の区切り（`groupByQueue`）、出所（`appPassSource`）、リソースの文字列（`resourceText`、`model.ts:269`）。キャプチャのデータ（`GraphCapture`）は 1 フレームの記録で、構造の表示の元にはしない（Q-F35）。

## 性能

- 閉じているとき: 追加はゼロ。`hud.tick` は今も常に送られていて、足すのは整数 1 つ。revision の加算は構造が変わる関数の中だけで、フレームごとには走らない。パスの GPU タイマーはもともと常に動いている（`RG/graph.ts:443`、動的解像度の入力でもある）ので、F3 のために増えない。
- 開いているとき: `graph.describe` は revision が変わったときだけ（ふだんは開いたときの 1 回）。40 パス・30 リソースで JSON は数 KB。描画は HUD の 4 Hz で時間の数字だけを差し替え、表の行は revision が変わったときだけ作り直す。
- 測り方: 閉じた状態でフレームごとに呼ばれる関数が増えていないことを vitest で確かめる（describe が呼ばれない、HUD の差は 1 フィールド）。開いた状態の予算は `npm run measure:budget` の行 a で、パネルを開いて回し、interval p95 が同じ回の基準 +0.5 ms 以内（0011 #24）であること。

## MCP / コマンド

- API method `graph.get`（新しい `shared/api/methods-graph.ts`、`shared/api/methods.ts:19` の一覧に足す。書き方は `diagnostics.get`、`methods-document.ts:291`）: `GraphJSON` + `revision` + 各パスの view ごとの `gpuMs`（HUD と同じ値）。パネルが開いていなくても答える（MCP から呼ばれたときだけ `graph.describe` を 1 回回す）。
- コマンド: `panel.show {id: 'render-graph'}`（既存）、`renderGraph.selectPass {pass}`（パネルを開いて選ぶ）、`renderGraph.openInFrameDebugger {pass}`（Q-F36）。どれも undo の対象にならない。
- AI が使う場面: 「ポストを足したのに効かない」を `graph.get` で、パスが無い / off / failed / 書かれる前に読まれる、のどれかに切り分ける。

## 落とした案（理由を残す）

- ノードのキャンバス（dagre などの自動配置）: グラフは線形（0011 #10）で、行と列の表で辺がすべて読める。新しい依存と、ズーム / パンの操作の定義が要る。F4 H2 のキャンバスを作るなら、そのときに見直す。
- Frame Debugger のキャプチャを構造の元にする: game view の 1 フレームだけで、Scene view / Game view タブのパスが出ない。キャプチャは最大 96 MB の読み戻しを伴い、開くたびに走らせられない。
- 構造を毎フレーム（または HUD に載せて 4 Hz で）送る: 変わらないものを送り続ける。revision で足りる。
- パネルから並べ替え・追加: 0011 #10 と 0043（グラフはコード、挿入点 + priority）に反する。

## 未決の質問（推奨を先に書く）

- Q-F31 表示の形: (a) パスの行 × リソースの列の表、使う区間を帯で描く（推奨）; (b) ノードのキャンバス; (c) パスの一覧だけ（リソースは詳細欄）。
- Q-F32 置き場: (a) 独立したパネル `render-graph`（コアの機能なので `PANEL_MODULES` には入れない）（推奨）; (b) Frame Debugger パネルの中のタブ; (c) Developer パネルの 1 節。
- Q-F33 既定の配置: (a) 既定のレイアウトには入れず、Window > Panels と `panel.show` で開く（推奨: `savedDockUsable`、`R/shell/layouts.ts:93-105` は既定に無いパネルを「保存より新しい」とみなして保存済みの dock を捨てるため）; (b) Production の下段のタブ（`layouts.ts:52`）に足し、保存済みの dock が 1 回既定に戻るのを受け入れる。
- Q-F34 パスの on/off をパネルから切り替えるか: (a) v1 は見るだけ（推奨）; (b) 実行中だけの切り替え（保存しない、`setGraphPassEnabled`、`RG/graph.ts:339`）を置く。
- Q-F35 GPU 時間の数字: (a) HUD の rolling mean（16 フレーム）だけ、合計は出さない（推奨: TBDR で 9-10 倍の過大、S402）; (b) min / max も出す（タイマーに保持を足す）; (c) Frame Debugger のキャプチャの値だけ。
- Q-F36 Frame Debugger への連携: (a) 「Frame Debugger で見る」で Capture してそのパスを選ぶ（推奨）; (b) v1 は無し; (c) Frame Debugger に Scene view のキャプチャも足し、どの view のパスでも飛べるようにする（`frameCaptureView` の拡張）。
- Q-F37 F4 の挿入点の見せ方: (a) 空の挿入点も区切り線で出し、挿入されたパスにファイルと priority を付ける（推奨）; (b) 挿入されたパスだけを印付きで出す。

## タスク

| ID | タスク | 入口 | 依存 | 状態 |
|---|---|---|---|---|
| F3-1 | `GraphJSON` の追加（view の `activeScale` / `active` / `dynamic` / `ranLastFrame`、`issues`、`revision`）と revision の加算 + vitest | `RG/graph.ts:124-162`、`:291-351`、`:393-397`、`:958`、`:1075-1121`、`RG/view.ts:51` | - | 未着手 |
| F3-2 | 出力側: `graph.describe` request、`graphJSONRenderHost` を全 view に、HUD に `graphRevision` + vitest | `R/host/protocol.ts:286`、`:480-495`、`R/host/engine-service.ts:774`、`:1290-1300`、`R/host/render-host.ts:927-929`、`:1100-1116` | F3-1 | 未着手 |
| F3-3 | 表示のモデル（純粋な関数）: 行・列・帯・view の印・`<view>/<pass>` の時間の結合・警告の割り当て + vitest | 新規 `R/render-graph-view/model.ts`。参考 `R/frame-debugger/model.ts:244-275`、`R/ui/timings-model.ts` | F3-1 | 未着手 |
| F3-4 | パネル: store（見えている間だけ describe、revision で再取得）、`RenderGraphPanel.tsx`、`PANEL_IDS` / `PANELS` への追加、Q-F33 の配置 + React テスト、e2e 1 本（出力側のグラフが editor に出る、窓をまたぐ配線） | `shared/panels.ts:7-60`、`R/shell/app-panels.tsx:78`、`R/shell/layouts.ts:52`、参考 `R/frame-debugger/store.ts:1-80` | F3-2、F3-3 | 未着手 |
| F3-5 | Frame Debugger への連携（Q-F36）: パス名で選ぶ入口を store に足す | `R/frame-debugger/store.ts`（`captureFrameDebugger`）、`R/frame-debugger/FrameDebuggerPanel.tsx:48` | F3-4 | 未着手 |
| F3-6 | API とコマンド: `graph.get`、`renderGraph.selectPass`、`renderGraph.openInFrameDebugger` + テスト、CHANGELOG | 新規 `shared/api/methods-graph.ts`、`shared/api/methods.ts:19`、参考 `methods-document.ts:291` | F3-2 | 未着手 |
| F3-7 | 性能の確認: 閉じた状態の追加ゼロ（vitest）、開いた状態の `measure:budget` 行 a | `R/host/engine-service.ts:1290-1300`、`scripts/measure.mjs` | F3-4 | 未着手 |
| F3-8 | F4 の挿入点の表示（Q-F37）: パスの挿入点・priority・ファイルを `GraphJSON` に足し、区切り線を描く | `RG/graph.ts:1103-1111`、`R/render-graph-view/model.ts` | F3-4、F4 G5 | 未着手 |

F3-1 の後、F3-2 と F3-3 は触るファイルが重ならないので並行できる。F3-6 は F3-2 の後に F3-4 と並行できる。

## 決定ログ

- （回答待ち）

## 進捗

- 2026-12-21: 下書き r1。
