# F6 書き出し（Web Player / HTML デモ）— 下書き r2

r2 (Fable review) 2026-12-22: コードと照らして直した。(1) 再生の始め方の誤り（`play.request` はエディターへ回る要求で、player が送るのは `play.set`。始まりと終わりは director の `playOnAwake` / `wrap` が決める）、(2) 出力側が Electron 専用の scheme を直接使う箇所を確認済みにした（`rr-audio:`、`rr-script:`、`window.api.capture`、`editor/functions` の import）。タスク F6-4 に分けた、(3) 書き出すファイルの抜け（LUT の `.cube`、ファイルが無い関数の既定の GLSL、スクリプトの相対 import の `.ts`）と誤り（`lanes.config.json` は project のファイルではなくアプリに同梱）、(4) シェーダーの表を「出力が実際に送った要求の記録」から作る方式に変え、F4 のカスタム module の別の入口（`compileVfxModule`）を入れた、(5) 「失敗時の動き」「書き出し先のフォルダの安全」を追加、(6) F6-0 を「出力側が Electron 無しで起動するか」まで広げ、Q-F61 / Q-F62 は本文で決めて質問を 4 つにした。

完了 2026-12-22（F6-0〜F6-14、最終レビューの修正 F6-R1 / F6-R2）。下書き 2026-12-22（統括の依頼で設計役が作成）。`stage5-roadmap.md` の F6 行と 2026-12-13 のユーザーの回答（2 つ目のレンダラーは配布用の player で、エディター内の切り替えではない）、0015 の Q72〜Q75、0030 の A4 / A5 から。Q-F63〜Q-F66 は決まっていない。回答後に決定記録（0044 の見込み）を 1 つ書き、受け入れ条件とタスクを確定する。

略記: `R` = `apps/desktop/src/renderer/src/`、`S` = `apps/desktop/src/shared/`、`M` = `apps/desktop/src/main/`、`F` = `packages/features/src/`。

## 目的

エディターで作ったシーン 1 つとそのタイムラインを、エディター無しでブラウザが再生できる静的なフォルダに書き出す。デモを他の人に配る用途（「配る用途ですねデモを」2026-12-13）。最初のスライスは WebGPU のブラウザだけを対象にし、WebGL2（PaleGL）/ three.js の player は後のスライスにする。書き出しの時点で「このシーンのどこが書き出し先で動かないか」を報告する（0030 A5 の一部）。

## コードで確かめた前提

- **出力側の依存は引数で渡る**: `bootOutput`（`R/host/output-boot.ts:31`）が `startEngineService`（`R/host/engine-service.ts:359`）に `window.api` の部品を渡す（`output-boot.ts:42-49`）。`compiler` と `sketch` は `undefined` 可、`lastGood` / `sessionValues` / `scripts` / `outputAudio` / `midi` は省略可（`engine-service.ts:205-250`）。Stage3 runtime も `compile` と `sketch` を引数で受ける（`R/stage3/stage3-runtime.ts:122-123`）。
- **ただし出力側のコードが Electron 専用のものを直接使う箇所が 5 つある**（F6-4 で引数に出す）:
  - 音声の URL: `R/host/engine-service/timeline-audio-browser.ts:27` が `audioUrl`（`S/audio-files.ts`、`rr-audio:`）を直接呼ぶ。
  - スクリプトの URL: `R/scripts/script-loader.ts:191` が `scriptUrl`（`S/scripts.ts:36`、`rr-script://g<gen>/...`）を直接呼ぶ。`importUrl` は差し替えられる（`:70`）。
  - `R/stage3/stage3-runtime.ts:353` の `window.api?.capture?.onStatus`（無ければ何もしない）と `engine-service.ts:1262` のバージョン情報（`dev.measure` の中）。
  - `R/stage3/function-apply.ts:7` が `R/editor/functions/` の registry を import する（関数ごとの sketch / file / 既定の GLSL）。player の「editor を import しない」境界と衝突する。
  - シーンの描画は Stage3 の view が開いているときだけ動く（`engine-service.ts:994`）。player は `stage3Open: true` を渡す（`:229`）。
- **エディターが送るのは snapshot だけではない**: `sceneDoc.snapshot`（`R/host/protocol.ts:233`、タイムラインのファイルを `timelines` に含められる）のほかに `play.set`（`:133`）が要る。`play.request`（`:143`）は出力がエディターへ回すだけの要求で（`R/host/engine-service/play.ts:57`、`:110`）、エディター役が `play.set {playing: true, restart: true}` で答えないと再生が始まらない。タイムラインの始まりと終わりは director の `playOnAwake` / `wrap`（`packages/timeline/src/types.ts:255-260`）が決める。`render.resolution`（`:170`）は UI からの送信で、シーンには入っていない。LUT の path はシーンの編集（`R/inspector/PostProcessRows.tsx:254`）なので snapshot に入る。in-process の port は `createInProcessPorts`（`R/host/transport.ts:45`）と `EngineEndpoint`（`:297`）。
- **シェーダーのコンパイルは `fragmentId` と `code` だけの関数**: utility へ渡るのは `{id, fragmentId, code}`（`S/compiler-protocol.ts:34-38`、`M/compiler-host.ts:150`）で、テンプレートは `fragmentId` から決まる（`compileOptionsFor`、`:80`）。feature・define・canvas の format は要求に入らない（WGSL を受けた後の出力側の処理は player でも同じコードが動く）。fragment id は `update` / `fieldUpdate` / `grade` / `fragmentPass` / `surface` / `map`（`:63-78`）。出力側は結果のうち `wgsl` と `map`（エラーの行の対応）を使う（`R/live/apply-controller.ts:180-198`）。
- **F4 のカスタム module は別の入口**: wasm の `compileVfxModule(id, src)`（`packages/shader-compiler-wasm/src/types.ts:224`、G0c 済み）は `apps/desktop/src/utility/compile-service.ts` にまだつながっていない（G2a）。G2b の param の式も同じコンパイラを通る。レーンの WGSL 本体は出力側の codegen（TS）が組む。
- **コンパイラは Node 専用**: `packages/shader-compiler-wasm/src/index.ts:7-9` は `node:fs` / `node:module` で読む。wasm は 2.2 MB（`dist/shader_compiler_wasm_bg.wasm`、2,228,030 bytes）。
- **GLSL は `sketch.load` で読む**: `SketchApi.load(name, file, fallback)`（`S/preload-api.ts:63`）はファイルが無いと `fallback` で作る。既定の GLSL は `F/slots.ts`、`F/field.ts:219` と renderer の中（SDF の map、レーンの update）に分かれている。関数とファイルの対応は `project.json` の `settings.functionFiles`（`S/function-files.ts`）。LUT も `sketch.load` で `<sketch>/<name>.cube` を読む（`R/host/user-passes.ts:89-111`）。
- **スクリプト**: `transformScript`（`M/script-transform.ts:129`、`node:module` の `stripTypeScriptTypes` + es-module-lexer）。相対 import は `.ts` のまま残し（`resolveSpecifier`、`:104-115`）、アプリの module は `apiModuleUrl`（`S/scripts.ts:41`）にする。静的サーバーは `.ts` を JS の MIME で返さないので、書き出しでは `.js` に変える必要がある。型を消すだけなのでコメントは残る。
- **データは neutral**: `packages/{scene,timeline,params,features}` は DOM / GPU を持たない（0030、`scripts/check-package-deps.mjs:39` の `RUNTIME_ALLOWLIST`）。`S/lanes.config.json` はアプリに同梱（`S/lane-config.ts` が import）で、project のファイルではない。
- **GPU の要求**: `R/host/render-host.ts:559-573` は adapter の `maxStorageBufferBindingSize` / `maxBufferSize` をそのまま要求し、`timestamp-query` はあるときだけ使う。シーンが要る大きさ（粒子数 × stride）と adapter の上限を比べる検査は無い。
- **書き出し先の宣言**: `F/profiles.ts:32`（`webgpu`）、`:96`（`webgl2-palegl`、仮）、`:121`（`three`、仮）。`ComponentTypeDef.feature` は `packages/scene/src/registry.ts:71`。`sceneFit` はまだ無い（0030 §3）。`project.json` の `settings` は今 `functionFiles` だけ（`S/project.ts:19`）。
- e2e は Playwright で Electron を起動する（`apps/desktop/playwright.config.ts`）。素のブラウザを起動する e2e は無く、Playwright の Chromium は入れていない（`@playwright/test` だけ）。

## 本文で決めたこと（質問にしない。理由つき）

- **書き出しの単位**: エディターで開いているシーン 1 つ + そのタイムライン。開くと開始画面を出し、最初のクリックで `AudioContext` を作って `play.set {playing: true, restart: true}` を送る（音声の autoplay 制限のため）。始まりと終わりはシーンの director の `playOnAwake` / `wrap` のとおりにし、player が勝手にループさせない（エディターの Play と同じ動きにする）。複数シーンは後のスライス。
- **player の作り方（旧 Q-F61）**: 出力側の既存のコードを使い、起動部だけを web 用に差し替えた `apps/player` にする。理由: 描画のコードが 1 つで済み、F4 でファイルの形が変わっても player 専用の読み込みが要らない。先に `packages/runtime` へ切り出す案は `stage3/**` と `host/**` の移動で 4〜6 タスク増え、F4 と同じファイルを動かす。F6-0 で JS の大きさが目標の 2 倍を超えるか、上の 5 か所以外の結合が多く見つかったら、この決定を見直してユーザーに相談する。
- **WGSL にする時期（旧 Q-F62）**: 書き出し時。理由: コンパイラが Node 専用で web 向けのビルドが無い、wasm 2.2 MB が要らない、エラーが書き出し時に分かる。閲覧者が GLSL を直して試す用途は配布の目的に入っていない。
- **シェーダーの表は出力の記録から作る**: 出力側の `compile` を包み、成功した要求と結果を `{kind, fragmentId または module id, code の sha256} -> {wgsl, map}` で持つ。書き出しは出力ウィンドウにこの表を聞く（新しい request `export.shaders`）。理由: 要求の `code` を組むのは出力側（F4 以降は codegen と module）で、main で同じ列挙を二重に持つとずれが閲覧時まで見えない。条件: 適用中の GLSL がディスクのファイルと違う（未保存）ときは書き出しを止める。F6-0 で「無効なエンティティや後から有効になるレーンの要求も起動時に出るか」を確かめ、出ないなら書き出し時に全部を有効にして 1 回コンパイルさせる手順を足す。
- **GLSL 本体も入れる**: player の `sketch.load` が返す文字列が表の鍵になる。WGSL とスクリプトの JS は読める形で配られるので、報告に「シェーダーとスクリプトのソースは公開される」と 1 行出す。
- **ファイルが無い関数**: 書き出し側が既定の GLSL を実体のファイルとして書く（player の `sketch.load` は fallback を使わない）。出力の記録にある `code` をそのまま書けば、既定の文字列を main へ移さずに済む。
- **表示の大きさ**: シーンの出力解像度の縦横比を保ってウィンドウに収め（余りは黒）、`devicePixelRatio` は 2 までにする。`render.resolution` は書き出し時の値を `export.json` に書き、player が送る。
- **対象のブラウザ**: デスクトップの Chrome / Edge と Safari 26 以降。モバイルは v1 では保証しない（上限が低く、失敗時の表示に落ちる）。
- **書き出し先の profile**: `F/profiles.ts` に `webgpu-player` を足す。`webgpu` から `capture.background`、`capture.occlusion`、`debug.frameCapture`、`debug.gpuTimings` を外したもの。
- **0030 A5 / A4 の範囲**: v1 は `sceneFit(scene, profile)`（純粋関数、`packages/features`）と書き出しの報告だけ。「書き出し先として見る」プレビューと UI の無効化は F6-B。diagnostics の `stage: 'Backend'` と `generated` は WebGL2 のスライス（F6-C）で作る。player は既存のプロトコルを in-process で使うだけで DTO の整理を必要としない。
- **F4 との順序**: F6-0 と F6-1 は今始められる。F6-2 以降は G0d・G1d・G2a のマージ後に始める。理由: エフェクトのファイル（`vfx/<name>.vfx.json`）、シーンからの参照、カスタム module の入口がその 3 つで決まり、先に作ると集めるファイルと表の鍵を 2 回作ることになる。
- **e2e の方式**: headless の Chromium（F6-0 で可否を確かめる）。使えないときは、アプリの e2e 用の入口から preload 無しの背景ウィンドウで書き出したフォルダを開く（`window.api` が無いので同じことを確かめられる。Electron を直接起動しない規則は守る）。

## 受け入れ条件（最初のスライス）

- A1 File → Export Web Player…（または API `export.run`）で、開いているシーンを空のフォルダに書き出せる。フォルダは `index.html`・JS・データ・GLSL・WGSL の表・LUT・音声だけ。
- A2 対象のブラウザで開くと、エディターの Play と同じシーンが描画され、タイムラインが音声つきで進み、スクリプトの `start` / `update` が動く。見た目の一致は画素単位では確かめない（0030 §2）。
- A3 「失敗時の動き」の各行で、黒い画面ではなく理由の文が出る。
- A4 書き出しの前に報告が出る: `webgpu-player` に無い feature を使う要素（例「エンティティ `Cam` は iPhone の入力を使う。書き出し先では入力が無い」）、止める理由（未保存の GLSL、コンパイルの失敗はファイルと行、参照先の無い音声 / LUT）、大きさ（下の目標）、ソースが公開されること。feature の不足は警告にとどめて書き出す。
- A5 AI が API / MCP で報告を dry-run で読み（`export.check`）、書き出せる（`export.run`）。
- A6 書き出したフォルダに絶対パス・ユーザー名・機械識別子・`userData` の値が入らない（vitest で全ファイルを走査）。`index.html` の CSP でフォルダ外への要求を止める。
- A7 下の容量と読み込み時間の目標に収まる。表に無い要求（コンパイルの取りこぼし）が e2e で 0 件。

## 何を書き出すか

| 種類 | 中身 | 変換 |
|---|---|---|
| シーン | `scenes/<name>.scene.json`（検証済み） | そのまま |
| タイムライン | そのシーンの director が参照するファイル（`parseTimelineFile` の canonical な形） | そのまま |
| エフェクト | G0d 後の `vfx/<name>.vfx.json` のうちシーンが参照するものと、そのカスタム module の GLSL。組み込みのエフェクトは置き場（F4 の Q-G1）に従う | そのまま |
| GLSL | 出力が `sketch.load` で読むファイル（`functionFiles` の対応と既定の path）。無いものは既定の本体を書く | そのまま |
| シェーダーの表 | `shaders.json`: 上の鍵 -> `{wgsl, map}`。slot と `compileVfxModule` と式の 3 種類 | 書き出し時 |
| LUT | シーンの `grade.lut.path` の `.cube` | そのまま |
| スクリプト | `scripts/**/*.ts` を `transformScript` で JS にし `.js` で書く。相対 import は `.js`、アプリの module は `rr/api/<module>.js` にする | 書き出し時 |
| 音声 | タイムラインが参照する `audio/` のファイルだけ。mtime は 0 にする | そのまま |
| 設定 | `render.resolution` の値。param はシーンの値から始まる（live の値と `userData` の last-good は入れない、`S/last-good.ts`） | そのまま |
| manifest | `export.json`: 形式のバージョン、profile id、相対 path と hash の一覧、報告 | 書き出し時 |

入れないもの: 録画クリップ（Q-F63）、last-good / session の値、A/V offset（機械ごとの設定。0 にする）、UI のレイアウト、MIDI の割り当て、`remote.json`（F5）、`project.json`、書き出し先の path、GPU の名前。

## player

- **起動部** `bootPlayer`: WebGPU を確かめ、`export.json` を読み、`startEngineService` に web 用の部品を渡す。`sketch.load` → fetch、`compiler.compile` → `shaders.json` を引く（`timing` は 0 で埋める）、`scripts` → 一覧と `import()`、`outputAudio` → 一覧（`background: false`、offset 0）、`stage3Open: true`、`lastGood` / `sessionValues` / `midi` は無し。in-process の port でエディター役として `sceneDoc.snapshot`（`timelines` 込み）と `render.resolution` を送り、クリックで `play.set` を送る。出力からの `play.request` と `sceneDoc.resync` に答える。
- **置き場**: 新規 `apps/player`（Vite、`index.html` + `player-main.ts`、React 無し）。`apps/desktop` の renderer の出力側の module を import する（0030 C6 とは向きが逆で衝突しない）。`apps/player` から `main` / `preload` / `R/editor` / React / `window.api` に届かないことを C6 と同じ walker で強制する。
- **plugin**: player の module registry では `render-riff/iphone` と `render-riff/midi` を unavailable にする。スクリプトの import は通り、値は既定のまま（0030 §6）。
- **WebGL2 / PaleGL / three.js**: 後のスライス（F6-C 以降）。同じフォルダの GLSL 本体を読む別の player にする。PaleGL のコードを使う前に LICENSE を決める（0030 §6）。

## 失敗時の動き

どれも画面に文を出し、console に詳細を出す。描画を続けられるものは続ける。

| 起きること | 動き |
|---|---|
| `navigator.gpu` が無い / adapter が取れない | 案内文と、Q-F64 で決めた代わりの表示 |
| adapter の上限がシーンの要る大きさより小さい | `export.json` に書き出し時に計算した必要量（粒子のバッファの大きさなど、機械の情報ではない）を入れ、起動時に比べて「この端末の GPU では動かない」を出す |
| 表に無いコンパイルの要求 | 出力の既存の hostError の経路で、その関数だけ動かない。画面の隅に 1 行出す |
| ブラウザの WGSL コンパイラがエラーを返す（Chrome と Safari の差） | 既存の `Pipeline` の診断を画面の隅に出す。e2e は Chromium だけなので Safari は手で確かめる（残るリスク） |
| device lost | 既存の再取得（`render-host.ts:661`）に任せ、戻らなければ再読み込みを促す |
| ファイルが取れない（404、`file://` で開いた） | 「http(s) で配る必要がある」と取れなかった path を出す |
| 音声を decode できない（`.ogg` などブラウザの対応の差） | 音なしで進め、文を出す。書き出しの報告でも `.ogg` / `.flac` を警告する |
| スクリプトの実行時エラー | 出力と同じ（そのコンポーネントを止めて続ける）。console に出す。行の対応は `rr-script:` 前提（`S/scripts.ts:71`）なので v1 は JS の行のまま |

## 書き出し先のフォルダの安全

- 書くのは空のフォルダか、前回の `export.json` があるフォルダだけ。後者は前回の一覧にあるファイルだけを消して書き直す。再帰的な削除はしない。
- project のフォルダの中と `userData` の中は拒否する（自動保存と監視の対象に入るため）。API の `dir` も同じ規則（0021 D）。
- 書き出した JS は配った先の origin で動く。`index.html` に CSP（`default-src 'self'`、`connect-src 'self'`）を入れ、スクリプトが外へ通信できないようにする。

## 範囲外と劣化のしかた

- MIDI、iPhone からの入力と操作（F5）、Show deck、panic、エディター専用の機能（Scene view、ギズモ、Frame Debugger、Console、AI API）は player に入らない。`debug.*` の設定は無視する。
- iPhone の入力を使う要素は、入力が無いときの出力の今の動きと同じ（深度から発生するレーンは何も出さない、背景は背景色）。報告に要素ごとに 1 行出す（Q-F63）。
- 書き出したフォルダのエディターへの読み戻しは作らない。閲覧の計測（telemetry）は入れない（0015 Q75）。

## 容量と読み込み時間の目標

数値は仮で、F6-0 と F6-7 で測ってから決定記録に書く。

- player の JS: minify 後 1.5 MB 以下、gzip 後 400 KB 以下（React と editor を含めない前提。F6-0 で実測する）。
- データ（シーン + タイムライン + GLSL + `shaders.json` + スクリプト）: 1 MB 以下を目安とし、超えたら報告に出す。`map` が大きければ `shaders.json` から外して行の対応をあきらめる。
- 音声: 1 ファイル 100 MB 超（GitHub Pages の上限）とフォルダ全体 50 MB 超を警告する。音声は全体を decode してメモリに置くので、長さ × 48 kHz × 2 ch × 4 byte（5 分で約 115 MB）を報告に出す。
- 読み込み: 開発用の Mac で localhost から開いて、クリックから最初のフレームまで 2 秒以内（パイプラインの作成を含む）。書き出しは 1 シーンで 10 秒以内。

## どう起動するか

- メニュー: File → Export Web Player…（`M/menu.ts:79` の File メニュー）。フォルダを選ぶ → 報告を表示 → 書き出し。
- コマンド: `export.webPlayer`（command registry、`effects: ['dialog']`）。
- API / MCP: `export.check {}`（報告だけを返す）、`export.run {dir}`。新規 `S/api/methods-export.ts` を `S/api/methods.ts:20-29` の一覧に足す。`rr-mcp` がカタログから tool を作る。

## テスト

- vitest: manifest の組み立て、`sceneFit`、表の鍵と引き方、スクリプトの specifier の書き換え（相対 `.js` と shim）、秘密・絶対パスが入らないこと、フォルダの規則、WebGPU が無いときの表示（DOM）。
- e2e `apps/desktop/e2e/export-web.spec.ts`: Electron の e2e で fixture のプロジェクトを `export.run` で書き出し、Node の静的サーバー（127.0.0.1）で配り、headless の Chromium で開く。確かめること: 最初のフレームが背景色だけではない、タイムラインの時刻が進む、console にエラーが無い、表に無い要求が 0 件、フォルダ外への要求が無い。fixture は slot の GLSL・VFX のレーン・スクリプト・音声・LUT を 1 つずつ持つ。

## 落とした案（理由を残す）

- **出力ウィンドウのビルドをそのまま配る**: editor / React / テスト用の hook が入り、`window.api` 前提の起動部が残る。
- **player を一から書く / 先に `packages/runtime` へ切り出す**: 上の「player の作り方」。
- **読み込み時に wasm でコンパイルする**: 上の「WGSL にする時期」。
- **main がコンパイルの要求を列挙する**: 上の「シェーダーの表」。
- **書き出しを project のフォルダの中に置く**: 自動保存と監視の対象に入り、Project パネルに大量のファイルが出る。
- **動画だけを書き出す**: スクリプトの入力と実時間の描画が無くなる。WebGPU が無いときの代わりとしては残す（Q-F64）。

## 未決の質問（ユーザーの判断。推奨を先に書く）

- Q-F63 iPhone の入力を使うシーン: (a) 入力なしで再生し、報告に出す（推奨。v1 の範囲を小さく保つ）; (b) 録画クリップを同梱する（大きさは未計測。数秒でも数十 MB の見込み）; (c) 合成の深度（`packages/vfx/examples/synthetic.ts` と同じ）を代わりに選べるようにする。
- Q-F64 WebGPU の無い閲覧者: (a) 案内文と、ユーザーが置いた動画か画像（任意）を出す。WebGL2（PaleGL）の player は別の計画にする（推奨。PaleGL の LICENSE と transform feedback 版の VFX が先に要る）; (b) F6 の中で WebGL2 の player まで作る; (c) 書き出し時にアプリが動画を録って同梱する。
- Q-F65 開き方: (a) http(s) で配る前提（GitHub Pages など。手元では `npx serve <dir>`。推奨）; (b) `index.html` をダブルクリックで開ける 1 ファイル（`file://` では fetch と module が止まるので全部を base64 で JS に埋める。音声は 1.33 倍）。
- Q-F66 player の画面に出す操作: (a) 開始画面（題名とクリックで開始）と全画面の切り替えだけ（推奨。作品としての再生を想定）; (b) 一時停止・シーク・音量のバーも出す（`timeline.transport` と seek を使う。UI が 1 タスク増える）。

## タスク

| ID | タスク | 触るファイル | 依存 | 状態 |
|---|---|---|---|---|
| F6-0 | spike（使い捨てブランチ、1 日まで）: (1) `startEngineService` を preload 無しの Vite のページで起動し、既定のシーンが描画されるか。Electron 専用の結合の一覧と JS の大きさを出す。(2) Playwright の Chromium を headless で起動し、macOS で WebGPU の adapter が取れるか、フォーカスを取らないか（`scripts/frontmost-watch.sh`）。Chromium の入れ方も決める。(3) 無効なエンティティと後から有効になるレーンのコンパイルの要求がいつ出るか。結果を本計画に書く | spike 用のページ `apps/player-spike/`（F6-5 で消す） | - | 済み（下の「F6-0 の結果」） |
| F6-1 | `sceneFit(scene, profile)` と `webgpu-player` profile: feature の不足を要素ごとに返す純粋関数（plugin の有無も含む）+ vitest | `F/profiles.ts:32`、`:145`、新規 `F/scene-fit.ts`、`packages/scene/src/registry.ts:71`、`packages/scene/src/modules.ts:360-363` | - | 済み |
| F6-2 | manifest（純粋）: 出力が読むファイルを scene / timeline / `functionFiles` / エフェクト / LUT / 音声から集める関数を 1 つ作り、`export.json` を組み立てる。秘密と絶対パスの検査、フォルダの規則 + vitest | 新規 `S/export/manifest.ts`、`S/function-files.ts`、`packages/timeline/src/file.ts` | G0d、G1d | 済み（`S/export/manifest.ts`: `buildExportManifest` / `checkExportFolder` / `planExportWrite`。ファイルの内容と hash は呼び出し側が渡す。カスタム module の GLSL は effect ファイルに含まれるため別ファイルは集めない） |
| F6-3 | シェーダーの表: 出力側の `compile` の記録、request `export.shaders`、未保存の検出、`compileVfxModule` と式の鍵 + vitest | `R/host/engine-service.ts:378`、`:422`、`:490`、`:999`、`R/host/protocol.ts`（`EngineRequests`）、新規 `R/host/engine-service/compile-record.ts` | G2a、F6-0 | 済み（`engine-service.ts` が preload の `compile` を `recordingCompile` で 1 回包み、4 か所と `module-files.ts` の `setModuleCompile`（module と式）に渡す。鍵と表の型は `S/export/shader-table.ts`（`<kind>/<id>/<code の sha256>`、kind は `slot` / `vfxModule` / `vfxExpr`、本文の欄名は C5 のため `text`）。問題は「target の最後の compile が失敗」と「適用中の text とディスクのファイルが違う / 読めない」。slot は target ごとに最新の成功 1 つ、module と式は code ごとに最大 256。毎フレームの処理は無い） |
| F6-4 | 出力側の継ぎ目を引数に出す: 音声とスクリプトの URL、`capture.onStatus`、`function-apply.ts` が使う関数の表を editor の外へ。既存の動きは変えない（既存の vitest と e2e が通る） | `R/host/engine-service/timeline-audio-browser.ts:27`、`R/scripts/script-loader.ts:191`、`R/stage3/stage3-runtime.ts:353`、`R/stage3/function-apply.ts:7`、`engine-service.ts:205-250` | F6-0 | 済み（`EngineServiceDeps` に `audioUrl` / `scriptUrl` / `capture` / `versions` / `acquireDevice` を追加し `output-boot.ts` が今の値を渡す。関数の表は `R/functions/function-table.ts`、`fromCompilerDiagnostic` は `R/functions/diagnostics.ts`、`useGizmoSettings` は `R/scene-view/use-gizmo-settings.ts` へ。境界の walker は `R/host/output-core-boundary.test.ts`。残る例外は `R/stage3/vfx/module-files.ts` の `defaultModuleCompiler`（`window.api.compiler`）の 1 件で、F6-6 で compiler を渡す） |
| F6-5 | スクリプトの書き出し: `transformScript` の書き換え先（相対 `.js`、shim）を選べるようにし、`scripts/**` を JS で書く + vitest | `M/script-transform.ts:104`、`:129`、`S/scripts.ts:41`、新規 `M/export/scripts.ts` | F6-2 | 済み（`transformScript` の `ctx.target: 'export'`: 相対は `.js`、app module は file から見た `<up>/rr/api/<module>.js`（module 名の `/` はフォルダ）。`exportScripts({scripts, modules, write})` は問題があれば何も書かず `problems` を返す） |
| F6-6 | player の起動部: web 用の部品、エディター役の port（`play.set`、`play.request` と resync への応答）、開始画面、表示の大きさ、「失敗時の動き」の表 + vitest | `R/host/output-boot.ts:31-52`（手本）、`R/host/transport.ts:45`、`:297`、`R/host/protocol.ts:133`、`:233`、新規 `apps/player/src/boot.ts` | F6-3、F6-4 | 済み（`apps/player/src/boot.ts` の `bootPlayer`。`export.json` → WebGPU と `limits` の確認 → シーン・タイムライン・`shaders.json` → クリックで `startEngineService`（`acquireDevice`、フォルダ相対の URL、capture 無し、`stage3Open`）→ `editor-port.ts` が snapshot・`render.resolution`・`play.set` を送り、`play.request` を `stepPlay` で、resync を snapshot で答える。compile は `shader-compiler.ts`（`shaderKey` で引き、無い鍵は shader 名つきの hostError と画面の隅の 1 行）。表示は `display.ts`（縦横比を保って収め、dpr は 2 まで）。失敗の表は `failures.ts` / `status-view.ts`。**仮**: 開始画面（クリックで開始 + 全画面の切り替え、`start-screen.ts`、Q-F66 (a) の最小）と WebGPU 無しの文（`no-webgpu.ts`、Q-F64 (a) の最小）は回答で差し替える。dev ページ `apps/player`（`vite.config.ts`、`fixture/`、record モードで `shaders.json` を作る）と `node apps/player/run.mjs`（headless の Chrome）。spike は削除） |
| F6-7 | `apps/player` のビルドと境界: Vite の設定、`index.html`（CSP）、shim `rr/api/<module>.js`、walker のテスト、容量の測定を本計画に追記 | 新規 `apps/player/**`、`R/host/x1-boundary.ts`（walker）、`scripts/check-package-deps.mjs:39`、workspace の設定 | F6-6 | 済み（workspace `@render-riff/player`（`npm run typecheck` と `eslint .` に入る。テストと `vite.config.ts` は `tsconfig.node.json`）。`npm run build -w @render-riff/player` が `apps/player/dist/` に `index.html`（CSP は `default-src`・`script-src`・`style-src`・`connect-src`・`img-src`・`media-src` が `'self'`、`object-src`・`base-uri` が `'none'`。style は `src/player.css` に出した）、`assets/`、shim `rr/api/<module>.js` を書く（`base: './'`）。shim は `src/script-shims.ts` が `moduleRegistry` の export 名から作る（build は `runnerImport` で `src/shim-files.ts`、dev はミドルウェア）。`render-riff/iphone` と `render-riff/midi` は同じ名前を export する stub で、console に「unavailable in the web player」を 1 回出し、入れた API の既定値のまま動く。walker は `apps/player/src/bundle-boundary.test.ts`（`index.html` の入口から。React・Electron・`main/`・`preload/`・`editor/`・`window.api` を拒む）。`stage3/vfx/module-files.ts` は `window.api` を読まなくなり、module compiler は engine service の `setModuleCompile` を読み込みのたびに引く（F6-4 の例外を削除）。`check-package-deps.mjs` の `APP_PKGS` に player。容量は「F6-7 の容量」） |
| F6-8 | 書き出しの実行と入口: main の writer（manifest → コピー + 表 + scripts + player のビルド成果物）、File メニュー、command、API `export.check` / `export.run`、報告の表示、CHANGELOG | `M/menu.ts:79`、`S/api/methods.ts:20-29`、新規 `S/api/methods-export.ts`、新規 `M/export/write.ts`、`M/api/` に handler | F6-1、F6-2、F6-3、F6-5、F6-7 | 済み（2026-12-22） |
| F6-9 | 通しの e2e `export-web.spec.ts` と読み込み時間の測定 | 新規 `apps/desktop/e2e/export-web.spec.ts`、fixture のプロジェクト | F6-0、F6-8 | 済み（2026-12-22） |

後のスライス（別に計画する）: F6-B「書き出し先として見る」プレビューと UI の無効化（A5 の残り）、F6-C WebGL2（PaleGL）の player と diagnostics の `'Backend'`（A4）、F6-D 複数シーンと動画の代わり。

並行できる組: (1) F6-0・F6-1（今すぐ。F4 と重ならない）。(2) F6-2・F6-3・F6-4（F4 の 3 タスクの後。`S/export/`、`engine-service.ts` の compile の 4 か所、継ぎ目の 4 ファイルで重ならないが、F6-3 と F6-4 はどちらも `engine-service.ts` を触るので順に入れる）。(3) F6-5・F6-6。(4) F6-7。(5) F6-8（`S/api/methods.ts` と `menu.ts` を触るのはこれだけ）。(6) F6-9。CHANGELOG の衝突は両方を残す。

## F6-0 の結果（2026-12-22）

spike は `apps/player-spike/`（`src/main.ts` が起動部、`vite.config.ts` の dev server が `/__spike/compile` で Node の wasm コンパイラを呼び要求を記録、`run.mjs` が Chrome で開く）。`bash scripts/frontmost-watch.sh -- node apps/player-spike/run.mjs base|toggle` で再現できた。F6-6 で消した（後継は `apps/player/run.mjs`）。

**(1) preload 無しの Vite のページで既定のシーンが描画される。** `defaultScene()` を `sceneDoc.snapshot`（`runtime` は `emptyScene()`。同じシーンを入れると `R/scene/scene-mirror.ts:71` の runtime 層の検査で拒まれる）と `play.set {playing: true, restart: true}` で送ると、グリッドが描かれ（スクリーンショットの 1.8% が点灯）、host は約 60 tick/s で回り、VFX 4 レーンと field がコンパイル・適用された。
- JS の大きさ（`vite build`、wasm を含まない）: minify 後 671 KB、gzip 後 219 KB（`gzip -9`。Vite の表示は 222 KB）。目標（1.5 MB / 400 KB）の半分以下なので「player の作り方」の決定は見直さない。
- 当たった結合（上の 5 か所に加えて）:
  - **GPU の device を取る人がいない**: app では stage-1 の canvas（React の `R/engine/EngineView.tsx:20` → Engine の起動、`R/engine/engine.ts:723`）が `acquireDeviceRenderHost` を呼ぶ。stage-3 の surface だけでは `R/host/render-host.ts:1139` の `wantsLoop` が device 待ちのままで、ループが始まらない。spike は起動部で `acquireDeviceRenderHost(getAppHost())` を呼んで解決した。F6-6 の起動部に入れる。
  - `R/host/output-boot.ts:42-49` の `window.api` の部品（差し替え前提どおり）。`engine-service.ts:1262` と `stage3-runtime.ts:353` は `?.` なので無くても動いた。音声とスクリプトの URL（`rr-audio:` / `rr-script:`）は既定のシーンでは通らなかった（バンドルには入る）。
- React と editor を引く経路: React は `R/host/scene-view-parts-output.ts:21` → `R/scene-view/scene-view-parts.ts:42` → `R/scene-view/gizmo-settings.ts`（`useSyncExternalStore`）の 1 本だけ（React の本体 18 KB 分）。editor は `R/editor/functions/app-functions.ts`（関数 id と既定の GLSL）と `R/editor/diagnostics.ts`（型と `fromCompilerDiagnostic`）の 2 ファイルを、`engine-service.ts`、`stage3-runtime.ts`、`function-apply.ts`、`user-passes.ts`、`sdf-maps.ts`、`frame-capture.ts`、`stage3/vfx/lane-controls.ts`、`live/apply-controller.ts` が import する。`R/capture/`（JPEG の decoder など、`stage3/view/stage3-view.ts:35-49`）と `R/midi/` も入る。どれも F6-4 / F6-5 の境界の walker で切る対象。

**(2) macOS の headless でインストール済みの Google Chrome（Playwright `channel: 'chrome'`、`headless: true`）は WebGPU が使える。** `navigator.gpu.requestAdapter()` が adapter（vendor `apple`、`metal-3`）を返し、フラグ無しでも `--enable-unsafe-webgpu` 付きでも描画された。`frontmost-watch.sh` の exit は全回 0 で、最前面のアプリと最上位のウィンドウの持ち主は一度も変わらなかった。注意: ページ内で `createImageBitmap(canvas)` で読むと黒になる（WebGPU の canvas は present 後にテクスチャが消える）。画素はスクリーンショット（`locator.screenshot()`）で見る。Playwright 同梱の Chromium は download が要るので試していない。**F6-8 / F6-9 の e2e は `channel: 'chrome'` の headless にする。** Chrome が無い機械では skip して理由を出す。preload 無しの Electron ウィンドウ案は使わない。

**(3) 出力がコンパイルを要求するのは次の時点だけ。**
- VFX のレーン（lane config の全レーン、`sleeping` でも）と field: Stage3 の view を開いたときに 1 回。シーンの有効・無効とは関係ない。全エンティティを無効にして戻しても要求は 0 件だった。レーンの集合はアプリ同梱の `lanes.config.json` で決まるので、タイムラインで後から動くレーンも起動時に要求済み。
- SDF の map: シーンが参照したとき（`sdfMapFiles` は無効なアクターも数える）。無効な sdf アクターを足した snapshot の 16 ms 後に `map` の要求が出た。
- stage-1 の compute、`surface`、`grade`、`fragmentPass`: エディターの `function.apply`（`engine-service.ts:728`）、last-good の復元（`:1363`）、resync（`:1104`）のときだけ。ファイルがあっても適用されていなければ出力は要求せず、既定のパイプラインで描く。
- 結論: 「出力が実際に送った要求の記録」は、出力が今描いているものの全部を拾える。有効・無効の切り替えのための全部コンパイルの手順は要らない。残る穴は 2 つ: (a) ディスクにあるが適用していない関数ファイル（本文の「未保存の検出」で書き出しを止める条件を「適用中の text とディスクが違う」に広げる）、(b) G2a の `compileVfxModule` と G2b の式は未接続なので確かめていない（F6-3 で同じ記録に乗るかを確かめる）。

## F6-7 の容量（2026-12-22）

`npm run build -w @render-riff/player`（Vite 8.3.8、minify、wasm を含まない）。gzip は `gzip -9`（Vite の表示は decimal kB で 687.46 kB / 228.62 kB）。

| ファイル | minify 後 | gzip 後 |
|---|---|---|
| `assets/index-<hash>.js`（全部入りの 1 chunk） | 687,469 B（671 KiB） | 225,492 B（220 KiB） |
| `assets/index-<hash>.css` | 711 B | 371 B |
| `index.html` | 996 B | 546 B |
| `rr/api/*.js`（shim 4 つの合計） | 916 B | 810 B |
| JS の合計 | 688,385 B（672 KiB） | 225,751 B（220 KiB） |

F6-0 の spike（671 KB / 219 KB）とほぼ同じで、目標（1.5 MB / 400 KB）の半分以下。chunk の分割はしない（`build.chunkSizeWarningLimit` を目標の 1500 KB にした）。

## 残るリスク

- headless の Chrome で WebGPU が使えることは F6-0 で確かめた。Playwright 同梱の Chromium と CI（Chrome の無い機械）は確かめていない。
- 出力側の import が React や editor の module を引く範囲は測っていない（`R/host/engine-client.ts` と `R/stage3/stage3-shell.ts` は React を import する）。F6-0 (1) で出す。
- 記録方式は、出力がまだコンパイルしていない要求を拾えない（F6-0 (3)）。
- Safari の WGSL コンパイラと上限の差は e2e で確かめられない。F6-9 の後に Safari で手で開く確認を 1 回入れる。
- F4 の G0d / G1d / G2a が遅れると F6-2 以降が始められない。その間は F6-0・F6-1 と Q の回答だけを進める。
- 音声の autoplay の制限で、クリック無しの自動再生はできない（ブラウザの仕様）。

## 決定ログ

- 2026-12-22 Q-F63〜Q-F66 は全部 (a)（進捗の 2026-12-22 の行）。記録は decisions/0044。

## 進捗

- 2026-12-22: 下書き r1。
- 2026-12-22: r2（Fable のレビュー。冒頭の行）。
- 2026-12-22: F6-0 済み（「F6-0 の結果」）。
- 2026-12-22: F6-1 済み。`sceneFit(scene, profile, ctx)`（`F/scene-fit.ts`）と `webgpu-player`（`TargetProfile.unavailableModules` を追加。iphone / midi は `runs-without-input`）。registry と modules は変更なし。effect の module 一覧と script の import は `ctx` で受ける（F6-2 / F6-8 が渡す）。
- 2026-12-22 F6-5 merged. exportScripts takes `{path, source}[]` (the F6-2 manifest has no script kind; F6-8 passes the scripts). Shim paths are relative from each file: `<up>/rr/api/<module>.js`, a `/` in the module name stays a folder (`rr/api/render-riff/vfx.js`); F6-7 builds the shim to match.
- 2026-12-22: F6-4 済み（表の行）。出力側の core（`engine-service` / `app-host` / `render-host` / `surfaces` / `transport` / `engine`）は React・`editor/`・`main/`・`preload/`・`window.api` を値で import しない（walker の vitest）。player は `acquireDevice: true` と、`audioUrl` / `scriptUrl` / `capture` を自分の値で渡す。
- 2026-12-22: F6-3 済み（表の行）。player は自分の要求から `shaderKey` で鍵を作って `shaders.json` を引く。stack entry id が `xp_` で始まる custom module は `vfxExpr` に数えられる（G2b の名前の衝突と同じ）。シーンから外した SDF map の成功と失敗は表に残る（書き出しは余分な鍵を含みうる。失敗は問題として出る）。
- 2026-12-22: F6-6 済み（表の行）。`export.json` に player が読む欄を足す前提: `resolution`（`render.resolution` の preset）、`limits`（必要な GPU の上限）、`functionFiles`（関数の表）、`scripts`（書き出した `scripts/**/*.ts` の一覧）。無ければ既定（1080p・確認なし・`{}`・`[]`）。F6-8 が書く。組み込みのエフェクトの `vfx/<name>.vfx.json` と関数の既定の本体は出力が fallback つきで読むので、書き出しに入れる（player は fallback を使わず、無ければ隅に 1 行）。既定のシーンでコンパイルを通るのは `fieldUpdate` の 1 件だけ（組み込みのレーンは G0d 以降コンパイラを通らない）。
- 2026-12-22: F6-7 済み（表の行と「F6-7 の容量」）。F6-8 は `npm run build -w @render-riff/player` の `apps/player/dist/` を書き出し先の root にコピーする（`index.html`、`assets/`、`rr/api/`）。
- 2026-12-22 ユーザーの回答: Q-F63 (a) iPhone の入力を使うシーンは入力なしで再生し、報告に出す。Q-F64 (a) WebGPU が無いときは案内文と、ユーザーが書き出し先に置いた動画か画像を出す（WebGL2 の player は別の計画）。Q-F65 (a) http(s) で配る前提（file:// の 1 ファイル化はしない）。Q-F66 (a) player の操作は開始と全画面だけ。F6-6 の仮の start-screen.ts は正式にする。no-webgpu.ts は「置いた動画か画像」を足す（小さなタスク F6-10: 書き出し先の `fallback.(mp4|webm|png|jpg)` を見つけたら案内文の下に出す。export.json に名前を書く。vitest）。
- 2026-12-22: F6-10 済み。書き出し先に置かれた `fallback.(mp4|webm|png|jpg)`（mp4 > webm > png > jpg の順に 1 つ）を writer が `export.json` の `fallback` に書く（`files` には入れない = 次の書き出しで消えない。この名前のファイルだけの既存フォルダは「空でない」扱いにしない）。player は `no-webgpu` / `no-adapter` の案内文の下に video（muted・loop・playsinline・autoplay）か img を出す。CSP は既に `img-src` / `media-src` が `'self'` で変更なし。`apps/desktop/src/shared/export/manifest.ts` の `ExportJson` に `fallback?` を足した（範囲外の 1 行）。- 2026-12-22: F6-8 済み。`M/export/write.ts` `exportWebPlayer(deps, info, dir)`（`dir` が null なら報告だけ）。窓側の情報は editor の内部 method `export.gather`（シーン名、`export.shaders`、新しい engine request `export.settings` = 解像度・関数の既定の path と本体・組み込みのエフェクトのファイル）。player のビルドはアプリに同梱する（electron-builder `extraResources` の `player/`、`scripts/package-dir.sh` がビルド。packaged のアプリに Vite もソースも無いため）。開発時は `apps/player/dist`（`RENDER_RIFF_PLAYER_DIR` で差し替え）。`export.json` の `files` は書いたファイル全部（種類 `shaders` / `script` / `player` を追加）で、次の書き出しはこの一覧のファイルだけを消す。フォルダはアプリ内のフォルダブラウザで選ぶ（OS のダイアログは UI04 / 決定 0017 と `scripts/check-native-controls.mjs` が main で禁じているため。`FolderPicker` に `export` の種類を足した。main が選んだフォルダを確かめて記録し、ページは書き出し先の path を渡さない。e2e は `globalThis.__renderRiffExportDialog`）。シーンのファイルは envelope のままコピーし、player が envelope を読む（`apps/player/src/load-export.ts`）。`limits` は `{}`（必要量の計算は未実装）。書き出したフォルダを headless の Chrome で開く確認は `node apps/player/run-export.mjs`（CSP つきの dist で描画、フォルダ外への要求 0、404 は `/favicon.ico` だけ）。
- 2026-12-22 F6-8 追記: 実アプリの `export.run` で確かめた結果、出力が Stage 3 の view を開いていないと表が空になる（F6-0 (3) のとおり、レーンと field のコンパイルは view を開いたときだけ）。`export.settings` に `stage3`（出力の Stage 3 runtime があるか）と `compiling`（答えの来ていないコンパイルの数）を足し、どちらも書き出しを止める理由にした（「View > Stage 3 camera view を開いてから書き出す」）。エフェクトのファイルが名前で参照するカスタム module のファイル（`vfx/<name>.glsl`）も書き出す（F6-2 の manifest は集めていなかった）。command `export.webPlayer` は API からは `disabled`（フォルダは `export.run {dir}` で渡す）。Stage 3 を開いた実アプリの書き出しを Chrome で開いて描画を確かめた（表に無い要求 0 件）。e2e の app path は `out-e2e/main` なので、F6-9 は `RENDER_RIFF_PLAYER_DIR` に `apps/player/dist` を渡す。
- 2026-12-22 統括の判断（F6-8 の質問）: (1) フォルダはアプリ内のフォルダブラウザで選ぶ（main の `dialog.show*` は決定 0017 の native-controls 検査が禁じる）。採用。(2) Stage 3 を開いていないと書き出せない件は、書き出し時に自動で開いてコンパイルを待つ形にする（新タスク F6-11）。(3) `export.json` の `limits` の計算は新タスク F6-12。G2c の取り込みで free lane の記録の kind が `slot` から `vfxModule` に変わる。web player がこのキーで引けるかは F6-9 の e2e で確かめる。
- 2026-12-22: F6-9 済み。`apps/desktop/e2e/export-web.spec.ts`: サンプルのプロジェクト（e2e の sketch root。既定のシーンに lit のレーン `voxels`、カスタム module `vfx/pointcloudUpdate.glsl` を使う `pointcloud`、free lane `free-particles`）を API で `stage3.toggle` → `export.check` → `export.run` し、フォルダ（`export.json` の一覧と実物の一致、`shaders.json`、`rr/api/*.js`、フォルダ外の path なし）を確かめ、127.0.0.1 の静的サーバーからインストール済みの Chrome の headless で開く（表に無い要求 0、フォルダ外への要求 0、404 0、console のエラー 0）。player に `favicon.svg` を足し、`/favicon.ico` の 404 を無くした。計測（開発用の Mac、localhost）: 書き出し 33 ms（21 ファイル、943 KB、データ 251 KB）、ページを開いて開始画面まで 104 ms、クリックから最初の描画まで 268 ms（canvas のスクリーンショットを繰り返して黒でなくなるまで。目標 2 秒以内）、描画の画素 2.2%。表は `slot/fieldUpdate` と `vfxModule/pointcloudUpdate` の 2 件。free lane の `acceleration` は、この e2e ではアプリも player もコンパイルを送らなかったので表に無い（編集して適用するまで送らない。player が送らないまま project のファイルと違う式で動くかは確かめていない）。G2c の取り込み後に送るようになれば、表に無い要求 0 の検査がそれを見る。
- 2026-12-22 統括の判断（F6-9 の質問）: free lane の `acceleration` は書き出しの時点ではコンパイルの要求が出ておらず、player は function file を適用しない。プロジェクトの `acceleration.glsl` を既定から変えたとき、player が同じ式で動くかを確かめて直す作業を F6-13 にする（G2c の取り込み後は free lane の要求が `vfxModule` の kind になるので、まず export-web.spec を stage4 で回し直して表を見る）。
- 2026-12-22 統括: F6-10 取り込み後の player の JS は gzip 後 241 KB（`vite build` の表示、F6-7 の 222 KB から G2c / G3 の分だけ増えた）。目標 400 KB 以下。
- 2026-12-22: F6-11 済み。`export.run` / File メニューは Stage 3 が閉じていれば自分で開き（`renderer/src/export/export-view.ts`）、出力の `export.settings` が「view 開 + compiling 0 + シェーダー表の件数が 2 回続けて同じ」になるまで 250 ms 間隔で待つ（上限 60 秒、超えたら Console にエラーを出して Stage 3 を閉じ直す）。書き出し後（失敗しても）開いたのが自分のときだけ閉じる（main が内部 `export.release` を呼ぶ）。`export.check` は何も開かず、Stage 3 が閉じていれば ok のまま notes に「will open it by itself」を足す。e2e は手動の `stage3.toggle` をやめた。
- 2026-12-22: F6-13 済み。再現: アプリで `acceleration.glsl` を既定と違う式にして保存・適用すると表に `vfxModule/acceleration` が入るが、player はそれを要求せず組み込みの free lane のまま動いていた（表のその 1 件のキーを変えても欠落が出なかった）。修正: player は表に free lane のコンパイル（kind `vfxModule`、id `acceleration`、source `default`）があるときだけ、書き出した `default/acceleration.glsl` を `function.apply` してから再生を始める（`apps/player/src/free-lane.ts`、待つのは最大 5 秒）。表に無いときはアプリも組み込みで動いているので何も適用しない。ファイルと適用中の文面のずれは既存の `not-applied` が書き出しを止める。export-web.spec に保存・適用と、表のその 1 件のキーを変えた 2 枚目のページで欠落として名指しされることを足した。
- 2026-12-22 統括の判断（F6-13 の質問）: 保存したが apply していない free lane の関数（`acceleration.glsl`）も、`export.check` が「保存済みで未適用」として挙げる（他の関数と同じ扱い）。`host/engine-service/compile-record.ts` の `notAppliedProblems` を直す小さなタスク F6-14 にする。
- 2026-12-22: F6-14 済み。`notAppliedProblems` が、一度も apply していない free lane（組み込みの acceleration で動いている）の保存済み `default/acceleration.glsl` が既定（`fixtures/acceleration-default.glsl`）と違うときも `not-applied` として挙げる（文言は他の関数と同じ。ファイルが読めないときは既定とみなして何も言わない）。vitest 追加。
- 2026-12-22: F6-12 済み。`export.json` の `limits` は `apps/desktop/src/shared/export/limits.ts` の `exportLimitsOf({ storageBytes })`（パーティクルプールの storage buffer が WebGPU の既定 = `maxStorageBufferBindingSize` 128MB / `maxBufferSize` 256MB を超えるときだけ、その値を記録。超えなければ `{}`）。値は engine request `export.settings` の `limits`（`exportSettingsOf` が `d.host.storageBytes` から計算）を writer が書く。player は元から `probeGpu` で `adapter.limits` と比べて文に上限の名前を出す。F6-12 で `limits` の失敗にも fallback の media を出すようにした（`no-webgpu.ts`）。
- 2026-12-22: F6-R1 済み（最終レビューの 1, 2, 3, 9）。(1) `file://` で開くと module が止まるので、classic script `apps/player/public/file-protocol.js`（CSP の `script-src 'self'` で通る）が「http(s) で配る」の文を出す（http(s) では何もしない）。(2) adapter の確認の後に `requestDevice` が失敗したら、`boot.ts` が同じ promise（`acquireDeviceRenderHost`）を待ち、adapter / device の文と fallback の media を出す（`engine-service.ts` は変えていない）。(3) `render-host.ts` に `onUncapturedErrorRenderHost` を足し、WGSL / pipeline の uncaptured error を画面の隅に `WebGPU error: ...` で出す。(9) `scripts.state` の diagnostics（読み込みの失敗）を隅に `Script <file>:<line>: ...` で出す。配線は `apps/player/src/failure-wiring.ts`（vitest）。e2e `export-web.spec.ts` に file:// と device の失敗を足した。
- 2026-12-22: F6-R2 済み（最終レビューの指摘 conc-1〜6, 8, 9 と spec-4, 6, 7）。`export.run` も picker と同じ `checkExportTarget`（実パス・名前・project / app data・リンク）を通す（host の `checkDir`）。Stage 3 は書き出し 1 回ごとの lease で持ち、最後の lease が返ったときだけ閉じる（`export-view.ts`、API は `api-<n>`、メニューは `menu-<n>`）。各ファイルは 1 回だけ読み、書くバイトの hash を `export.json` に入れる（音声はコピー後に hash し直す）。`export.run` は書く直前にシェーダー表を取り直し、キーが変わっていたら止める。再書き出しは過渡の `export.json`（新旧の和）→ 新ファイル → 旧ファイル削除 → 最終 `export.json` の順。temp は既存フォルダなら中の `.rr-export.tmp`、新規なら横の `.<name>.rr-export.tmp`、残っていたら次の回にファイル単位で消す。フォルダ内のリンクはフォルダの問題。生成ファイルとプロジェクトのファイルのパスの衝突は refused。host は project と関数ファイルを run を受けた時点で取り、待つ間に project が変わったら止める。メニューはフォルダ選択 → 報告のダイアログ（`ExportConfirm.tsx`）→ Export で書く。音声のデコードメモリを報告に出す。CHANGELOG に F6-10, F6-12〜14 と F6-R2。
