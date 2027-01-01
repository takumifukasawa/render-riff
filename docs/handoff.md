# handoff — 現在地

<!-- 最終更新は絶対日付で。session-handoff が更新し、session-catchup が最初に読む。 -->

最終更新: 2027-01-01

## いま何をしているか（1〜3 行）

backlog sweep（docs/plans/active/backlog-sweep.md が正）。VFX の `Value` と値の表、自作のポストパス（G5）、マテリアル（F4 の M1a〜M3）、隠れた Stage 1 の描画の停止（S1H）、外部 API の仕組みの npm パッケージ化（S2c）まで `stage4` に merge 済み、788753b1 まで push 済み。その後の不具合の修正（NEXT の先頭）、アイコン、マテリアルの M4（2026-12-26 に完了）は未 push。動いている実装役と worktree は無い。次はユーザーの試用（NEXT 0〜0a）。マテリアルの統括は 2026-12-26 に `render-riff-main` のセッションへ移した（ユーザー。M4 は完了、試用は NEXT 0++++）。外部 API（`app-mcp-bridge`、silverbox との共通化）の統括も同日に `render-riff-main` へ移した（続きは shared-ai-access.md の「現在地と次の一手」）。

## 状態

| 項目 | 状態 | 出典 |
|---|---|---|
| 段階1〜3 | 完了・push 済み（main） | plans/completed/ |
| 段階4 | 4a / 4b / 4c、試用後の作業、最終レビュー修正（RV / PF）、UI kit（0017、UI03-UI12）、応答性（RF01-RF04）、SV01 spike が `stage4` に merge 済み。残りは T408 と backlog（T419 / T420）。SV02 も完了 | 計画の Tasks 表と決定ログ、decisions/0011-0018 |
| F7 | 完了・試用済み・push 済み（2026-12-06） | plans/completed/f7-ai-control.md |
| F1 | slice A / B / C 完了・push 済み（slice C は b6a6887、2026-12-09）。slice C: `render-riff/iphone`・`render-riff/midi`（plugin、`project.json` の `settings.modules` で無効化、Inspector の Modules セクション）、`render-riff/vfx` の `burst`、MIDI の keyboard device（Inspector の MIDI、既定 off、keymap は localStorage）、デモ `sketches/scenes/f1-demo.scene.json` + e2e。最終レビュー 4 観点（high 0）→ RC01 / RC02。slice D（spawn）は A〜C の試用後に決める | plans/active/f1-scripts.md |
| push | `stage4` は 788753b1 まで push 済み（2026-12-25、ユーザー了承）。その後の不具合の修正 12 件分、アイコン、M4 の全部、ビルド版の設定の保存先（d1fa4ecc）は未 push で、push はユーザーの指示を待つ | `git log --oneline origin/stage4..HEAD` |
| SV02 | SV02a-i・SV02f・最終レビュー修正（SV02R / SV02R2）まで merge 済み（42f173b）。エンジンが Scene view のパーツを描く形だけになった（フラグと 2D の描画は削除）。ユーザー目視済み | plans/completed/sv02-engine-drawn-gizmo.md |
| 検査の高速化 | 完了（CS01〜CS06、CSR01、2026-12-09）。タスクの `--since` は関係する e2e だけ（areas.json + smoke 5 本、docs だけなら 30 s）、`--full` は全部。e2e は機械全体で 1 本ずつ（`scripts/e2e-lock.sh`）なので worktree を並べてよい。人の作業: 本番の機材で `IDLE_FRONT=1` の idle spike（tech-debt RF01 "CS06"） | plans/completed/check-speed.md、decisions/0025・0026 |
| テスト方法の見直し | 完了（TS01〜TS11、2026-12-20）。近傍 1 段・channels は型の規則（決定 0027 の追記）、T テストは perf の範囲だけ・`--full` は 2 段（決定 0040）。全体の秒は `node scripts/e2e-report.mjs` と `.reports/last-perf-report.json` | plans/completed/test-strategy.md |
| harness | 2.24.0（2026-12-27 に自動更新、ea38c759）。GitHub の `main` には 2.38.0 が出ている（2026-12-29）。次の session の開始時に自動で上がらなければ `bash .harness/bin/harness update`。上がったら変わったファイルだけを 1 commit にする。`docs/roles/` の 3 ファイルは雛形と差がある。スレッドで並行に進める前に差を写す。push の関門（2.15.0）は `.githooks/pre-push` から呼んでいる。残りの手順は NEXT 0b。既知の失敗は spec 単位で書ける（tech-debt に「既知の失敗: `e2e` `<spec>`」。今は使っていない）。実装役の検査は `E2E_CHANGED_SPECS_ONLY=1 harness check --task <ID> --since <start>`（決定 0039）、`--full` は最終レビューとリリースの前 | `bash .harness/bin/harness status` / `doctor`、決定 0039 |
| Settings パネル | 済み（2026-12-21、同じブランチ）。選択なしの Inspector は空で案内 1 行、設定は全部 Settings パネル（Window > Panels > Settings）。R5〜R8 で Inspector の Toggle / Segmented / Slider も vernia-ui に。vernia-ui 0.3.5（NumberField の `typed={false}`・キー・`valueText`・`fixedPrecision`・`data-force`）は 0.3.5 に上げて Seek など 5 か所を戻した（V35、2026-12-21） | plans/completed/inspector-scene-settings.md、decisions/0013 の 2026-12-21 追記 |
| デザインガイドライン / vernia-ui | DG0〜DG6 済み（`stage4` に merge 済み、push 済み）。desktop の kit の入力部品は中身が npm の `vernia-ui@^0.5.0`（決定 0041 の追記）。高さ 18 px・Geist 11 px。ガイドラインは `docs/design/`、一覧は ui-lab の Guidelines ページ（`npm run dev -w @render-riff/ui-lab` → `http://localhost:5180/?page=guidelines`） | plans/completed/dg6-vernia-kit.md、docs/design/README.md |
| プロジェクトのスキル | `worktree-task` / `dev-run`（`scripts/agent/`）。汎用版は agent-skills の PR #2（`parallel-worktree-task` / `skill-candidates-from-logs`、レビュー待ち） | `.agents/skills/`、docs/README.md |

## NEXT（依存順）

- **再開したらまずここ（2026-12-29）**: 動いている実装は無く、次の 2 つ（M4 の試用、push）はユーザーの返事か操作を待っている。互いに依存しない。
  - M4 の試用の感想（0++++）。指摘が出たら直す。ユーザーの作業用に、ビルド版を `~/Applications/RenderRiff.app` に置いた（d1fa4ecc の時点のコード。更新は `npm run smoke:packaged` の後に `apps/desktop/dist/package/mac-arm64/RenderRiff.app` を複製する。使用中なら入れ替える前に聞く）。設定は `~/Library/Application Support/RenderRiff` で、開発版（`@render-riff/desktop`）と分けた。ユーザーが開いて実際に分かれたかは未確認。
  - 開発版は止めてある（ユーザー、2026-12-28）。ユーザーのために起動した開発版は、区切りで止めるかを聞く（learnings の 2026-12-28）。
  - `sketches/project.json` の未 commit の差分（`surfaceMigrated: true`）は、開発版が起動時に書いたもの。commit するか戻すかは決めていない。
  - `stage4` の push の了承。2026-12-27 に準備（セキュリティのレビューと固有名詞の確認）から始めてよいかを聞き、返事はまだ無い。`--full` は済んでいて、残りの手順は 0b。
  - silverbox との連携は保留（ユーザー、2026-12-28）。言われるまで再開せず、待ち受けも掛けない。記録は plans/active/shared-ai-access.md の「現在地と次の一手」。
- **ブラウザで開く開発版 `npm run dev:web` を `stage4` に取り込み済み、未 push（2027-01-01、74c512ad）**: スクリプト、別プロジェクト、書き出し、ドラッグでの取り込み、出力ウィンドウ、キャプチャにも対応した。仕組みと違いは [web-dev.md](web-dev.md)、残りは [計画](plans/active/web-dev-coverage.md)（外部 API）。ユーザーの試用待ち。未確認: iPhone の実機接続と録画、MIDI、音声、パスのコピー、Finder 表示、Open in editor。
- **不具合の修正 12 件分を `stage4` に取り込み済み、未 push（2026-12-25）**: DA1 / DA2（ファイルの改名・保存・undo）、RA1 / RA2（Stage 3、VFX、描画）、TF1（Timeline）、PA1（Web player）、CF1（撮影と MIDI）、AF1（外部 API）、SH1 / SH2（ウィンドウ、メニュー、IME、キー）、SC1（シーン編集）、VS1（スクリプトと VFX）。内容は CHANGELOG の [Unreleased]、調査の報告は `.harness/state/reports/HUNT-*.md`（git 管理外）。
- **アプリのアイコンを組み込み済み（2026-12-25、ユーザーが高架橋案の 50% を採用）**: 元は `apps/desktop/resources/icon/render-riff.svg`。直したら `npm run gen:icons` で macOS / Windows / iOS / Web player の画像を作り直す。`npm run dev` の Dock は Electron のアイコンのまま。
- **ユーザーが決めること（直していない）**: 切り替えをキャンセルしても Play が止まる（H9）、エディタを閉じた macOS の File メニューが効かない（H10）、マウスで選ぶ Edit > Undo がシーンに効かない（H11）、フォルダ一覧で行を選んで Open すると親フォルダが開く（H3 の残り）、Timeline が動かす値の Keep（S6）、動かした親の下へドロップすると位置が飛ぶ。どれも tech-debt の 2026-12-25 の項目。
- **決めて実装したこと（変えられる）**: 複製した範囲の中への参照は複製先を指す（SC1）。Apply した VFX モジュールは保存か外部の変更まで使い続ける（VS1）。macOS 以外は、エディタを閉じて見えるウィンドウが無くなったら終了する（SH1、Windows では未確認）。適用できない undo は捨てて Console に出す（DA2）。値の変わらない `set` は undo に入れない（AF1）。
- **`harness check --full` は baa6b538 で pass=25 fail=0**（2026-12-26、M4 の全部と、メニューがパネルの境目でクリックを取れない不具合の修正を含む）。その後の製品側の変更は d1fa4ecc（`electron-builder.yml` の `extraMetadata` と packaged の smoke）だけで、`npm run smoke:packaged` と commit 時の検査は通ったが、`--full` は回していない。push の前に関門が求めれば回す。
- **2026-12-25 の作業（push 前レビューの修正と見た目）は `stage4` に取り込み、push 済み**: RQ1（改名・削除と保存）、VR1（ダブルクリックで effect の値に戻す）、PL1（player の post）、SV1（シーンファイルの外部変更の確認）、RD1（描画の後始末）、MS1（終了・再読み込み・閉じる前の確認ほか）、UD1（ヘッダー 32 px、行間 2 px、タブ 22 px）、FP1（full pass の設定を Post Process Volume に保存）。内容は CHANGELOG の [Unreleased]、直さなかった指摘は tech-debt の 2026-12-25 の項目。
- **ユーザーの目視待ち**: macOS のウィンドウのボタンが 32 px のヘッダーの中央に見えるか（`RENDER_RIFF_BACKGROUND=0 npm run dev`）。シーンファイルを外で変えたときの帯（Reload / Keep mine）と、保存していないシェーダーがあるときの終了の確認の見え方。
- **push の前に履歴を 2026-12-25 に書き換えた**（公開しない情報を 2 つの文書から除くため、ユーザー了承）。docs の hash は新しいものに直した。それより前の会話やレポートにある hash は、`.harness/state/private/map.txt`（git 管理外）で引く。元の先頭は手元だけの ref `refs/backup/stage4-before-redact` にあり、push しない。
- **push した 788753b1 の `harness check --full` は pass=25 fail=0**（2026-12-25、MT1 と MT2 の取り込み後。push した先端と同じ）。その前の 4e5ff2cb では `project-open.spec.ts` が落ち、Clear Recent の後に古い一覧がメニューへ戻る製品の不具合だったので直した。
- **いまの作業は docs/plans/active/backlog-sweep.md の表が正**（2026-12-21〜）。進行中の worktree は `git worktree list`。`.harness/state/stages.json` の status は取り込み後に更新していないものが多く、`todo` のままでも済んでいる。済みかどうかは計画の表と git log で見る。


0. **VFX パネルの試用（ユーザー、2026-12-22 途中）** アプリを `npm run dev` で起動し直す（FX-FP の後のコード）→ Hierarchy > Particles > Inspector の Effect `free-particles` > 鉛筆（Edit effect）で右の列の VFX タブが開く。粒子を出すには View > Stage 3 camera view（Cmd+Shift+C）を開き、VFX パネルのヘッダーの Throttle を上げる（2026-12-22 に追加。Stage 3 パネルの Throttle と同じ param）。試す操作の一覧は plans/completed/g3-vfx-stack-ui.md の受け入れ条件。
0+. **`Value`、式、値の表の試用（ユーザー、2026-12-24 から）** VFX パネルの Update の `+` → `Value` に名前を付け、ほかの module の param から `local.<名前>` を式か bind で読む。パネルの下の「Particle values」で結果の数値を見る。試用の後に VX2（文字を打たずに計算）、VX4（共通関数）、G6（グラフのキャンバス）が要るかをユーザーが決める。計画: plans/active/vfx-expressions.md。
0++. **ポストパス（G5）の試用（ユーザー、2026-12-24 から）** プロジェクトの `post/` に `<名前>.post.json` と `<名前>.glsl` を置くと、自作のポストパスが足される。実装と最終レビューの修正は `stage4` に merge 済み（`56d9c4b7`、push 済み）。Stage 3 を開いている間は、隠れた Stage 1 を描かない（S1H、`33b88a7d`）。アプリは起動し直してから試す。試用の後に P5、P6、P8b、値のパネルをやるかをユーザーが決める。計画: plans/active/post-passes.md。
0++++. **マテリアルの M4 の試用（ユーザー、2026-12-26 から）** SDF のマテリアル、画像（色、法線、roughness、metallic、GLSL が宣言したもの）、書き出しまで `stage4` に取り込み済み、未 push。アプリは起動し直してから試す。Project パネルに png / jpg / webp を落とす → `materials/` の `<名前>.material.json` を選ぶ → Inspector の Textures で画像を選ぶ → Hierarchy で mesh か SDF Object を選ぶ → Inspector の Material で選ぶ。繰り返しは UV Scale。Finder からの実際のドラッグは未確認。計画と決定ログ: plans/completed/f4-m4-materials.md。
0+++. **マテリアル（F4 の M1a〜M3）の試用（ユーザー、2026-12-24 から）** プロジェクトの `materials/` に `<名前>.glsl` と `<名前>.material.json` を置く → Hierarchy で mesh を選ぶ → Inspector の Mesh > Material で選ぶ。ファイルの値は Project パネルで `<名前>.material.json` を選ぶと Inspector で編集でき、MIDI パネルの各 Slot からも割り当てられる（M3）。最終レビューの修正まで `stage4` に merge 済み（51e1e9dd、push 済み）。アプリは起動し直してから試す。試用の感想は M4 の続きに反映する。計画と未確認の項目: plans/active/f4-m3-materials.md、f4-materials.md。
0-. **free-particles の既定は Throttle 0 のまま**（ユーザー 2026-12-22、spec lidar-livecoding.md:98「既定オフ」）。見つけにくい問題は VFX パネルのヘッダーの Throttle（`vfx-stack/ThrottleRow.tsx`）で対応済み。選択した entity（1 つだけが使う effect ならその entity）のレーンを動かし、effect ファイルと undo には入らない。
0-2. **VFX を entity ごとに変える（実装済み、試用待ち、2026-12-23）** 同じ effect を複数の entity に置き、色・位置・Throttle を entity ごとに保存できる。`free-particles` も同じ（Stage 3 では entity ごとに粒子を持ち、stage 1 の表示は Engine のまま）。計画と決定ログ: plans/completed/vfx-entity-instances.md、plans/completed/free-particles-unify.md。stage4 に merge 済み、push 済み。
   - 試し方（ユーザー）: Hierarchy で Particles を複製 → Inspector の Transform で離す → Particles の `out slow` の色を変える → Throttle を上げる → View > Stage 3 camera view。
   - 決定（ユーザー 2026-12-23）と続きの実装: 複製しても `spawn seed` は変えない、動作中の seed の変更で粒子を置き直さない。色は色見本つきの 1 行、上書きした行は左端の棒と輪の点（VO1）。MIDI パネルで slot ごとに param を選び、`project.json` の `settings.midi.targets` に保存する（VM1）。plans/completed/vfx-instances-followup.md。その後 RX1（外部編集の見落とし、書き出しのシェーダー待ち）と vernia-ui 0.4.0 も入れ、`harness check --full` は da127479 で pass=25 fail=0。
   - MIDI も試す: MIDI パネル → 空いている Slot の「unbound」ボタン → 複製した entity の Throttle を選ぶ → つまみを動かす。テストは仮想の MIDI 入力だけで、実機の MIDI では未確認。
   - 負荷（FU3 の前 → 後、1M 粒子 + 3 レーン、1080p）: 約 75 fps → 約 104 fps。2 つ置いたときは未計測。詳細は tech-debt の「Free particles as lanes: frame cost」。
0a. **F5 の実機の手順（ユーザー）** F5-0（実機の spike）と F5-9b（実機の遅延: 撮影中 p50 35 / p95 60 ms、止めている間 p95 25 ms）。手順: iPhone を USB で接続 → 出力ウィンドウ（Stage 3）を開く → `render-riff/remote` を有効（`modules.set` か project.json の `settings.modules`）→ 左のドックの Remote タブ → iPhone でリモートを開き、撮影中と停止中に 1 分ずつ操作。画面の Latency は直前 1 回だけなので、p50 / p95 は統括が `remote.get` の `latencyMs` を 100 ms ごとに集めて出す。測った値は plans/active/f5-iphone-control.md の進捗に書く。済めば F5 の計画を completed/ へ。
0b. **push は済み（2026-12-25、788753b1 まで）** 次の push でも、まだ push していない範囲のセキュリティのレビューと `push-gate.sh --stamp`、未登録の固有名詞をユーザーに見せてからの `pre-push.sh --reviewed` が要る。前に見た語は、push 済みの履歴に無い候補だけに絞ると確認しやすい。
0c. **残りの負債** docs/tech-debt.md の 2026-12-22 の項目: メニューからの書き出しの短い隙間、VFX のドラッグ中に別クライアントが同じ param を変えたとき、G2c の 1M 粒子 +5% の未証明。2026-12-23 の項目: free-particles を 2 つ置いたときの負荷は未計測、sdf.spec A5 が全検査で 1 回だけ基準を下回った。
0. **デザインガイドライン / DG6（完了、目視待ち）** ユーザーが desktop を触って 18 px の見た目と操作を確かめる（`RENDER_RIFF_BACKGROUND=0 npm run dev`）。ui-lab の Guidelines ページの下の方と 240 px の列はまだ目視していない。後に回すもの（vernia-ui の Tooltip などの部品、18 px で窮屈な所）は plans/completed/dg6-vernia-kit.md の進捗の末尾。
1. **slice C の試用（ユーザー、2026-12-20 開始）と次の slice の計画** 指摘（plans/active/f2-timeline.md の決定ログ 2026-12-20）: (1) Cmd+C / Cmd+V の clip の貼り付けが「select a track row first」で断られる → CP1 で直した（コピー元の track に貼る、断る文は「click a track row ... then paste」。push 済み）。(2) keyframe のコピペがほしい → 次の slice に入れる（ユーザー了承）。(3) f1-demo の開き方 → Project パネルでダブルクリックか、パレットの Open Scene。その後の KC（key のコピー / 貼り付け / Duplicate）、EE（独自 easing の編集）、LS（clip のループ / 速度）は 2026-12-22 までに済み（backlog-sweep.md の表）。残りはアプリでの試用（ユーザー）。
   - 後回し（0029 / 0032 / 0033 / 0035 / 計画の "D (later)"）: Normalize、clip の入れ子、重み付き tangent、clip の blending、entity なしで param の key を打つ、Project パネルの rename と参照の書き換え。
   - 次の slice の実装役は 60 turn 前後に分け、指示に「Entry points」を書く（決定 0039）。同じ集計（`python3 scripts/agent/transcript-tokens.py <実装役の transcript>`）で CA5〜CA8b（93〜125 turn、2.1〜3.5M）と比べる。
2. A7（grade）の揺れは A7I（2026-12-19）で調べた: 負荷 4〜90 と 2 つ目のアプリの描画の下で 13 回とも通り、再現しなかった（環境要因と判断。assert は弱めていない）。apply の終わりが自分の 300 ms の標本の外に出ると後の apply の区間まで失敗に数える潜在的な不具合を直した。再発したら次の e2e が上書きする前に `apps/desktop/e2e/.reports/last-report.json` を退避する（tech-debt の A7 の項）。
3. F1 の試用（ユーザー）: デモ `sketches/scenes/f1-demo.scene.json`（手順は `sketches/scripts/f1-demo/README.md`。2026-12-20 にユーザーへ説明済み: 数字キーで MIDI Cube、J K L ; でカメラと Sparks、Modules は `project.json` の `settings.modules` で無効にして確かめる）。確かめてほしい決定: keyboard device は packaged でも使える（既定 off）、keymap は localStorage。その後 slice D（spawn）を決める。
4. 残り（どれも人の作業）: T408（LiMixer とのルック比較、人間）、プロジェクターでの配置の確認、Windows のメニューバーの目視。
5. 後で決める: 見た目の調整（Storybook は入れず、0017 の design reference page + `vj-tokens.css`）、拡張の付け外し（F5 と一緒に設計）。native wgpu は別セッションで扱う。

## 未確定事項（人間の判断待ち）

- エディタを閉じても出力ウィンドウが描画を続ける（2026-12-28。約 20 時間で 1 プロセスの CPU 時間が約 6.3 時間、上位 3 プロセスで CPU 約 87%）。抑えるか知らせるかはユーザーが決める。本番で出力だけを使うことがあるので、自動で止めない。
- ビルド版の外部 API は既定で閉じていて、開くには起動の引数 `--render-riff-api` が要る（ビルド版では未確認）。設定画面にオン・オフを付けるかを提案し、返事はまだ無い（2026-12-28）。

- harness の統括の雛形への更新（必須）と Stop hook の時期は決定済み（ユーザーから一任、2026-12-24）。tech-debt の 2026-12-24 の項目を見る。

- `git branch -D` と `git reset --hard` は deny から ask に変わった（agent-harness 2.14.0、issue #27、2026-12-20）。実行のたびに確認のダイアログが出る。

- 同梱のサンプルに `scripts/`（F1 デモ）を入れるか。今は入っておらず、packaged の smoke（PK1、2026-12-19）は自前のスクリプト 2 つを足して確かめている。

- `sketches/default/acceleration.glsl` の未 commit の変更はユーザーの指示で破棄した（2026-12-19。差分は `.harness/state/reports/user-acceleration-glsl.patch`）。`sketches/timelines/timeline.timeline.json` / `timeline-2.timeline.json` は commit しない（ユーザー 2026-12-19）: Prettier で整形し、`.git/info/exclude` でこの clone だけ無視した（`--since` の変更扱いと全 e2e の実行が止まる。アプリが書式を戻すと `--full` の format が再び落ちる）。


- タスク管理を GitHub issue と `.harness/state/stages.json` のどちらを正にするか（Orca のワークフローに載せる案。ユーザー検討中、2026-12-05）。決めたら decision に書く。公開文の検査は必須: leak-audit の `gh` 投稿 hook を `~/.claude-personal/settings.json` の PreToolUse に接続済み（2026-12-06）。
- Task Board のタスクは 2026-12-23 からリポジトリの外（`~/.task-board/tasks/`）にある。`.task-board/` はリポジトリから外した（ユーザー 2026-12-23。2026-12-07 の「追跡したままにする」を置き換える。push 済みの履歴には残る）。ルートの `tasks.json`（未追跡）は `.git/info/exclude` でローカルに無視したまま。

- native wgpu（Q155 / Q157）は別セッションで扱うので、このリポジトリの handoff では追わない（2026-12-04 ユーザー）。

- Q34（2026-11-28 回答: 一旦 ok）: エディターと同じディスプレイでも手動の全画面を許す（戻すのは出力をクリックして Cmd+Shift+F）。decision 0011 #5 に記録。
- 同梱フォント（保留と決定済み。テーマ作成時に選ぶ）。
- フォグ / FXAA の出所は確認済み（2026-11-27）: FXAA は catlikecoding の FXAA チュートリアルに沿った実装（コードは MIT-0、本文は CC BY-NC-SA 4.0）と Simon Rodriguez のブログ記事（ライセンスの記載なし）、NVIDIA の白書が出典。フォグは Kayac のブログ、hiryma/UnitySamples（MIT）、hikita12312 さんのはてなブログ（ユーザーのブログではない、ライセンスの記載なし）が出典。段階4 では、どちらもアルゴリズムから書き直す。
- Naga 改修を上流に送るか。CSS ライブ編集を入れるか。

## 運用メモ

- Electron は Claude Code から起動すると、LSUIElement の複製（`scripts/electron-bg.mjs`）で裏で起動する。前面に出すなら `RENDER_RIFF_BACKGROUND=0`。
- 裏起動（`npm run dev:bg`、e2e など）のウィンドウは画面外に置かれる（T318）。ユーザーに画面を見てもらうときだけ `RENDER_RIFF_BACKGROUND=0 npm run dev` で通常起動する（前面に出るので、頼まれたときだけ）。
- `.harness/state/progress.json` は F2 の X1（完了）のまま更新していない。いまの作業の位置には使わず、この文書と計画を見る。F7 の state は `.harness/state/archive-f7/`、stage4 の state は `archive-stage4/`。
- worktree の中で `git stash` を使わない（stash の一覧は共有。learnings 参照）。
- clone 直後の手順はリポジトリ直下の README.md。
- 並行作業の worktree は `worktree-task` スキル（`scripts/agent/wt-new.sh` / `wt-setup.sh` / `wt-merge.sh`）で作成・取り込み・削除する。アプリを起動して確かめるのは `dev-run` スキル（`scripts/agent/dev-run.sh`）。
- コミットのたびに速い検査が約 1 分かかる（typecheck が最長）。遅すぎるなら checks.sh で fast から外すか相談する（未決）。
- 本体の作業ツリーで、ユーザーが Codex で作業していることがある。見覚えのない変更は退避する前に確認する。

- project.ts の resolveOnce の同期 stat は直さない（2026-12-19 統括の判断）: 起動時に stat 1 回と小さな JSON の読み込みをするだけで、直すと同期の `projectRoot()` の呼び出し元をすべて非同期にする必要がある。起動が遅いと計測で出たときに見直す。
