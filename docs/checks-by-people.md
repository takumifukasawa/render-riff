# 人が確かめること（試用・目視・実機）

1 件 1 節。済んだら消し、指摘は計画か tech-debt に書く。アプリは起動し直してから試す。前面に出すときは `RENDER_RIFF_BACKGROUND=0 npm run dev`。

## 試用

### ブラウザで開く開発版（WEB1 / WEB2、未 push）

`npm run dev:web`。スクリプト、別プロジェクト、書き出し、ドラッグでの取り込み、出力ウィンドウ、キャプチャ。仕組みと違いは [web-dev.md](web-dev.md)。
未確認: iPhone の実機接続と録画、MIDI、音声、パスのコピー、Finder 表示、Open in editor。

### マテリアルの M4（SDF、画像、書き出し。2026-12-26 から、未 push）

Project パネルに png / jpg / webp を落とす → `materials/` の `<名前>.material.json` を選ぶ → Inspector の Textures で画像（色、法線、roughness、metallic、GLSL が宣言したもの）を選ぶ → Hierarchy で mesh か SDF Object を選ぶ → Inspector の Material で選ぶ。繰り返しは UV Scale。
未確認: Finder からの実際のドラッグ。計画: [f4-m4-materials.md](plans/completed/f4-m4-materials.md)。

### マテリアルの M1a〜M3（2026-12-24 から）

プロジェクトの `materials/` に `<名前>.glsl` と `<名前>.material.json` を置く → Hierarchy で mesh を選ぶ → Inspector の Mesh > Material で選ぶ。ファイルの値は Project パネルで `<名前>.material.json` を選ぶと Inspector で編集でき、MIDI パネルの各 Slot からも割り当てられる。未確認の項目は [f4-m3-materials.md](plans/active/f4-m3-materials.md)、[f4-materials.md](plans/active/f4-materials.md)。

### VFX パネル（2026-12-22 から）

Hierarchy > Particles > Inspector の Effect `free-particles` > 鉛筆（Edit effect）で右の列の VFX タブが開く。粒子を出すには View > Stage 3 camera view（Cmd+Shift+C）を開き、VFX パネルのヘッダーの Throttle を上げる（既定 0。Stage 3 パネルの Throttle と同じ param。選択した entity のレーンを動かし、effect ファイルと undo には入らない）。試す操作は [g3-vfx-stack-ui.md](plans/completed/g3-vfx-stack-ui.md) の受け入れ条件。

### `Value`、式、値の表（2026-12-24 から）

VFX パネルの Update の `+` → `Value` に名前を付け、ほかの module の param から `local.<名前>` を式か bind で読む。パネルの下の「Particle values」で数値を見る。後で VX2、VX4、G6 の要否を決める。計画: [vfx-expressions.md](plans/active/vfx-expressions.md)。

### entity ごとの VFX（2026-12-23 から）

Hierarchy で Particles を複製 → Inspector の Transform で離す → Particles の `out slow` の色を変える → Throttle を上げる → View > Stage 3 camera view。複製しても `spawn seed` は変わらない（ユーザーの決定）。
MIDI: MIDI パネル → 空いている Slot の「unbound」→ 複製した entity の Throttle を選ぶ → つまみを動かす。実機の MIDI では未確認。
負荷（1M 粒子 + 3 レーン、1080p）は約 104 fps（FU3 の前は約 75 fps）。2 つ置いたときは未計測。計画: [vfx-entity-instances.md](plans/completed/vfx-entity-instances.md)、[vfx-instances-followup.md](plans/completed/vfx-instances-followup.md)。

### 自作のポストパス（G5、2026-12-24 から）

プロジェクトの `post/` に `<名前>.post.json` と `<名前>.glsl` を置く。後で P5、P6、P8b、値のパネルの要否を決める。計画: [post-passes.md](plans/active/post-passes.md)。

### Timeline の slice C（2026-12-20 から）

clip の貼り付け（コピー元の track に貼る）、key のコピー / 貼り付け / Duplicate、独自 easing の編集、clip のループと速度。f1-demo は Project パネルのダブルクリックかパレットの Open Scene で開く。計画: [f2-timeline.md](plans/active/f2-timeline.md)。

### F1 のデモ（2026-12-20 から）

`sketches/scenes/f1-demo.scene.json`。手順は `sketches/scripts/f1-demo/README.md`。数字キーで MIDI Cube、J K L ; でカメラと Sparks。Modules は `project.json` の `settings.modules` で無効にして確かめる。確かめてほしい決定: keyboard device は packaged でも使える（既定 off）、keymap は localStorage。後で slice D（spawn）を決める。

## 目視

- macOS のウィンドウのボタンが 32 px のヘッダーの中央に見えるか。
- シーンファイルを外で変えたときの帯（Reload / Keep mine）と、保存していないシェーダーがあるときの終了の確認の見え方。
- 18 px の部品の見た目と操作（desktop）。ui-lab の Guidelines ページの下の方と 240 px の列（`npm run dev -w @render-riff/ui-lab` → `http://localhost:5180/?page=guidelines`）。後回しの部品は [dg6-vernia-kit.md](plans/completed/dg6-vernia-kit.md) の進捗の末尾。
- LiMixer とのルック比較（T408）。
- プロジェクターでの配置。
- Windows のメニューバー。

## 実機

- **F5 の遅延（F5-0、F5-9b）**: 目標は撮影中 p50 35 / p95 60 ms、止めている間 p95 25 ms。iPhone を USB で接続 → 出力ウィンドウ（Stage 3）を開く → `render-riff/remote` を有効（`modules.set` か project.json の `settings.modules`）→ 左のドックの Remote タブ → iPhone でリモートを開き、撮影中と停止中に 1 分ずつ操作。画面の Latency は直前 1 回だけなので、p50 / p95 は統括が `remote.get` の `latencyMs` を 100 ms ごとに集めて出す。結果は [f5-iphone-control.md](plans/active/f5-iphone-control.md) の進捗に書く。
- **本番の機材で `IDLE_FRONT=1` の idle spike**（tech-debt RF01 "CS06"）。
