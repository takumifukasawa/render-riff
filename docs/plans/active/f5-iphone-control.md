# F5 iPhone からの操作（拡張の付け外しと一緒に）— 下書き r2

r2 (Fable review) 2026-12-22: コードと照らして直した。(1) タイムラインとの関係の誤り（`liveOverride` の既定は false で、手動が勝つのはトラックが true のときだけ）、(2) Play / Stop と接続の寿命は確認済みにしてリスクから外した（既存の trigger param と `start` on adopt）、(3) 抜けていた Mac → iPhone の経路（frame port は `ack` しか戻せない）と trigger の取りこぼしを追加、(4) 切断・古い値・書き手の重なりの規則を「失敗時の動き」に集約、(5) 遅延の目標を計算し直し実測の spike（F5-0）を先頭に追加、(6) F5-3 / F5-5 を分割、質問を 7 → 5 に（届け方・Wi-Fi・plugin の分け方は本文で決めた）。

下書き 2026-12-22（統括の依頼で設計役が作成）。`stage5-roadmap.md` の F5 行、`backlog-sweep.md` の W3 F5 行（「拡張の付け外しと一緒に設計」）、spec `lidar-livecoding.md:86-88`（操作、2026-11-26 確定）から。ユーザーの回答の前なので、質問 Q1〜Q5 は決まっていない。回答後に決定記録を 1 つ書き、受け入れ条件とタスクを確定する。

略記: `R` = `apps/desktop/src/renderer/src/`、`S` = `apps/desktop/src/shared/`、`M` = `apps/desktop/src/main/`、`U` = `apps/desktop/src/utility/capture/`、`FF` = `packages/frame-format/src/`、`FS` = `packages/frame-format-swift/Sources/FrameFormat/`、`IOS` = `apps/ios/`、`CC` = `apps/ios/CaptureCore/Sources/CaptureCore/`。

## 目的

撮影中の iPhone の画面から、出力の params（レーンの Throttle とオン / オフ、ポストの値など）、Play / Stop とタイムラインの再生、プリセットの呼び出しを操作できるようにする。Mac 側の操作（VFX HUD、MIDI）と同じ params に同じ規則で書く。

あわせて、0022 D と 0042 が F5 に回した「拡張（plugin module）の付け外しの UI」を作る。`project.json` の `settings.modules` の手書きをやめ、エディターから plugin を付け外しできるようにする。iPhone からの操作もその付け外しの対象になる。

## コードで確かめた前提

- iPhone アプリは Capacitor（WebView の React UI）+ Swift plugin（`IOS/src/rcam-capture.ts:109` の `RcamCapture`、`IOS/ios/App/App/Plugins/RcamCapturePlugin.swift`）。プレビューはネイティブの Metal レイヤーで、その上に透明な Web UI が重なる（spec `lidar-livecoding.md:190`）。
- iPhone が待ち受け、Mac が接続する（0005）。既定は USB（usbmux）だけ（0006）。Mac 側の受信は utilityProcess（`U/service.ts:92`、`U/session.ts`）。iPhone は同時に 1 接続だけ受ける（`CC/ClientGate.swift:14-18`）。
- **接続 = 撮影**: Mac は接続を採用した時点で `start` を送り（`U/session.ts:344`）、閉じるときに `stop` を送る（`:352`）。Mac 側に「つないだまま撮影だけ止める」操作は無い。接続したまま撮影が止まるのは iPhone 側の画面で止めたときだけ。iPhone アプリがバックグラウンドに入ると待ち受けごと止まる（`RcamCapturePlugin.swift:132-135`）。
- 同じ TCP の上に制御メッセージがある: `ping` / `pong` / `start` / `stop` / `config`（Mac → iPhone）、`status` / `error`（iPhone → Mac）（`FF/message.ts:4-13`、`FF/control.ts`、`FS/Control.swift:40-57`）。知らない kind は両側で読み飛ばす（`FF/control.ts:167`、`FS/Control.swift:117-121`、`U/session.ts:435-437`）。payload の 64 KiB の上限は `ping`〜`error` の番号の範囲だけに掛かる（`FF/message.ts:25-29`、`FS/Message.swift:40-43`）。
- iPhone の送信キューは制御を frame より先に出し、`coalesceKey` で同じ鍵の未送信分を置き換える（`CC/SendQueue.swift:29`）。ただし **socket に渡すのは 1 メッセージずつ**（`maxInFlight = 1`、`:16`）で、送信中の frame が終わるまで制御は待つ。
- Mac 側では `status` / `error` が `pushControlFrameForwarder`（`U/forwarder.ts:96`、`U/service.ts:169`）で出力ウィンドウへ届く（`R/capture/capture-source.ts:128-133`）。frame port は出力ウィンドウだけが持つ（`M/capture-ipc.ts:66`、`R/capture/shared-sources.ts:2`）。**逆向き（出力 → utility）は `ack` しか無い**（`S/capture.ts:210-214`、`U/forwarder.ts:76-87`）。制御は捨てられないが、port が無い間は上限なく溜まる（`U/queue.ts`）。
- MIDI は「CC → 16 slot → param id」（`R/midi/mapping.ts`、`R/midi/targets.ts`、既定 `R/midi/targets.config.json`）。param id は `<namespace>.<param>`（`packages/params/src/registry.ts:50`）。外から動かしてよい param は `midi: true`（`packages/params/src/decl.ts:117`）。slot は値が変わったときだけ `setParamNormalized(..., 'midi')` で書く（`registry.ts:168-185`）。
- **Play / Stop は既に `midi: true` の trigger param**: `play.toggle` / `play.standalone` / `play.stop`（`R/host/play-triggers.ts:22-26`）、`scene.restart`、`particles.reset`。bool の off → on を poll して `requestPlay` を呼ぶ（`R/host/engine-service.ts:1135-1139`）。poll は MIDI の slot が変わったときだけ走る。タイムラインの `timeline.play` / `pause` / `stop` / `seek` は出力側が target（`S/api/methods-timeline.ts:316-356`、`R/api/output/timeline.ts`）。
- 書き込み元は `ParamWriteSource = 'live' | 'midi'`（`packages/params/src/param-set.ts:81`）。**タイムラインが hold している param への書き込みは `base` に入り、画面の値は変わらない**（`:167-172`）。MIDI の書き込みでトラックが止まるのは、そのトラックが `liveOverride: true` のときだけ（既定 false、`packages/timeline/src/bind.ts:485`、`R/host/engine-service/timeline-params.ts:238`）。seek で止まったトラックは再びタイムラインに従う（`:192-201`）。
- プリセットは `packages/params/src/presets.ts`（`PresetBank`）があるが、アプリからは使われていない（Look のプリセットは別物）。
- plugin の on / off: `settings.modules`（`{ "<name>": { "enabled": false } }`、書かれていない plugin は on、`packages/scene/src/module-config.ts`）を main が読み（`M/scripts-ipc.ts:191`）、`setModuleGateConfig`（`M/module-gate.ts:42`）が変わったときだけ通知する。通知で iPhone の受信が止まり / 始まり、メニューが作り直される（`M/index.ts:498-501`）。エディターは plugin のパネルを隠す（`S/panels.ts:64`、`R/shell/layouts.ts:135`）。スクリプト側は次の Play / Restart で反映する（0022）。Inspector の Modules セクションは読むだけ（`R/inspector/ModulesRows.tsx:19`）。`project.json` の書き込みは `writeProjectFile`（`M/project-function-files.ts:49`）を `withProjectFileLock`（`:67`）の中で呼ぶ。
- 外部 API は main の Unix socket（0021 A1）。params と modules の method は無い（`S/api/methods.ts:20-29`）。
- iPhone なしの試験には Node の偽送信元がある（`packages/frame-format/tools/fake-sender.ts:64`）。

## 本文で決めたこと（質問にしない。理由つき）

- **届け方**: 既存の iPhone アプリ（Capacitor）に操作画面を足し、撮影リンクで送る。spec `:88` が「Rcam4 と同様に iPhone 側の画面から」と決めており、リンク・再接続・USB の安全性をそのまま使える。他の案は「落とした案」。
- **Wi-Fi**: v1 は USB の接続からの入力だけを受ける（session が `link.kind !== 'usb'` の `remote.input` を捨てる）。Wi-Fi は 0006 のとおり認証が無く、撮影の遅延も 240〜500 ms（0006 の計測）で操作に使えない。0006 のペアリングを作るときに開ける。
- **付け外しの単位**: 別の plugin `render-riff/remote`（`render-riff/iphone` に依存）。撮影を続けたまま操作だけをショー中に切れる。書かれていない plugin は on なので既存のプロジェクトでも有効になるが、USB の接続と iPhone 側で操作画面を開く操作が要る。
- **タイムラインとの関係**: MIDI と同じ（0028 §5 のまま、新しい規則を作らない）。`ParamWriteSource` に `'remote'` を足し、`midiWrites` と同じ数え方にする。
- **Play / Stop**: 新しい入口を作らず、既存の trigger param への `button` として扱う。
- **フェーダーの動き**: 触れた位置へ値を飛ばさず、指の移動量だけ動かす（相対）。ショー中に触れただけで値が飛ぶのを防ぐ。
- **リンクが必要**: 操作には撮影リンク（`render-riff/iphone` が on で接続中）が要る。撮影なしで操作だけの接続は作らない。

## 受け入れ条件

- A1 iPhone の操作画面にレイアウトどおりのフェーダー・XY パッド・トグル・ボタンが並び、各コントロールに param のラベル・現在値・範囲が出る。
- A2 フェーダーを動かすと出力の param が変わり、Mac 側の VFX HUD・Inspector に同じ値が出る。Mac 側で値が変わると iPhone の表示が 100 ms + リンクの遅延以内に追従する（触っている最中のコントロールは除く）。
- A3 iPhone の書き込みは MIDI と同じ扱い: hold されていない param はすぐ変わる。hold 中は `liveOverride: true` のトラックだけが止まり、false のトラックでは値が変わらない。その間 iPhone のコントロールに `TL` の印が出る。`midi: true` でない param とレイアウトに無い param への書き込みは捨てられ、Console に id ごとに 1 回出る。
- A4 Play / Stop / Restart、タイムラインの再生 / 一時停止 / 停止 / 先頭へ、プリセットの呼び出し（Q3 次第）が iPhone からできる。ボタンを 1 回押すと 1 回だけ発火する（連打も取りこぼさない）。
- A5 リンクが切れても param は最後の値のまま。ヘッダーに `iPhone: disconnected`（0042 #2 の既存の chip）。つなぎ直すと iPhone の表示が Mac の値に合う。切れている間の iPhone の操作は再送しない。
- A6 iPhone の画面にロックがあり、ロック中は何も送らない。
- A7 USB で撮影しながら、タッチから出力のフレームに反映されるまでが p50 35 ms / p95 60 ms 以内（Q5、下の「性能」）。
- A8 iPhone がつながっていない、または操作画面を開いていないとき、出力側とエディター側で増える処理は 0（タイマー・メッセージ・HUD の項目が増えない）。
- A9 Inspector の Modules セクションで plugin を付け外しでき、`project.json` の `settings.modules` に書かれる。外した plugin のサービスはすぐ止まりパネルが消える（0042 #3-5）。スクリプト側は次の Play / Restart で反映し、Play 中は「Restart で反映」と出る。
- A10 AI が API / MCP で、操作の接続状態とレイアウトの問題を読み、params を一覧・設定できる。

## 何を見せるか / 何を操作するか

- **コントロールは param id に結びつける**（MIDI の slot の target と同じ id）。種類: `fader`（スカラー 1 つ）、`xy`（スカラー 2 つ）、`toggle`（bool / enum。enum は押すたびに次の値）、`button`（trigger param。例 `particles.reset`、`play.toggle`）。対象は `midi: true` の param だけ。
- **固定のコントロール**: Play / Stop / Restart（trigger param）、タイムラインの再生・一時停止・停止・先頭へ（main director）、ロック、接続状態。レイアウトに書かなくても出す。
- **レイアウトファイル** `<project>/remote.json`（Q2 (a) のとき）。テキストで AI も直せる形（X2）。

  ```json
  { "kind": "render-riff.remote", "version": 1,
    "pages": [{ "name": "Lanes", "controls": [
      { "type": "fader", "param": "vfx.pointcloud.throttle" },
      { "type": "xy", "x": "grade.vignette.intensity", "y": "grade.vignette.smoothness" },
      { "type": "toggle", "param": "field.enabled" },
      { "type": "button", "param": "particles.reset" } ] }] }
  ```

  ファイルが無いときは MIDI の既定の割り当て（`targets.config.json` の `slots`）から 1 ページを作る（ファイルは書かない）。知らない id・`midi: true` でない id はそのコントロールだけを無効にし、理由を Remote パネルと Console に出す。**ファイル全体が読めないときは、最後に読めたレイアウトを使い続ける**（ショー中に iPhone の画面を空にしない）。
- iPhone は横持ち専用（spec `:80`）。操作画面はプレビューの上に半透明で重ね、表示 / 非表示を切り替えられる。

## どうつなぐか

- **経路**: 既存の撮影リンクに制御 kind を 4 つ足す（番号 9〜12、64 KiB の上限の範囲に入れる）。Mac に新しい待ち受けの port は作らない。
  - `remote.open`（iPhone → Mac）: 操作画面を開いた / 閉じた。接続のたびに iPhone が送り直す。
  - `remote.surface`（Mac → iPhone）: `rev`、ページ・コントロール・各 param のラベル / 型 / 範囲 / enum の選択肢・現在値・プリセット名。`remote.open` を受けたとき、レイアウトか params の宣言が変わったとき（スクリプトの読み直し、Restart）に送る。64 KiB を超えたらページ単位に分ける。
  - `remote.values`（Mac → iPhone）: 変わった値と `TL` の印だけを 10 Hz にまとめる。最後に処理した入力の `seq` を付ける。
  - `remote.input`（iPhone → Mac）: `{rev, seq, t, writes: [{id, n}], press: [id], action?}`（`n` は 0..1 の正規化値）。
- **まとめ方**: `writes` は id ごとに最新だけ残す。`press` と `action` はまとめず、順序を保って全部届ける（iPhone の `coalesceKey` は `writes` だけの入力に付ける。Mac の forwarder も同じ）。
- **Mac 側の流れ**: session が `remote.input` を受け、forwarder で出力ウィンドウへ送る。出力側の remote 実行部が `rev` の一致 → `resolveParam` → `isMidiBindable` → レイアウトにあるか、を確かめて `setParamNormalized(..., 'remote')` で書く。trigger は実行部が true を書き、MIDI と共通の poll（`engine-service.ts:1135-1139` を関数に切り出す）を呼び、false に戻す。Mac → iPhone は frame port に `remote-send` を足して utility が `link.send` する。「開いている」状態は utility が接続ごとに持ち、出力ウィンドウの読み直しで port が替わったら伝え直す。
- **認証**: Mac が自分で選んだ機器へ自分で張った USB の接続からの `remote.input` だけを受ける。iPhone 上の別のアプリが loopback に接続しても Mac には届かない（Mac はその接続を張っていない）。

## 失敗時の動き

- **リンクが切れた**（ケーブル抜け、iPhone のロック・着信・アプリの切り替え）: param は最後の値のまま（戻さない、0 にしない）。iPhone は「切断中」を出し、コントロールを無効にして未送信の入力を捨てる。Mac は既存の再接続（`U/session.ts` の backoff）で戻り、iPhone が `remote.open` を送り直して Mac の値に合わせる。ショー中の保険は既存の `panic.mode` と MIDI のまま。
- **つながっているが届いていない**: iPhone は Mac からの受信（ping は 1 秒ごと）が 3 秒無ければ表示を「古い」にし、入力を止める。
- **古い surface への入力**（Restart・スクリプトの読み直しの直後）: `rev` が違う入力は捨て、surface を送り直す。
- **触っている最中の値の戻り**: iPhone は触っているコントロールへの `remote.values` を無視し、指を離した後は自分の最後の `seq` 以降の値だけを表示する（値が行き来して見えるのを防ぐ）。
- **書き手が重なる**（MIDI + iPhone + HUD + AI）: hold されていない param は最後に書いた側が勝つ。MIDI は slot が変わったときだけ書くので、iPhone で動かした後にノブを回すとノブの値へ飛ぶ（MIDI 同士の今の動きと同じ。pickup は作らない）。HUD と AI（`params.set`）は `'live'` で、hold 中はトラックを止めない（今の HUD と同じ）。`params.set` は結果に `held: true` を返す。
- **タイムラインが hold している**: A3 のとおり。iPhone の「先頭へ」などの seek で、止まっていたトラックは再びタイムラインに従う（MIDI と同じ）。
- **出力ウィンドウが無い / port が無い**: utility は `remote.input` を捨て（溜めない）、iPhone には surface が届かないので「Mac の出力が無い」と出す。
- **古い Mac と新しい iPhone**: `remote.open` に 2 秒返事が無ければ「Mac が未対応」と出す。

## 拡張の付け外し

- **ここでの拡張**: 0022 D の plugin module（`render-riff/iphone`、`render-riff/midi`、予約済みの `render-riff/audio-in`）。plugin は 1 つのパネル・異常時だけのヘッダー chip・main 側のサービスを持ち、外すとすべて消える（0042）。iPhone 側の機能レジストリ（0007、骨格検出など）は別物で、F5 では作らない。本計画の Mac → iPhone の制御 kind は、0007 の機能の on / off を送る道としても使える。
- **付け外しの UI**（F5-6）: Inspector の Modules セクションの各 plugin 行にスイッチを置く。押すと main が `withProjectFileLock` の中で `project.json` を読み直して `settings.modules` だけを書き換え、`setModuleGateConfig` を呼ぶ。以降は 0042 #5 の流れがそのまま動く。依存する plugin が外れると従う側も止まる（`moduleState`）。always-on は無効なスイッチで理由を出す。Play 中は「Restart で反映（スクリプト）」を行に出す。undo の対象にはしない（ファイル設定。Window の設定と同じ扱い）。
- **`render-riff/remote`**: 外すと session が `remote.*` を捨て、出力側の remote 実行部を作らず、Remote パネルが消える。スクリプト向けの API は v1 では持たない。
- **外部 plugin の読み込み**（`@someone/foo`）: Q4。

## 性能

- 閉じているとき: 出力側の remote 実行部は `remote.open` を受けるまで何も持たない（surface を組まない、値の購読をしない、タイマー無し）。vitest で確かめる。
- 開いているとき: Mac → iPhone は 10 Hz の差分だけ。iPhone → Mac はタッチの頻度（60〜120 Hz）が上限で、送信キューで最新だけになる。出力側はフレームの外で param を書くだけ。
- **遅延の見積もり（撮影中）**: 1 frame は約 420 KB で、30 fps では約 100 Mbit/s になり USB の実測（95〜109 Mbit/s、0006）をほぼ使い切る。送信は 1 メッセージずつなので、制御は送信中の frame の残り（0〜33 ms、平均 16 ms）を待つ。これに出力の次のフレームまで（60 Hz で 0〜17 ms）、タッチの取得・Capacitor ブリッジ・usbmux・utility → 出力（合わせて 5〜10 ms の見込み）が加わる。合計は p50 約 30 ms、p95 約 50〜55 ms の見込みで、r1 の「p95 50 ms」は余裕が無い。目標は p50 35 ms / p95 60 ms にする。iPhone 側で撮影を止めているときは p95 25 ms。
- **測り方**: `remote.input` の `t`（iPhone のタッチの時刻）を既存の ping / pong の時計合わせ（`U/session.ts:417-420`）で Mac の時刻に直し、その値を使ったフレームの時刻との差を取る。F5-0 でリンクの区間だけを先に測る。
- 目標に届かないときの手段は操作用の 2 本目の接続で、iPhone の受け入れ（`ClientGate` は 1 接続）・listener・Mac の usbmux 接続を 2 本にする変更が要る（2〜3 タスク）。fps か JPEG の品質を下げる手は撮影の質と引き換えになる。Q5。

## セキュリティ

- Mac は新しい port を開かない。入力を受けるのは Mac が選んだ機器へ張った USB の接続だけ。`remote.surface`（param の名前と値）もその接続にだけ送る。
- 書けるのはレイアウトにある `midi: true` の param と、タイムラインの 4 操作・プリセットの呼び出しだけ。scene の編集・ファイル・command の一般の実行は iPhone から呼べない。値は宣言の範囲に丸める。`remote.input` は 1 秒 240 件を上限にし（超えた分は捨てて Console に 1 回）、payload は 64 KiB まで。壊れた payload はそのメッセージだけを捨てる（リンクは切らない）。decoder の fuzz は 0006 の 6 と一緒に扱う。
- iPhone アプリを開発用のライブリロード（0004）で動かしている間は、開発サーバーの JS が入力を送れる。ショーではビルド済みのアプリを使う（README に書く）。

## MCP / API

- `params.list {bindable?, namespace?}`（id、型、範囲、現在値、`midi`、`held`）と `params.set {id, value | normalized}`（`midi: true` に限る。書き込み元は `'live'`）。出力側が target。iPhone 経由と同じ関数を通す。
- `remote.get`: plugin の状態、接続、操作画面が開いているか、レイアウトの問題、最後の入力の時刻と件数、計った遅延。
- `modules.list` / `modules.set {name, enabled}`（F5-6 と同じ関数）。`modules.set` は project.json を書くので、commands の effects と同じく API の方針で拒否できる形にする（0021 D）。
- レイアウトは AI が `remote.json` を直接直す。読み直しはファイルの監視で行う。MCP は `rr-mcp` がカタログから tool を作る。

## 落とした案（理由を残す）

- **Mac が LAN に Web ページを出す（HTTP / WebSocket）**: Mac に LAN から届く TCP の port を開く。0021 A2 で localhost でも避けた形で、0006 のペアリングと暗号化を Web の側でも作る必要がある。
- **操作専用の別の iOS アプリ**: 無料の Apple ID のアプリ数の上限（0005）を 1 つ使い、リンクと再接続のコードが二重になる。
- **OSC（既製の操作アプリ）**: UDP で認証が無く、Mac に port を開く。後で別の plugin として足す余地は残る。
- **ネットワーク MIDI で既存の MIDI learn を使う**: 16 slot・7 bit で、ラベル・現在値を iPhone へ返せない。
- **F7 の JSON-RPC をリンクの中に通す**: `scene.apply` や destructive な command まで iPhone に開く。
- **iPhone の入力を `'midi'` として書く / 仮想の MIDI slot に載せる**: 16 slot の上限とレイアウトが結びつき、Console と `remote.get` で書き手を区別できない。

## 未決の質問（ユーザーの判断。推奨を先に書く）

- Q1 操作する端末: (a) 撮影している iPhone だけ（推奨）; (b) 撮影しない 2 台目（iPad など、撮影者と別の人が操作する）もつなげる（iPhone 側の受け入れと Mac の接続先を複数にする。F5 がおよそ 1.5 倍）。
- Q2 何を並べるか: (a) レイアウトファイル `remote.json`。無ければ MIDI の既定の割り当てから 1 ページを作る（推奨）; (b) ファイルを持たず `midi: true` の param を namespace ごとに全部並べる; (c) MIDI の 16 slot をそのまま映す。
- Q3 プリセット: (a) レイアウトにある param の値の組を名前付きで `remote.json` に保存し、iPhone と Mac から呼び出す（推奨。範囲が操作面と同じ）; (b) `packages/params/src/presets.ts` を使い namespace ごとのプリセットを作る（HUD・API からも使えるが保存場所と UI を別に設計する）; (c) v1 は入れない。
- Q4 外部 plugin の読み込み（0022 が F5 に回した `@someone/foo`）: (a) F5 から外し、要る場面が出たときに別の設計にする（推奨。読み込み・型・信頼の設計が大きく iPhone の操作と独立している）; (b) F5 に入れる。
- Q5 遅延: (a) 1 本の接続のまま撮影中 p95 60 ms を目標にし、F5-0 の実測で超えたときだけ 2 本目の接続を相談する（推奨）; (b) 最初から操作用の 2 本目の接続を作る（撮影中も p95 25 ms 前後の見込み。2〜3 タスク増える）。

## タスク

| ID | タスク | 触るファイル | 依存 | 状態 |
|---|---|---|---|---|
| F5-0 | spike（使い捨てブランチ、実機は人）: iPhone から 60 Hz のダミーの制御を撮影中に送り、Mac の session で遅延の分布を記録。プレビュー + ARKit 動作中の WebView のタッチの頻度も見る。結果を本計画に追記。p95 が 45 ms を超えたら Q5 を再度相談 | `IOS/ios/App/App/Plugins/StreamServer.swift:265`、`U/session.ts:402-438` | - | 未着手 |
| F5-1 | 線の形: 4 つの kind（`remoteOpen` 9 / `remoteSurface` 10 / `remoteValues` 11 / `remoteInput` 12）、TS と Swift の encode / decode、golden fixture、64 KiB の範囲の判定、frame port のメッセージ型（`remote` 受信、`remote-send` 送信） | `FF/message.ts:4-13`、`:25-29`、`FF/control.ts:105-170`、`FS/Control.swift:40-121`、`FS/Message.swift:40-43`、`FF/fixture-cases.ts`、`packages/frame-format-swift/Tests/`、`S/capture.ts:208-214` | - | 済み（8948584c。型と項目は `packages/frame-format/README.md` §4 Remote control） |
| F5-2 | Mac utility: session の受信 / 送信、USB 以外と plugin off（フラグで受ける）は捨てる、forwarder（`writes` は id ごとに最新、`press` は全部、port 無しは捨てる）、port からの `remote-send`、開いた状態の保持と port 付け替え時の伝え直し、件数の上限 + vitest | `U/session.ts:215-225`、`:402-438`、`U/forwarder.ts:43-45`、`:76-101`、`U/service.ts:169`、`:310` | F5-1 | 済（2026-12-22。plugin フラグは request `remote-enable`（既定 off、F5-7 が main から送る）。open は usb かつフラグ on かつ iPhone の最後の `remoteOpen`。入力のまとめはバースト（同じ socket chunk）単位で、writes だけの入力を次の同じ rev の入力に畳む。port 無しの status / error は 64 件まで。240/s の上限は F5-3b） |
| F5-3a | remote 実行部（純粋な関数）: 入力の検査（`rev`、bindable、レイアウト）、`'remote'` の書き込み元と hold の数え方、surface の組み立て、値と `TL` の差分 + vitest | 新規 `R/remote/exec.ts`、`R/remote/surface.ts`、`packages/params/src/param-set.ts:81`、`:167-172`、`R/host/engine-service/timeline-params.ts:200`、`:238` | F5-1、F5-4 | 済（2026-12-22。`overrideWrites` = MIDI + remote で liveOverride が止まる。press は true → poll → false → poll） |
| F5-3b | 出力側の配線: hub からの受信、10 Hz の送信、trigger の poll の切り出しと `press`、タイムラインの 4 操作、閉じた状態のコスト 0 + vitest | `R/host/engine-service.ts:1135-1139`、新規 `R/host/engine-service/remote.ts`、`R/capture/capture-source.ts:128-133`、`R/api/output/timeline.ts` | F5-2、F5-3a | 済（2026-12-22。`R/host/engine-service/remote.ts`: 閉じている間は hub の受け身の listener（`onRemote`、port を要求しない）だけ。open で layout を IPC（`remote-layout:get` / `:changed`、出力だけ）から読み surface・10 Hz のタイマー。宣言の入れ替わりは tick で検出して作り直す。入力は 240/s の token bucket（超えた writes は id ごとに最新を保留して後で入れる、press / action は捨てて警告 1 回）。trigger の poll は `pollTriggers(from)` に切り出し。タイムラインは `runRemoteTimelineOp`（`R/api/output/timeline.ts`）。port は frame の消費側（stage-3 view）が持つので、port が無い間は届かない） |
| F5-4 | レイアウト `remote.json`: 解析と検査（純粋）、無いときの既定、main の読み込みと監視（読めないときは前のものを保つ）、Q3 (a) ならプリセット + vitest | 新規 `S/remote/layout.ts`、`R/midi/targets.ts`、main の読み込み口（`M/timeline-files.ts` と同じ置き方） | - | 実装済み（`S/remote/layout.ts`、`M/remote-layout-file.ts`、index.ts で `createRemoteLayoutHost`。preload は消費側 F5-3b / F5-7 が足す） |
| F5-5a | iPhone の Swift: 新しい kind を WebView へ渡す / 送る、`writes` だけの入力に `coalesceKey`、接続のたびの通知 + `swift test` | `StreamServer.swift:237-267`、`RcamCapturePlugin.swift:75`、`:97-111`、`:203`、`IOS/src/rcam-capture.ts:79-109` | F5-1 | 済（2026-12-22。純粋な部分は `CaptureCore/RemoteLink.swift`: 送れるのは `remoteOpen` / `remoteInput` だけ・64 KiB 超は拒否、`writes` だけの入力は id の組ごとに最新だけ（後ろへ回して `seq` 順を保つ）。開いている間は接続のたびに native が `remoteOpen(true)` を送り直す。名前は F5-5b に合わせた: JS → native は `sendRemote({message})`、native → JS は event `remote`（`remoteSurface` / `remoteValues` を decode したもの）と `rx`（Mac から何か受けるたび。3 秒の「古い」判定用）。接続 / 切断の通知は既存の `status` event の `connection`） |
| F5-5b | iPhone の操作画面（React）: fader（相対）/ xy / toggle / button / 固定のコントロール / ロック / 切断・古い・未対応の表示、触っている間の値の扱い。ブラウザでモックの plugin に対して作り vitest。実機の確認は人 | 新規 `IOS/src/remote/`、`IOS/src/App.tsx` | F5-1 | 済（ブランチ takumifukasawa/f5-5b。plugin 側は F5-5a が `RcamCapture.sendRemote({message})` と event `remote` / `rx` を足す） |
| F5-6 | 付け外しの UI: Modules 行のスイッチ、main の `modules:set`（lock の中で project.json を書く → gate）、Play 中の「Restart で反映」、API `modules.list` / `modules.set` + vitest / React テスト | `R/inspector/ModulesRows.tsx:19`、`M/modules-ipc.ts:10`、`M/module-gate.ts:42`、`M/project-function-files.ts:49`、`:67`、`packages/scene/src/module-config.ts`、新規 `S/api/methods-modules.ts`、`S/api/methods.ts:20-29` | - | 済（2026-12-22。書き込みと gate は `M/project-modules.ts`、API handler は `M/api/modules-handlers.ts`） |
| F5-7 | plugin `render-riff/remote`: module の登録、gate → utility のフラグ、Remote パネル（接続、レイアウトの問題、最後の入力、遅延）、異常時のヘッダー chip | `packages/scene/src/modules.ts:360-363`、`packages/scene/src/iphone-module.ts:39`（隣に置く）、`M/index.ts:498-501`、`S/panels.ts:64`、`R/shell/layouts.ts:135` | F5-3b、F5-6 | 済（2026-12-22。`REMOTE_MODULE` は iphone に依存（iphone を外すと一緒に止まる）、`.d.ts` は空。gate → `capture-ipc.ts` `setRemoteEnabled` → utility の `remote-enable`（utility の起動時と crash 後の再起動で送り直す、`capture-host.ts`）。出力 → エディターは `remote.state`（`R/host/engine-service/remote-status.ts`）: chip に関わる変化（open、レイアウトの問題、開いてからの上限超え）はすぐ、パネルが表示中（`remote.watch`）かつ open の間だけ 2 Hz。`RemoteStatus` に `lastInput {at, t, what}` と `limitedOpen` を足した。遅延はエディターで `at - (t - clockOffsetMs)`。パネルは `R/remote-panel/`、chip は「layout errors」「disconnected」（開いている間に iPhone のリンクが切れた: `nextRemoteLink`）「inputs limited」。iPhone の「Mac が未対応」の文は `No Mac output: open Stage 3 on the Mac (or update the Mac app)`） |
| F5-8 | API: `params.list` / `params.set`、`remote.get`、CHANGELOG | 新規 `S/api/methods-params.ts`、`S/api/methods-remote.ts`、`S/api/methods.ts:20-29`、`R/api/output/` に handler | F5-3b、F5-6 | 済 |
| F5-9 | 通しの確認: 偽送信元に `remote.*` を足した e2e 1 本（窓をまたぐ配線）、実機で遅延（撮影中 / iPhone 側で停止中）を測り本計画に追記 | `packages/frame-format/tools/fake-sender.ts:64`、新規 `apps/desktop/e2e/remote.spec.ts` | F5-5a、F5-5b、F5-7、F5-8 | F5-9a（偽送信元の e2e）済（2026-12-22）。F5-9b（実機の遅延）未着手 |

並行できる組: (1) F5-0・F5-1・F5-4・F5-6（iOS の使い捨てブランチ、frame-format と `S/capture.ts`、`S/remote/`、Modules / main で重ならない）。(2) F5-2・F5-3a・F5-5a・F5-5b（utility、`R/remote/` と params、Swift、iOS の React で重ならない）。(3) F5-3b を 1 つ（`engine-service.ts` を触るのはこれだけ）。(4) F5-7・F5-8（`S/api/methods.ts` は F5-8 だけが触る）。(5) F5-9。CHANGELOG の衝突は両方を残す。

## 残るリスク

- 撮影中の遅延は実機で測るまで仮（F5-0）。`contentProcessed` は socket に渡した時点で返るので、kernel の送信バッファに frame が溜まっていれば見積もりより遅い。
- trigger param（`play.*`、`scene.restart`、`particles.reset`、`camera.switch.*`）は主の registry ではなく `panicRegistry` に登録されている（`R/host/engine-service.ts:1117-1124`）。remote 実行部は 2 つの registry を順に引く。surface と `params.list` にも両方を載せる（F5-3b）。
- 出力ウィンドウを閉じているとき（エディターの Game view だけで Play しているとき）に frame port が生きているかは確かめていない。生きていなければ「出力ウィンドウが要る」を Remote パネルに出す。
- WebView のタッチの頻度と遅延（プレビューの Metal レイヤー + ARKit と同時）は実機でしか分からない（F5-0）。
- 無料の Apple ID の 7 日の入れ直し（0005）。ショーの前に入れ直しが要るのは撮影と同じ。

## 決定ログ

- 2026-12-22 Q1〜Q5 は全部 (a)（下の 2026-12-22 の行）。

## 進捗

- 2026-12-22: 下書き r1。同日 r2（Fable review: コードとの照合、失敗時の動き、タスクの分割）。
- 2026-12-22 ユーザーの回答（全部推奨）: Q1 (a) 操作する端末は撮影している iPhone だけ。Q2 (a) 並べるものはレイアウトファイル `remote.json`、無ければ MIDI の既定の割り当てから 1 ページ。Q3 (a) プリセットはレイアウトにある param の値の組を名前付きで `remote.json` に保存し、iPhone と Mac から呼び出す。Q4 (a) 外部 plugin の読み込みは F5 から外す（別の設計）。Q5 (a) 接続は 1 本のまま撮影中 p95 60 ms を目標にし、F5-0 の実測で超えたときだけ 2 本目を相談する。
- 2026-12-22 統括の判断（F5-6 の質問）: API の方針（決定 0021 D/G）は command の effects だけを見ていて、method には effects が無い。このため `modules.set` は今は既定で許可される。計画どおり「project.json を書く method は方針で拒否できる」にする。method に effects（`writesProject`）を持たせ、方針が読む形を F5-8 に足す。
- 2026-12-22 統括の判断（F5-3b の質問）: リモートの受信は出力ウィンドウが frame port を持っている間だけ（stage-3 view を開いた後）にする（案 a）。Q1 (a) で操作する端末は撮影中の iPhone だけなので、使う場面では stage-3 view が開いている。案 b（remoteOpen のときだけ port を要求）は、port を持つと全 frame が出力へ流れ A8 に反する。port が無いときに iPhone に出る「Mac の出力が無い」の文に「Stage 3 を開く」を足すのは F5-7。
- 2026-12-22 F5-9a: 偽送信元（`packages/frame-format/tools/fake-sender.ts` の `remote`）が kind 9〜12 を話し、`apps/desktop/e2e/remote.spec.ts` が窓をまたいで通しで確かめる（plugin on → Stage 3 → surface（既定のレイアウト）→ writes → `params.list` / `remote.get` → 10 Hz の values → press 1 回 → タイムラインの play / stop → 閉じた後 1 秒送らない → 開いたままリンクが切れると Remote パネルと chip-remote）。USB だけの制限は弱めず、偽の usbmuxd（`src/utility/capture/testing/fake-usbmuxd.ts`）で偽送信元を USB として見せる。main がその socket を utility に渡すのは e2e のビルド（unpackaged かつ `RENDER_RIFF_E2E=1`、`main/capture-host.ts` の `captureUtilityArgs`）だけで、パッケージしたアプリは常にシステムの usbmuxd を使う。偽のリンク（同じ Mac の localhost、撮影 10 fps・64x48）での遅延: タッチ → 出力が入力を実行するまで p50 1 ms / p95 1〜10 ms（20 回 × 4 回の実行）、入力 → iPhone に values が返るまで p50 66 ms / p95 68 ms（100 ms ごとの送信を待つ分を含む）。実機の値は F5-9b で測る。
- 2026-12-22 最終レビュー（`.harness/state/reports/review-F5-spec.md` / `review-F5-conc.md`）。反証の対象（1 体だけ かつ 修正コスト高）は無し。修正タスク F5-R1 に入れる: Mac 側からのプリセット呼び出し（Q3 (a)）、固定の Play / Stop / Restart を既定のレイアウトにも出す（A4）、閉じている間も `remote.json` のエラーを Remote パネル / chip / `remote.get` に出す、`remote.json` の書式の文書（AI が直す前提）、layout の `get()` の reject、watcher の error で再 arm、1 入力あたりの press / writes の件数の上限と `warned` の上限、utility の再起動 / port 外れで renderer の open を必ず伝え直す、64 KiB 超の surface / values を数えて報告、`params.set` と MIDI 押下中の trigger の edge、press の try/finally、Restart 直後の古い ParamSet への書き込み、64 KiB 超の control を受けてもリンクを閉じずに捨てる。決定ログの「回答待ち」と handoff の古い記述は統括が直す。
- 2026-12-22 F5-R1 済: 上の修正を全部入れた。プリセットの Mac 側の入口は Remote パネルの Presets と API `remote.preset {name}`（`'live'` で書く。保存は AI が `remote.json` を直す前提のまま、Mac からの保存は作っていない）。固定の Play / Stop / Restart は `play.toggle` / `play.stop` / `scene.restart` を Mac が全 surface に入れ、iPhone はレイアウトと別の行に出す。閉じている間も出力側は layout を 1 回読み main の push を受ける（タイマーとメッセージは増えない。A8 の「layout の読み取り 0」はこの分だけ変えた）。`remote.json` の書式は `remote.get` / `remote.preset` の summary（rr-mcp の tool 説明）、CHANGELOG、spec `lidar-livecoding.md` の操作の節。
