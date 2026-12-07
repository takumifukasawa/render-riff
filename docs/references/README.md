# references — 外部知識の持ち込み場所

エージェントは実行中に文脈へ入らないものを知らない。依存ライブラリの仕様、外部 API の契約、社内の設計規約など、判断の根拠にした外部知識はここに抜粋して置く（`<name>-llms.txt` や Markdown）。

| ファイル | 元 | 取得日 | 何に使うか |
|---|---|---|---|
| [naga.md](naga.md) | https://docs.rs/naga/30.0.2 + crate source | 2026-11-25 | GLSL frontend / validator / WGSL writer API and span behaviour for `crates/shader-compiler` |
| [apply-latency.md](apply-latency.md) | 自前計測（`npm run measure`） | 2026-11-25 | apply から最初のフレームまでの定義・計測手順・結果表（段階1 受け入れ条件 7） |
| [arkit-iphone16pro-report.json](arkit-iphone16pro-report.json) | S02 の生の計測 JSON（arkit-iphone16pro.md の根拠） | 2026-11-25 | 機械可読の元データ |
| [arkit-iphone16pro.md](arkit-iphone16pro.md) | 自前計測（iPhone 16 Pro 実機 spike, `apps/ios` `--spike-auto`） | 2026-11-25 | sceneDepth / personSegmentationWithDepth の対応・解像度・フォーマット・fps・マスクと depth の画素対応（段階2 S02） |
| [iphone-sender-s05.md](iphone-sender-s05.md) | 自前計測（iPhone 16 Pro 実機、`apps/ios` `npm run stream:check`） | 2026-11-26 | 送信側の fps・帯域・遅延・時計差（Wi-Fi / ケーブルのリンクローカル）、Bonjour の見え方（段階2 S05） |
| [live-capture-s08.md](live-capture-s08.md) | 自前計測（iPhone 16 Pro 実機、Mac アプリ + `scripts/live-soak.mjs`） | 2026-11-26 | USB / Wi-Fi の fps・Mbit/s・遅延、切替・再起動 5 回のキュー、RGB/マスク重なり、Wi-Fi 帯域飽和と u16mm-zstd の推奨（段階2 S08） |
| [device-check-stage2.md](device-check-stage2.md) | 自前計測（iPhone 16 Pro 実機、Mac アプリ + `scripts/usbmux-probe.mjs`） | 2026-11-26 | USB 既定（loopback listener への usbmux）、Wi-Fi OFF/ON の到達性、2 台目拒否・喪失時停止のタイミング、プレビュー等のユーザー確認結果（DV1） |
| [stage3-budget.md](stage3-budget.md) | 自前計測（`npm run measure:budget`、合成デモクリップのループ再生） | 2026-11-26 | 段階3 の GPU 予算（3 エフェクト <= 8 ms、60 fps）: レーン別 GPU ms の中央値 / p95、フレーム時間、timestamp-query の粗さ（T311） |
| [stage4-budget.md](stage4-budget.md) | 自前計測（`npm run measure:budget`、2 ウィンドウ構成、合成デモクリップ、1080p） | 2026-11-27 | 段階4 の A6 予算: 3 レーン+bloom+tonemap / post off / scene monitor / 4K の frame span・wall・frame interval・2 vsync 超の数・post chain GPU 時間、条件ごとの判定（T413） |
| [look-gap-limixer-rcam4.md](look-gap-limixer-rcam4.md) | LiMixer（ユーザーの Unity プロジェクト）と keijiro/Rcam4 のソースを読んで比較 | 2026-11-27 | 点群・ボクセル・軌跡のルックの差。パイプライン由来（HDR、Bloom、ACES、ライティング）とエフェクト設定由来に分類。段階4 の設計の入力 |
| [multiwindow-webgpu-spike.md](multiwindow-webgpu-spike.md) | 自前計測（spike S401, `e2e/spike-multiwindow.spike.ts`）+ Electron docs / W3C WebGPU WD | 2026-11-27 | 出力ウィンドウとエディターウィンドウの分け方: 1 デバイスで 2 ウィンドウ描画の可否と fps、2 レンダラーのメッセージ遅延・GPU 重複の代償、配置、推奨案（段階4 設計の入力） |
| [stage4-probes-s402.md](stage4-probes-s402.md) | 自前計測（spike S402, `e2e/s402-probes.spike.ts`、naga 30.0.2 + Electron 45.5 / Chromium 156 の Tint） | 2026-11-27 | 段階4 設計の入力: GLSL スロット + WGSL ホストの可否、Tint の一様性エラーと回避策（原文）、uniform 配列 stride、sRGB viewFormat、1080p / 4K の rgba16float / rg11b10ufloat + bloom の GPU ms、per-pass timestamp の過大計上 |

| [tint-probes.md](tint-probes.md) | 自前（T401, `e2e/tint-probes.ts` + `.spec.ts`、Electron 45.5 / Chromium 156 の Tint） | 2026-11-27 | naga は通すが Tint が弾く GLSL の形と回避策の一覧、実パスでの e2e、Electron 更新後の再実行手順（`npm run test:tint-probes`） |

| [output-placement-checklist.md](output-placement-checklist.md) | 自前（T412、実機の投影先ディスプレイで人間が確認する手順） | 2026-11-27 | 出力ウィンドウを外部ディスプレイ / プロジェクターに載せたときの確認項目（メニューバー、前面順、抜き差し、fps、Spaces）と結果の記入欄（段階4 受け入れ A9） |
| [one-engine-views-spike.md](one-engine-views-spike.md) | 自前計測（spike SV01, `e2e/spike-one-engine.spike.ts`、Electron 45.5） | 2026-12-01 | 1 エンジン複数ビュー: エンジンをエディターのメインスレッド / worker / 今の出力プロセスに置いたときの出力フレームの安定（エディター負荷下）、入力から描画までの遅延、2 つ目のビューの代償、リロード・クラッシュ・出力ウィンドウ再オープン時の挙動、worker での WebGPU と子ウィンドウの canvas 転送の可否（決定 0018 の入力） |
| [scripts-loading-spike.md](scripts-loading-spike.md) | 自前計測（spike SB01, `e2e/spike-scripts.spike.ts`、Electron 45.5 / Node 24.22 / Chromium 156） | 2026-12-07 | project の `scripts/**/*.ts` を出力ウィンドウに import する方式: privileged scheme・CSP（`script-src` に `rr-script:`）・CORS・generation をパスに入れた再 import・specifier の書き換えと列のずれ・`stripTypeScriptTypes` の位置保持とエラー位置の取り方・packaged の扱い、SB02 への go と推奨設計 |
- 元 URL と取得日を必ず書く（腐敗の検知に使う）。
- 全文コピーではなく、このプロジェクトが依存している部分の抜粋にする。
