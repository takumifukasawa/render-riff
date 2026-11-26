# iPhone LiDAR × WebGPU ライブコーディング 実装ブリーフ

## Claude Codeへの依頼

手持ちのLiDAR搭載iPhoneをRGB-Dカメラにして、MacのElectronアプリで実写と3Dエフェクトを合成し、描画と粒子の振る舞いをGLSLでライブ編集できるツールを作る。撮影とVFXの関係はRcam4、コードの書き味と編集画面・出力画面の関係はVEDAを参考にする。

実装は下の順に進め、まず **段階1の「GLSLを編集 → WebGPUで反映 → エラー位置をGLSLに返す」** を動かす。iPhoneを用意せずに検証できる構成にする。段階1で詰まったら、入力・生成WGSL・ブラウザの診断情報を残し、再現箇所を特定する。編集言語の変更は仕様変更として扱う。

## 想定構成

| 層 | 実装 |
|---|---|
| Macの編集・表示 | Electron＋Vite＋TypeScript。エディターと映像プレビューを用意し、後で投影用ウィンドウを追加できるようにする。WebGPUはChromiumのレンダラープロセスで使う |
| シェーダー変換 | GLSL 450（Vulkan向け）→ Naga → WGSL。WGSLとソース位置の対応表を同じ結果で返す。GLSLは描画にもComputeにも使える構成を目指し、まず粒子更新Computeで検証する |
| iPhone | CapacitorのWebViewで接続先・開始停止・状態表示を作る。SwiftプラグインがARKitでRGB・深度・カメラ姿勢を取り、Macへ直接送る。Capacitorブリッジは操作と状態通知に使う |
| 受信と再生 | Electron側のローカル受信サーバーがLAN上のiPhoneを受ける。ライブ入力と短い録画を同じフレーム形式で描画側に渡す。一人での編集時は録画のループや固定カメラを使える |
| GPU処理 | 深度から3D位置を復元し、実写とCGを深度で合成する。粒子の状態更新はCompute、描画はRender Pipeline。更新した粒子バッファをGPU上で描画に渡す |

## 段階1　粒子のライブ編集と診断

### 編集・実行の流れ

1. 固定の入力と粒子バッファを用意し、WebGPUのComputeと描画だけで粒子を動かす。
2. エディターには、例えば acceleration(position, velocity, time) のGLSL関数を表示する。ホスト側テンプレートが #version 450、バッファ宣言、バインディング、ワークグループ、粒子数と境界チェックを持つ。ライフタイムや色などは段階的に編集対象にできる。
3. まず Ctrl+Enter または適用ボタンで変換する。GLSLの編集内容・テンプレート・生成WGSL・対応表を同じリビジョンで管理する。生成WGSLで getCompilationInfo() の診断を取得し、createComputePipelineAsync() を実行する。描画シェーダーにも同じ流れを適用できる。
4. 最新リビジョンが成功したときだけフレーム境界で差し替える。固定のバインドグループレイアウトと粒子データ構造を使い、再コンパイルしても粒子の状態を維持する。失敗時は最後に成功した映像を継続する。遅れて返った古い結果や診断は破棄する。入力途中での自動反映は手動反映の計測後に追加できる。

### エラー位置は必須

**編集したGLSLが原因で位置を特定できるエラーは、Naga由来でもWebGPU由来でも、そのGLSLの該当範囲に下線を出す。** エディターでパス名、処理段階、メッセージも見られるようにする。

| 発生箇所 | 対応 |
|---|---|
| NagaのGLSL解析・検証 | 元のGLSL範囲を構造化して返す。組み立てたシェーダーのソース位置を、テンプレートに挿入する前の編集位置に変換する。単一挿入なら行オフセットで足りるが、複数断片に広げる場合は各断片の範囲を保存する |
| WebGPUのWGSL検証 | GPUCompilationMessage の offset / length を入口に、生成WGSL → 組み立て済みGLSL → エディターの対応表で戻す。WGSL側の座標はUTF-16コードユニット。バイト範囲を扱う箇所があれば日本語コメントや複数バイト文字を含めて変換を検証する |
| テンプレート・パイプライン・位置なし | 該当パスと設定項目、ブラウザのメッセージをエディター内に表示する。生成WGSLの該当箇所があれば参照できるようにする。ユーザーコードに対応する位置がなければ、適当な行には下線を引かない |

標準のNaga CLIとWGSL出力APIは、WGSLと元のGLSLの対応表を返さない。Rust側でNagaをライブラリとして使い、**WGSL生成時にIRのソース範囲と出力の文字範囲を記録する**実装をまず調べる。必要に応じてNagaのWGSL writerを小さく改修する。生成された変数や式の分解により常に一対一で戻るわけではないため、式・文・関数のうち根拠のある最も狭い範囲を採用する。行番号の差分はGLSLテンプレートの挿入位置に使い、WGSLからの逆引きは生成時の対応表で扱う。

### Electronとコンパイルの構成

- CLIでの変換確認は、メインプロセスから child_process.execFile() で行える。実行ファイルと引数を分け、preload側には対象パスとコードを渡す限定的なAPIを置く。ネイティブ実行ファイルを配布するなら、対象CPU向けのバイナリを同梱し、ASAR外に置いてパッケージ済みアプリで起動を確認する。
- 実運用候補は Electronの utilityProcess.fork() ＋ コンパイル済みWASMモジュールの再利用、またはNagaを組み込んだ常駐Rustヘルパー。ソースマップを返すため、標準CLIのラッパーだけで完結するとは想定しない。実行時のCargoやnpxのインストールには依存しない。
- 既測定値はサンプルComputeを各35回変換した際の参考値。Nodeを都度起動してWASMを読み込む方式は中央値82 ms・p95 179 ms、常駐NodeでWASMモジュールを再利用した方式は中央値2.0 ms・p95 2.7 ms。npx起動、Electron IPC、WebGPUコンパイル、画面反映は計測外。Mac実機の値として扱わない。
- 対象MacのElectronで adapter / device を取得できることを確認し、適用操作から新パイプラインを使う最初のフレームまでを計測する。GLSL変換、IPC、WebGPUのパイプライン作成、描画反映を分け、初回・連続編集の中央値とp95を記録する。

**完了条件**  
粒子が動いている最中にGLSL関数を書き換えると、既存粒子の動きが変わる。GLSLの未定義変数・型エラーを元の行に戻せる。Naga変換後にWebGPUがソース位置付きで返す診断も元のGLSLへ戻せることを、対象Electronで確認する。再現入力の準備には、対応表を維持したテスト用WGSLの差し替えも使える。その場合は対応表と診断UIの試験として記録し、自然に発生する変換後のエラーの確認と区別する。位置なしのパイプラインエラー、連続編集で応答順が逆転した場合、エラー中も前の映像が続く場合も確認する。

## 段階2　iPhoneの撮影・Macへの送信

- Capacitor＋Viteの画面から、Swiftプラグインの開始・停止・状態取得を呼ぶ。プラグインは接続状態やFPSなどをイベントで返す。iPhoneの滑らかなプレビューが必要になったら、同じARKitセッションのネイティブ映像にWeb UIを重ねる。初回の画角確認はMac側でもできる。
- ARWorldTrackingConfiguration で sceneDepth 対応を確認して有効化する。ARFrameからRGB、深度、内部パラメータ、camera-to-world変換、タイムスタンプを取得し、同じIDでまとめる。深度の信頼度、ARKitのトラッキング状態も扱う。人物だけを選ぶ表現では人物マスクを追加し、LiDAR深度との同時利用と画素位置の対応を対象iPhoneで確認する。
- 最初は同一LANで、縮小JPEG＋Float32深度＋メタデータをフレーム単位のバイナリWebSocketで送る。メタデータには形式のバージョン、フレームID、各画像の解像度、撮影時刻と時計の基準、深度単位、内部パラメータの基準解像度、軸・姿勢・行列の規約を含める。Float32配列は行ストライドを考慮して詰める。実機でカメラ・ローカルネットワーク権限と接続を確認する。
- エンコード・送信・受信のキューを有界にし、ライブ配信では処理待ちの古いフレームを落とせるようにする。送信前・デコード前の滞留や、切断復帰後に古いフレームが出ないかを計測・確認する。片道遅延を端末の時刻差から求める場合は時計を合わせるか、外部撮影で実測する。JPEG・生深度の帯域、電池・発熱、フレーム落ちを見てから別の圧縮方式を判断する。
- ブラウザ側の開発に使える短いRGB-D録画を保存し、再生入力とライブ入力を同じ形式にする。Swiftの送信実装を待たずに受信処理を試す場合は、Record3DのUSB配信と公式サンプルも候補。Record3DはiPhoneアプリ側に有料機能が必要。

**完了条件**  
iPhoneを動かしても、Mac側でRGB・深度・姿勢が同じフレームとして扱われる。録画を使って同じカメラワークを再現できる。配信・再接続を繰り返しても遅延やキューが積み上がらないことを対象機材で確認する。

## 段階3　Rcam4風の表示と実写合成

1. **色付き点群**。深度カメラの画素を内部パラメータで逆投影し、camera-to-world行列で変換する。RGBと深度の解像度差、向き、クロップ、上下反転を検証し、無効深度と低信頼度を扱う。ブラウザの表示サイズが変わっても投影とUVの対応を保つ。
2. **実写とCGの遮蔽**。iPhoneの視点に合わせた背景パスで実写の色と投影済み深度を書き、仮想オブジェクトの深度テストに使う。LiDARのメートル値を直接 frag_depth に入れず、CGと同じ投影の深度に変換する。深度未取得の画素にどう描くかを決める。
3. **3D粒子**。点群から粒子を生成し、位置・速度・寿命をComputeで更新する。カメラを振っても、過去に生成した粒子がワールド空間に残ることを確認する。GLSLのライブ編集で散る方向や渦を変えられるようにする。

**最初に見たいデモ**  
机付近に固定した仮想の立方体が、iPhoneを左右に動かしても同じ位置に見える。手を前に出すと立方体が隠れる。続いて、撮影した点から発生した粒子が空間に残り、録画をループしながらGLSLを書き換えると、既存粒子の動きが変わる。手持ち撮影とコード入力は一人の場合に切り替えて行う。ライブ入力のまま編集する場合は固定カメラで試す。

## 参照先

- [Rcam4](https://github.com/keijiro/Rcam4) · [送信側](https://github.com/keijiro/Rcam4/blob/6c4c505/Rcam4Controller/Assets/Scripts/FrameEncoder.cs) · [実写の深度も書く背景シェーダー](https://github.com/keijiro/Rcam4/blob/6c4c505/Rcam4Visualizer/Assets/Shaders/RcamBackground.shader)。既存Controllerを流用する場合はNDIの映像とメタデータを受ける変換処理が追加で必要。
- [VEDA.js](https://veda.gl/vedajs/) · [VEDAの投影用サーバーモード](https://veda.gl/features/server/)
- [Naga](https://github.com/gfx-rs/wgpu/blob/trunk/naga/README.md) · [WGSL出力API](https://docs.rs/naga/latest/naga/back/wgsl/fn.write_string.html) · [IRのソース位置](https://docs.rs/naga/latest/naga/struct.Arena.html#method.get_span)
- [WebGPU仕様](https://www.w3.org/TR/webgpu/) · [ElectronのIPC](https://www.electronjs.org/docs/latest/tutorial/ipc) · [Utility Process](https://www.electronjs.org/docs/latest/api/utility-process)
- [CapacitorのiOSプラグイン](https://capacitorjs.com/docs/plugins/ios) · [ARKitの点群サンプル](https://developer.apple.com/documentation/arkit/displaying-a-point-cloud-using-scene-depth) · [Record3DのUSB受信サンプル](https://github.com/marek-simonik/record3d/blob/master/demo-main.py)

---

## 合意事項（2026-11-25、grilling で確定）

上のブリーフ本文は依頼者の原文。以下はブリーフに対する合意・具体化で、矛盾する場合はこちらが正。設計判断の理由は `docs/decisions/0001`〜`0004`。

### 範囲
- 今回確定したのは段階1と、後から変えにくい前提のみ。段階2・3の細部は段階1完了後に詰め直す。

### 段階1の具体化
- 編集対象は粒子更新の Compute のみ。描画シェーダーは同じ「変換 → 診断 → 差し替え」API の形だけ用意し、編集 UI からは開放しない。
- 既定の粒子数 1,000,000、60fps を性能基準。粒子数は設定値。
- 固定 uniform ブロック: time, deltaTime, resolution, audio[8], midi[16]。段階1では audio / midi は 0（入力の実装は範囲外）。
- 適用: Cmd+Enter / Ctrl+Enter。Cmd+S は保存のみ（適用しない）。
- GLSL はディスク上のファイル（例: `sketches/<name>/acceleration.glsl`）。外部エディターでの保存を検知して再読み込み。リビジョン履歴はメモリのみ。
- 表示: 映像全面＋透明エディターの重ね表示が既定、ショートカットで左右分割に切替。見た目は CSS 変数 `--vj-*` のプリセットを本番中に切替可能。`backdrop-filter` は使わない。フォントは同梱。
- 段階1は開発ビルドで完了条件を確認し、最後にパッケージ版で WASM（ASAR 外）が読めることを 1 回確認する。

### 段階1の受け入れ条件（検査に落とす）
1. 粒子が動いている最中に acceleration 関数を書き換えて適用すると、粒子の状態（位置・速度）を保ったまま動きが変わる。
2. GLSL の未定義変数・型エラーが、エディター上の元の行・範囲に下線として出る（Naga 由来）。
3. WebGPU の `getCompilationInfo()` がソース位置付きで返す診断が、生成 WGSL → 組み立て済み GLSL → エディターの対応表で元の GLSL 範囲に戻る。日本語コメント（複数バイト文字）を含むソースで UTF-16 / バイト変換が正しい。テスト用 WGSL 差し替えで再現した場合は「対応表と診断 UI の試験」として記録し、自然発生のエラー確認と区別する。
4. ユーザーコードに対応する位置が無いエラー（テンプレート・パイプライン）は、パス名・処理段階・メッセージをエディター内に表示し、適当な行に下線を引かない。
5. 連続編集で応答順が逆転しても、最新リビジョン以外の結果・診断は破棄される。
6. エラー中も、最後に成功したパイプラインの映像が続く。
7. 適用操作から新パイプラインの最初のフレームまでを、変換・IPC・パイプライン作成・描画反映に分けて、初回と連続編集の中央値・p95 を対象 Mac で記録する。
8. パッケージ版アプリでコンパイラ（WASM）が起動する。

### 範囲外（段階1）
- 投影用ウィンドウ（設計上の余地は残す）、音・MIDI 入力、CSS のライブ編集、入力途中の自動反映、iPhone 側全般。

### 段階2の合意（2026-11-25、grilling で確定。理由は decisions/0004・0005）
- 対象端末は iPhone 16 Pro のみ。署名は無料 Apple ID（個人プロジェクト）。
- iPhone 側は Capacitor + Vite + React（Tailwind）の UI と、リポジトリ内の Swift プラグイン（ARKit 取得・エンコード・送信）。Capacitor ブリッジは操作と状態通知のみ。UI 変更はライブリロード。ARKit 非依存の部分は SwiftPM パッケージに分け Mac で `swift test`。
- 送受信は自前形式を TCP で。有線は USB ケーブル（usbmux）、無線は Wi-Fi（iPhone が Bonjour で告知、手入力も可）。iPhone が待ち受け、Mac が接続。~~両方あれば有線優先~~ → 0006 により既定は USB のみ（自動で Wi-Fi に切り替えない）。NDI は将来の入力として Mac 側の入力アダプタ層に差し込める形を残す（切り替え条件は 0005）。
- メッセージは長さ付き。種類: frame / ping-pong（時計合わせ）/ start-stop / config / status。frame = 固定ヘッダー + JSON メタデータ + バイナリ区画（JPEG RGB、Float32 深度、uint8 信頼度、任意の uint8 personMask）。正本は `packages/frame-format`、見本フレームで Swift と TS を相互検証。
- 既定: RGB JPEG 960x720、深度 256x192 Float32、30fps（有線・無線とも同じ、接続ごとに設定で変更可。Mac からの config 送信は最終レビュー修正 G1 で追加）。帯域不足なら深度を 16 bit mm + 可逆圧縮へ。
- 座標・行列は ARKit のまま送り、メタデータで規約を宣言。変換は Mac 側。時刻は ARKit タイムスタンプと送信時刻を両方送り、ping-pong で時計差を推定。
- Mac 側の受信・usbmux（自前クライアント）・Bonjour 探索・キュー・録画は utilityProcess。レンダラーへは MessagePort で転送。録画は受信 frame メッセージをそのまま追記 + 目次、1 本の既定上限 60 秒。
- iPhone 側にもプレビューを持つ（2026-11-26 追加）: 同じ ARKit セッションの映像をネイティブの Metal レイヤーで描き、その上に透明な Web UI を重ねる。表示モードは RGB / 深度カラーマップ / RGB＋人物マスク / 信頼度 / オフ。映像データは Capacitor ブリッジを通さない。
- Mac 側のデバッグ表示は当面 Cmd/Ctrl+Shift+D の重ね表示パネル（S07）。将来「デバッグ用の別ウィンドウ」に切り出す可能性が高い（2026-11-26 ユーザー）。投影用ウィンドウと同じ複数ウィンドウの仕組みで作れるよう、キャプチャの入力はウィンドウごとに独立して購読できる形（フレームポートはウィンドウ単位、共有ソースはウィンドウ内）を保つ。
- Mac 側の表示は確認用のみ（RGB、深度カラーマップ、信頼度、人物マスク、姿勢、fps・遅延）。表現は段階3。
- iPhone なしで試せるよう、Node の偽送信元と見本フレームを用意する。

### 実機確認の結果（S02, 2026-11-25、詳細 docs/references/arkit-iphone16pro.md）
- iPhone 16 Pro / iOS 26.4.1 で sceneDepth + personSegmentationWithDepth を同時使用でき、60fps を維持する。
- depthMap・confidenceMap・segmentationBuffer・estimatedDepthData は同じ 256x192 グリッドで、反転・回転なしで対応する（人物を映して確認）。capturedImage は 1920x1440（同じ 4:3）。RGB と人物マスクの画素単位の重なりは S05 で目視確認する。
- personMask は 0/255 の uint8。estimatedDepthData は Float32（資料の Float16 ではない）で、必要になったら任意区画として追加する。
- 内部パラメータ（fx/fy）はセッションごとに変わるので毎フレーム送る。

### リンクの方針（2026-11-26、decisions/0006）
- 当面は USB（usbmux）前提。iPhone アプリは既定でループバックのみで待ち受け、Wi-Fi の待ち受けと Bonjour 告知は明示的にオンにしたときだけ（「Wi-Fi（安全でない）」と表示）。
- Wi-Fi を本番で使うと決めたら、0006 の手順（ペアリング + 暗号化、2 台目の接続の拒否、データの軽量化、送信側の最新優先、ファジング）を先に入れる。

### 追加機能のプラグイン化（2026-11-26、decisions/0007 草案）
- 人体の骨格検出などの追加機能は、内部的にプラグインのように機能ごとに on/off できる形にする（iPhone 側の機能レジストリ、`feature.<id>` 区画、Mac 側のデコーダー登録）。実装は段階3の後。骨格検出の方法はまずユーザーの LiMixer プロジェクト（~/Documents/developer/LiMixer）を参考にする。

### 段階2の進め方（依存順）
1. 実機確認: iPhone 16 Pro で sceneDepth + personSegmentationWithDepth の組み合わせ（supportsFrameSemantics）、各解像度、画素の対応、fps への影響を確かめ `docs/references/` に記録する。
2. 共通フレーム形式で送る → Mac で録画 → ループ再生。
3. ライブ配信の作り込み（有界キュー、古いフレームの破棄、遅延計測、再接続を繰り返しても積み上がらないこと）。

### 段階2の完了条件（ブリーフの完了条件の具体化）
- [x] iPhone を動かしても、Mac 側で RGB・深度・信頼度・人物マスク・姿勢が同じフレーム ID で扱われる（有線・無線の両方）。— 機能は満たす。USB(usbmux) は実機で 30 fps・遅延 2〜4 ms・95〜110 Mbit/s、人物マスクと RGB の重なりも一致（`docs/references/live-capture-s08.md` §1, §2）。**Wi-Fi は機能は満たすが、質感のあるシーンでは 30 fps を満たさない**（21〜26 fps、遅延 240〜600 ms、約 80〜89 Mbit/s で飽和）。深度の圧縮（`u16mm-zstd`）等を次に実施する（同 §5）。
- [x] 録画をループ再生して同じカメラワークを再現できる。再生とライブで同じ読み込み経路を通る。— S06（`utility/capture/{recorder,player,recording-e2e}.test.ts`、`docs/architecture.md` Capture）。
- [x] 配信・再接続を繰り返しても遅延とキューが積み上がらないことを対象機材で計測し記録する。— 実機で 5 回の再起動（USB / Wi-Fi 各）と USB<->Wi-Fi 切替でキュー 0・重複 0・欠落 0（`live-capture-s08.md` §3）。ただし Wi-Fi の飽和時は送信側で遅延が積み上がる（§1, §5。受信側のキューではない）。
- [x] 偽送信元を使った受信・録画・再生・再接続の検査が iPhone なしで通る。— `utility/capture/{e2e,recording-e2e,session}.test.ts`（`harness check --full`）。

### 未確定事項
- 同梱フォントの選定。
- Naga 改修を上流に送るか。
- CSS ライブ編集を入れるか。

### 実装上の確定（T03, 2026-11-25）
- uniform の audio / midi は WGSL の uniform 配列ストライド制約のため `vec4 audioPacked[2]` / `vec4 midiPacked[4]` で持ち、テンプレートの `main` で `float audio[8]` / `float midi[16]` に展開する。ユーザー関数からは `audio[i]` / `midi[i]` で読める（Params 112 bytes）。
- 粒子数はテンプレートの定数（1..=4,194,240）。変更は再コンパイルで反映する（粒子バッファの再確保を伴う）。段階1では操作画面からの変更 UI は持たず、コード上の設定値（既定 1,000,000）とする。
- 60fps 基準: 1,000,000 粒子で約 117〜120fps（表示の垂直同期上限、M4 Pro、2026-11-25 の self-test / measure）。
