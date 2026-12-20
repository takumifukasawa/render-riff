# エディタ UI のデザイン検討（draft, 2026-12-15）

## 目的

ユーザーが F2 の試用（2026-12-14、2026-12-15）で挙げた見た目と操作の指摘を、トークンと CSS の場所まで突き合わせる。そのうえで参考ツール（Unreal Engine、After Effects、Cinema 4D、Blender、Tweeq / Koma）と比べ、方向の案 A / B / C を作業量と F2 との衝突で比べる。決めるのはユーザーで、この文書は判断材料を置く。コードは変えていない。

- 対象: editor ウィンドウの operator UI（kit `renderer/src/kit/`、トークン `renderer/src/styles/vj-tokens.css`、各パネル）。コードの overlay（audience layer、`--vj-font-size` など）は対象外。
- 以下のパスは `apps/desktop/src/renderer/src/` からの相対。`apps/` / `docs/` で始まるものはリポジトリ直下から。
- 実アプリのスクリーンショットは撮っていない（Electron を起動しない作業のため）。数値は CSS とトークンと design reference の基準画像（`apps/desktop/e2e/design-ref.spec.ts-snapshots/`、1x、macOS）から読んだ。案を決めた後の目視には、実アプリで 1440x900 の Production 配置を撮ることが要る。

## 1. いまの状態

### 1-1. 文字

| 用途 | 値 | 場所 |
|---|---|---|
| UI の書体 | Inter（同梱）→ Noto Sans JP（同梱）→ OS の日本語書体 | `--vj-font-ui`、`styles/fonts.css`（決定 0017 UI05） |
| kit 部品の本文 | 12 px（`--vj-text-size` = `--vj-type-size-sm`） | `kit/kit.css` の `.rr-btn` / `.rr-text` / `.rr-select` / `.rr-field` / `.rr-tab` / `.rr-section-head` ほか 23 箇所 |
| 型の段階 | xs 11 / sm 12 / md 14 / lg 16 px。11 px 未満は使わない | `--vj-type-size-*` |
| パネルの根 | Inspector・Hierarchy は Tailwind `text-xs`（12 px）。Command palette は `text-sm`（14 px） | `inspector/Inspector.tsx:345`、`hierarchy/HierarchyPanel.tsx:343`、`palette/CommandPalette.tsx:201,283` |
| dock のタブ | 12 px、高さ 26 px | `shell/dock.css` の `--dv-tabs-and-actions-container-*`、`--vj-size-tab` |
| 根の既定 | `html` / `.rr-dock` に font-size が無いので、根で指定しないパネルは 16 px を継ぐ | `index.css`、`shell/dock.css` |
| 見出しの太さ | Section 見出し 600 | `.rr-section-head` |
| 行送り | 部品は 1.2（`--vj-type-leading-tight`） | `.rr-btn` ほか |

### 1-2. 高さと余白

| 用途 | 値 | 場所 |
|---|---|---|
| 部品の高さ（Production） | 28 px（`--vj-control-h` = `--vj-size-control-md`） | `vj-tokens.css`。決定 0013 と `apps/desktop/e2e/inspector.spec.ts:241` が Inspector の部品 28 px 以上を検査 |
| 部品の高さ（Show） | 32 px（`--vj-size-control-lg`） | 決定 0013 V01、e2e 8 本が 32 px 以上を検査 |
| 小さい部品 | 24 px（`--vj-size-control-sm`、`data-density="compact"`） | Production の画面では使われていない |
| Inspector の 1 行 | 行 28 px + 行間 4 px = 32 px ごと | `.rr-field`（`min-height: var(--vj-control-h)`）、`.rr-section-body`（`gap: var(--vj-space-1)`、`padding: var(--vj-space-2)`） |
| Inspector のラベル列 | `minmax(6.5rem, 38%)`（幅 384 px のパネルで 146 px） | `--vj-size-field-label` |
| Section 見出し | 28 px、背景 `--vj-panel-header` | `.rr-section-head` |
| Timeline の行 / ルーラー | 24 px / 28 px、トラック一覧の幅 14rem（224 px） | `--vj-size-timeline-row` / `-ruler` / `-list` |
| メニュー項目 | 28 px（`--vj-control-h`）、最小幅 11rem、上下の余白 4 px | `.rr-menu-item`、`.rr-menu` |
| 余白の段階 | 2 / 4 / 8 / 12 / 16 / 24 px | `--vj-space-0`〜`-5` |
| アイコン | 12 / 14 / 16 px。アイコンのライブラリは使わず、手描きの SVG が 6 ファイル（`hierarchy/actor-icons.tsx`、`project/asset-types.tsx`、`kit/KeyMarker.tsx`、`timeline/TimelineNav.tsx`、`chrome/TitleBar.tsx`、`kit/Gallery.tsx`）。ボタンの多くは文字（Dope / Curves / − / + / Fit、Add Component ▾、On、Remove） | `--vj-size-icon-*` |
| 角丸 | 部品 4 px、popup 6 px | `--vj-radius-*` |

1 画面に並ぶ数: design reference の Details（384x512 px）では Mesh を選んだとき 8 行と見出し 3 つが入る（`screen-details-mesh`）。行の間隔が 32 px なので、見出しを除くと高さ 600 px の Inspector に 18 行が入る。

### 1-3. 色の役割とコントラスト比

式（WCAG 2.x）: sRGB の各成分 c（0〜1）を `c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055)^2.4` で線形にし、相対輝度 `L = 0.2126 R + 0.7152 G + 0.0722 B`。比は `(L1 + 0.05) / (L2 + 0.05)`（L1 が明るい方）。計算は node で行った（入力はトークンの値、2026-12-15 の `vj-tokens.css`）。文字は 4.5:1、文字以外の部品の境界は 3:1 が WCAG の基準。

| 役割 | トークン | 値 | L |
|---|---|---|---|
| パネルの背景 | `--vj-panel` | #111318 | 0.0065 |
| 見出し・タブ帯・hover 行 | `--vj-panel-header` | #181b21 | 0.0109 |
| ボタン・Select の塗り | `--vj-control-bg` | #1c1f26 | 0.0137 |
| 部品の hover | `--vj-control-hover` | #232831 | 0.0210 |
| 文字（強） | `--vj-fg` | #f2f2f2 | 0.8879 |
| 文字（本文） | `--vj-panel-fg` | #d4d4d8 | 0.6604 |
| 文字（部品） | `--vj-control-fg` | #e4e4e7 | 0.7775 |
| 文字（弱） | `--vj-panel-fg-muted` | #a1a1aa | 0.3597 |
| 文字（操作できない） | `--vj-panel-fg-inert` | #92929b | 0.2904 |
| 区切り線 | `--vj-panel-border` | #2a2d34 | 0.0262 |
| 部品の枠 | `--vj-control-border` | #6b7280 | 0.1672 |
| アクセント（On・選択の塗り） | `--vj-control-on` | #047857 | 0.1415 |
| フォーカスの輪・選択中のタブの下線 | `--vj-focus-ring` | #93c5fd | 0.5323 |
| 選択（一覧がフォーカスなし） | `--vj-state-selected-idle-bg` | #334155 | 0.0514 |
| 文字の選択範囲 | `--vj-control-selection` | #2b4d80 | 0.0738 |
| Timeline の playhead / key | `--vj-timeline-playhead` / `-key` | #ef4444 / #fbbf24 | 0.2290 / 0.5790 |

| 前景 | 背景 | 比 |
|---|---|---|
| `--vj-fg` | `--vj-panel` | 16.60 |
| `--vj-panel-fg` | `--vj-panel` | 12.57 |
| `--vj-panel-fg` | `--vj-panel-header` | 11.67 |
| `--vj-control-fg` | `--vj-control-bg` | 13.00 |
| `--vj-control-fg` | `--vj-control-hover` | 11.66 |
| `--vj-panel-fg-muted` | `--vj-panel` | 7.25 |
| `--vj-panel-fg-muted` | `--vj-control-bg` | 6.43 |
| `--vj-panel-fg-inert` | `--vj-panel` | 6.02 |
| `--vj-control-on-fg`（#fff） | `--vj-control-on` | 5.48 |
| `--vj-control-on-fg`（#fff） | `--vj-control-danger`（#b91c1c） | 6.47 |
| `--vj-control-fg` | `--vj-state-selected-idle-bg` | 8.16 |
| `--vj-control-fg` | `--vj-control-selection` | 6.68 |
| 部品の枠 `--vj-control-border` | `--vj-panel` | 3.84 |
| 部品の枠 `--vj-control-border` | `--vj-control-bg` | 3.41 |
| フォーカスの輪 | `--vj-panel` | 10.30 |
| アクセント `--vj-control-on` | `--vj-panel` | 3.39 |
| playhead | `--vj-panel` | 4.94 |
| key | `--vj-panel` | 11.13 |
| 区切り線 `--vj-panel-border` | `--vj-panel` | 1.35 |
| 面どうし: `--vj-panel-header` / `--vj-control-bg` / `--vj-control-hover` | `--vj-panel` | 1.08 / 1.13 / 1.26 |

読み取れること:

- 文字はどの組でも 4.5:1 を超える。本文 12.57:1、弱い文字 7.25:1 で、弱い文字と本文の差は小さくない。
- 面の明るさの差がほとんど無い（見出し帯とパネルが 1.08:1、ボタンとパネルが 1.13:1）。部品の形は枠線（3.84:1）だけで見えている。さらに TextField と NumberField は背景が `--vj-panel` そのもの（`.rr-text { background: var(--vj-panel) }`）なので、値の欄は「枠だけの箱」になる。Inspector の基準画像（`screen-details-mesh`、`screen-details-keys`）で値の欄が太く見えるのはこのため。
- 枠を消して塗りで部品を見せる場合、塗りとパネルの比は次のとおり（候補の値を計算）: #30343d 1.49:1、#3a3f4a 1.76:1、#4b5160 2.34:1、#5c6270 3.04:1。3:1 を満たす塗りは #5c6270 前後の明るい灰色になり、その上の文字（#e4e4e7）は 4.82:1 まで下がる。`styles/contrast.test.ts` は「部品の枠 >= 3:1」を検査しているので、塗りだけにする案はこの検査の扱いを決める必要がある（決める点 4）。

### 1-4. 基準画像（73 枚）の分類

| 種類 | 枚数 | 中身 |
|---|---|---|
| `part-card-*` | 19 | kit 部品 1 つずつのカード（Button、NumberField、Section + FieldRow、Tabs、Menu、Timeline parts ほか） |
| `states-*` | 17 | 部品ごとの hover / focus / pressed / disabled / error などの並び |
| `variants-*` | 6 | Button の tone x size x state、Chip、Density、KeyMarker、Notice、Select / TextField |
| `popup-*` | 4 | Dialog、Menu、Select の一覧、Tooltip |
| `screen-*` | 27 | Details 8 枚（camera、empty、keys、light、mesh、particles、post、sdf）、Header 6 枚、Timeline 2 枚、Hierarchy、Project、Console、Frame Debugger、Show deck、Scene toolbar / record、Title bar、Notice 2 枚、Folder picker |

見た画像: `screen-details-mesh`（Inspector）、`screen-details-keys`（キーマーカー）、`screen-timeline`、`popup-menu`。どれも 1x の書き出しで、`maxDiffPixelRatio` 0.002 で比べる（決定 0017 UI07）。トークンの高さか色を 1 つ変えると、その部品を含む画像はほぼすべて作り直しになる。

### 1-5. 試用での指摘と、その原因の場所

| 指摘（日付、出典） | 画面 | 原因の値・場所 | いまの状態 |
|---|---|---|---|
| Timeline の文字が他より大きい（2026-12-14、`f2-timeline.md` "Polish after the first hands-on"） | Timeline | パネルの根に font-size が無く、`html` の 16 px を継いでいた。kit 部品は 12 px | TP1 で `timeline-panel` の根を `--vj-text-size`（12 px）にした。e2e `timeline-panel.spec.ts:162-173` が 12 px を超える文字が無いことを検査。**再発の余地**: `.rr-dock` にも `html` にも font-size が無いので、根で指定し忘れた新しいパネルは 16 px になる |
| playhead（赤 2 px）が見つけにくく、終わりの線（灰）と紛れる（2026-12-14、同） | Timeline | `--vj-size-timeline-playhead` 2 px、`--vj-timeline-end` | TP1 でルーラーに頭を付け、終わりの線を破線とラベル "end" にした |
| `+ Track` のメニューが長い・読みにくい（2026-12-14 / 15、同、決定 0036） | Timeline の `+ Track` | kit `Menu` が平らな一覧（`kit/Menu.tsx`、`.rr-menu`）。output の param が数百個ある。項目 28 px | TP2 で絞り、UX2 でスクロールを付けた。0036 で 2 段の TreePicker（AT3）を作る途中 |
| メニューがスクロールできない（2026-12-15、H2） | `+ Track` | `.rr-menu` に `max-height` が無かった | UX2 で `max-height: calc(100vh - 16px)` + `overflow-y: auto` |
| Ease を選ぶと詳細の行の入力欄が動く（2026-12-15、H1） | Timeline の詳細の行 | Ease のときだけ easing の Select が出ていた（決定 0017 のレイアウトを動かさない規則に反する） | UX1 で全欄を固定の枠にした（`--vj-size-slot-label`） |
| 何か選ぶと Inspector の下半分（Post Process 以下）が邪魔（2026-12-15、決定 0034） | Inspector | `globalSections()`（`inspector/inspector-model.ts`） | 0034 で、選択があるときは選択の Section だけにした |
| Position が x / y / z で同じクリップの帯を 3 本出す（2026-12-14、決定 0033） | Timeline | `view-model-rows.ts` が channel 行にもクリップを積む | CE2 で 1 本にした |
| operator panel が 1 行で画面からはみ出した（2026-11-28、`stage4-render-pipeline.md`） | 旧 operator panel | `layout/OperatorPanel.tsx` | 決定 0013 の dock の UI に置き換え済み |
| エラーの帯が出るたびにレイアウトがずれる（2026-11-28、決定 0013） | エラーの行 | 出たときだけ現れる帯 | 1 行の固定の枠にした。この指摘から決定 0017 の「レイアウトを動かさない規則」ができた |

まとめると、ユーザーの指摘は個々の場所で直っている。残っている形の問題は次の 3 つで、どれも個別の修正では直らない:

1. **密度**: 部品 28 px と行間 4 px で Inspector の 1 行が 32 px になる。28 px は決定 0013 と `inspector.spec.ts:241` が下限として決めている。
2. **値の欄の見え方**: 面の明るさの差が 1.08〜1.26:1 しかなく、部品は 3.84:1 の枠線で見せている。値の欄は背景がパネルと同じ。
3. **文字の大きさの決め方**: パネルごとに根で 12 px を指定する形で、指定し忘れると 16 px になる（Timeline で 1 回起きた）。

## 2. 参考ツールとの比較

2026-12-15 に公式の資料で確かめた。出典で値を見つけられなかったものは「未確認」と書き、推測では埋めていない。After Effects の helpx.adobe.com は自動取得を拒否した（403）ため、AE の行は helpx のドメインに絞った検索結果の要約から取っており、ページ本文は読めていない（[要約] と書く）。Tweeq はサイトが SPA で本文を取得できなかったため、GitHub の `baku89/tweeq` の `docs/*.md` と `src/stores/theme.ts` を読んだ。

### 2-1. 密度と文字

| | 1 行 / 部品の高さ | UI の文字 | 拡大縮小の設定 |
|---|---|---|---|
| render-riff | 28 px（Show 32 px）、Inspector の 1 行は 32 px ごと | 12 px（Inter） | 無し |
| Unreal Engine | 未確認 | 未確認 | `ApplicationScale` "Scales the entire editor interface up or down."、0.5〜3.0（既定値は未確認）。ツールバーの小さいアイコン（ラベル無し）を選べる |
| After Effects | 未確認 | 未確認 | Appearance の Brightness と Color Theme（Darkest / Dark / Light）[要約]。拡大縮小の設定は未確認 |
| Cinema 4D | 未確認 | GUI Font を選べる（変更は再起動後）。大きさは未確認 | 未確認 |
| Blender | 未確認 | Interface Font / Mono-space Font を差し替えられる。大きさは未確認 | Resolution Scale "Adjusts the size of fonts and buttons relative to the automatically detected DPI."（既定値・範囲は未確認）、Line Width（Thin / Default / Thick） |
| Tweeq | `inputHeight` 24 px | `rem` 12 px。UI は system-ui、数字は Geist（`tabular-nums`） | 無し（トークンで持つ） |

出典: UE https://dev.epicgames.com/documentation/unreal-engine/API/Editor/UnrealEd/UEditorStyleSettings?lang=en-US 、https://dev.epicgames.com/documentation/en-us/unreal-engine/unreal-editor-preferences 。AE https://helpx.adobe.com/after-effects/using/preferences.html 。C4D https://help.maxon.net/c4d/r21/us/html/PREFSINTERFACE-PREF_INTERFACE_MAIN_GROUP.html 。Blender https://docs.blender.org/manual/en/latest/editors/preferences/interface.html 。Tweeq https://github.com/baku89/tweeq （`src/stores/theme.ts`）。

1 画面に並ぶプロパティの数は、どのツールも公式の資料に値が無く未確認。比べられる値は Tweeq の入力欄 24 px だけで、render-riff の 28 px（行の間隔 32 px）より 4 px 低い。Tweeq は間隔も段で持つ（group 2 / related 6 / control 9 / section 18 px）。

### 2-2. パネルの見出しとタブ、プロパティの行

| | 見出し・タブ | ラベルと値 | キーフレームの印 |
|---|---|---|---|
| render-riff | dock のタブ 26 px / 12 px。Section 見出し 28 px、太さ 600、折りたたみ | ラベル列 `minmax(6.5rem, 38%)`、値の欄は枠線の箱 | 行の右の固定の枠（24 px）に菱形。未トラック / アニメあり / 一部 / キー / 後の director / clock 動作中の 6 状態（`screen-details-keys`、決定 0032 D12） |
| Unreal Engine | 未確認 | Details はカテゴリ別、Search Details で絞り込む。既定値と違う値に印が出て、そこから既定値に戻せる。名前列 / 値列の境目（splitter）の有無は未確認 | Details のプロパティの横の Add Key ボタン（形と状態は未確認）。Sequencer のキーは補間しないものが白い菱形、補間するものが赤い丸 |
| After Effects | ドラッグ中に drop zone が出る。タブのグリッパーで移動、Ctrl/Cmd ドラッグで浮かせる、` かタブのダブルクリックで最大化 [要約] | 未確認 | ストップウォッチ: クリックでキーを作り、有効な間は値の変更がキーになる。もう一度クリックで全キー削除。keyframe navigator の菱形は塗りなら現在時刻にキー、中抜きならキーの間 [要約] |
| Cinema 4D | パラメータのグループごとのタブ。右クリック（Win）/ Shift クリック（mac）で複数を同時に表示。選択中のタブは明るい色 | 未確認 | パラメータの横の丸: 塗りの赤は現在のフレームにキー。Ctrl クリックで追加、Shift クリックで削除。中抜きの赤（トラックはあるがキーが無い）と黄（値がキーと違う）は検索の要約だけで確認 |
| Blender | 横と縦のタブ。縦タブは Ctrl-Wheel で切り替え、Ctrl-Tab で巡回。"The panel header shows the title of the panel. It is always visible." Sidebar のパネルは pin できる | HIG に "Property Split" の節はあるが本文が未記入で、寸法は未確認 | 欄の色: 灰 = アニメ無し、黄 = 現在のフレームにキー、緑 = 別のフレームにキー、橙 = キーの値から変更、紫 = driver |
| Tweeq | PaneSplit / PaneTabs / PaneExpandable / PaneFloating / PaneModal | "A parameter is one row: `Parameter` inside `ParameterGrid`. The grid aligns the labels and inputs of all its rows"。単位は値の後ろ（suffix）に付け、ラベルに書かない | 該当なし（タイムラインの部品ではない） |

出典: UE https://dev.epicgames.com/documentation/en-us/unreal-engine/level-editor-details-panel-in-unreal-engine 、https://dev.epicgames.com/documentation/en-us/unreal-engine/creating-animation-keyframes-in-unreal-engine 。AE https://helpx.adobe.com/after-effects/desktop/get-started/get-familiar-with-the-interface/workspaces-panels-viewers.html 、https://helpx.adobe.com/ca/after-effects/using/setting-selecting-deleting-keyframes.html 。C4D https://help.maxon.net/c4d/en-us/Content/html/5822.html 、https://help.maxon.net/c4d/r25/en-us/Content/html/10592.html 。Blender https://docs.blender.org/manual/en/latest/interface/window_system/tabs_panels.html 、https://developer.blender.org/docs/features/interface/human_interface_guidelines/layouts/ 、https://docs.blender.org/manual/en/latest/animation/introduction.html 。Tweeq `docs/guide.md`。

render-riff と比べて違う点: render-riff のキーの印は UE / C4D と同じく「行の横のボタン」の形で、Blender のように欄そのものの色は変えない。Blender の「キーの値から変更」（橙）と C4D の黄にあたる状態は render-riff の 6 状態に無い。

### 2-3. アイコン、選択とフォーカス

| | アイコン | 選択・アクティブ |
|---|---|---|
| render-riff | 手描きの SVG が 6 ファイル、12 / 14 / 16 px。ボタンの多くは文字 | 一覧の選択はアクセントの塗り（#047857）、フォーカスが無いときは #334155。フォーカスの輪は #93c5fd（決定 0017 Q136） |
| Unreal Engine | ツールバーの小さいアイコン（ラベル無し）を選べる | `SelectionColor` "The color used to represent selection"（既定値は未確認） |
| After Effects | 未確認 | 未確認 |
| Cinema 4D | 未確認 | 未確認 |
| Blender | SVG を 1600x1600 の文書・100 単位のグリッドで描き、実行時に要る大きさで描く（px の値は未確認）。HIG: "The default choice is a label."、ラベルの無いアイコンには tooltip | "Active object in yellow, selected object in orange, and unselected object in black." |
| Tweeq | Iconify の名前で指定、Tweeq 自身は MDI。"Stay within one icon set per app"。`iconSize` 18 px | "The accent is rare. It marks the current value, the selection, the pressed state, the main action."。アクセントの既定は #0000ff |

出典: Blender https://developer.blender.org/docs/features/interface/icons/ 、https://docs.blender.org/manual/en/latest/scene_layout/object/selecting.html 。UE は 2-1 と同じ。Tweeq `docs/guide.md`、`src/stores/theme.ts`。

### 2-4. 数値入力の操作

| | ドラッグ | 修飾キー | 式 | 複数の欄を同時に |
|---|---|---|---|---|
| render-riff | 3 px 動くとドラッグ、1 px あたり `step`。クリックで文字入力 | Shift 10 倍、Alt 0.1 倍 | 無し（数字だけ、`parseNumberText`） | 無し |
| Unreal Engine | 未確認 | 未確認 | 未確認 | 未確認 |
| After Effects | scrubby: ドラッグで既定の刻み [要約] | Shift 10 倍、Ctrl/Cmd 1/10 [要約] | 欄の式は未確認（expression はストップウォッチの Alt クリックで付ける別の仕組み） | 未確認 |
| Cinema 4D | 矢印を左右にドラッグ、ホイール、↑↓ でカーソル位置の桁を増減。矢印の右クリックで既定値に戻す | Shift で 10 刻み。Alt は未確認 | "Formulas can be entered into the numeric fields." | 同じ型のパラメータを同じ値に: Ctrl ドラッグか Ctrl+Return、Shift+Ctrl で相対 |
| Blender | 左右のドラッグ、Ctrl-Wheel | Ctrl で刻みにスナップ、Shift で精密。Minus で符号反転 | 欄に Python の式を入力できる。`#` で始めると driver（`#frame`）。単位も入力できる（`1m`、`2ft`） | 最初の欄で押して、縦に他の欄へドラッグ。「Alt で選択中の全オブジェクト」は出典で未確認 |
| Tweeq | 右・上へのドラッグで増える。向きのある値は画面の向き。ドラッグ中の縦移動で倍率が変わる。min / max があるとバーが出て押した位置で値を決める | Shift で倍率を上げる、Alt で下げる、Q でスナップ（既定 10）、A / R で絶対 / 相対。フォーカス中は ↑↓ ±1、Shift+↑↓ ±snap、Option+↑↓ ±0.1。右クリックで "Reset to Default" | `Cmd+=` で JavaScript の式。変数 `x`（現在値）と `i`（0 始まりの番号） | Shift / Cmd で欄を選び、表計算のセルのように同時に動かす |

出典: AE https://helpx.adobe.com/after-effects/using/keyboard-shortcuts-reference.html 。C4D https://help.maxon.net/c4d/en-us/Content/html/5822.html 。Blender https://docs.blender.org/manual/en/latest/interface/controls/buttons/fields.html 。Tweeq `docs/features.md`、`docs/components.md`。

Tweeq のほかの部品: InputTime（クリックで timecode を編集、右クリックで SMPTE / フレーム表示の切り替え、ドラッグ中 H / M / S / F で単位を選び Q でその単位だけ変える）、InputDrum（横向きのスロットマシン型の選択、ドラッグで隣へ回る）、InputAngle（A / R、Shift か Q でスナップ）、InputColor（Shift / H で色相、Alt / A でアルファ）、InputPosition（X / Y で軸を固定）、InputCurve、InputCubicBezier、InputCode、Parameter / ParameterGrid、command palette。

Koma（https://github.com/baku89/koma ）はブラウザで動くストップモーションのツールで、WebUSB と PTP でカメラをつないで撮る。Tweeq を `dev_modules/tweeq` として使い、Tweeq の README には Koma と並行して作っていると書かれている。README にはスクリーンショットがあるが、Koma の中で Tweeq の部品をどう使っているかの説明は無い。画面の比較は未確認として残す（スクリーンショットを見て比べるなら別途行う）。

### 2-5. 比較から言えること

- 数値入力の修飾キーは、render-riff（Shift 10 倍、Alt 0.1 倍）が AE（Shift 10 倍）、C4D（Shift 10 刻み）、Tweeq（Shift 上げ、Alt 下げ）と同じ向き。Blender だけ Shift が精密で逆になる。いまの割り当てを変える理由は無い。
- 欄に式を入れられるのは Blender、C4D、Tweeq の 3 つで、render-riff には無い。複数の欄の同時編集も Blender、C4D、Tweeq にあり、やり方は 3 つで違う（縦ドラッグ / Ctrl ドラッグ / Shift・Cmd で選ぶ）。
- 既定値に戻す操作は UE（印から）、C4D（矢印の右クリック）、Tweeq（右クリック）にあり、render-riff には無い。
- 部品の高さは公式の値で比べられたのが Tweeq（24 px）だけで、UE / AE / C4D / Blender は未確認。案 A の 22 px が「UE / Blender と同程度」かは確かめていない。決める前に、各ツールの実画面を同じ倍率で撮って測ることが要る（4 章の決める点 2 の前提）。

## 3. 方向の案

3 案とも、次の既存の規則は守る前提で書く: 決定 0017 の「レイアウトを動かさない規則」（状態や文字数で箱の大きさを変えない、数字は `tabular-nums` の固定枠）、「OS の部品を使わない」、トークンだけで値を持つ（`scripts/check-raw-values.mjs`）、11 px 未満の文字を使わない（決定 0013、`header.spec.ts:283`、`narrow.spec.ts:265`）、Show 配置の 32 px 以上（決定 0013 V01、e2e 8 本）。変える必要がある規則は、案ごとに「起こりうる問題」に書いた。

### 案 A: 密度と文字だけ詰める（トークンの値と根の font-size）

変える値の例（Production だけ。Show は 32 px のまま）:

| トークン / 場所 | いま | 案 A |
|---|---|---|
| `--vj-size-control-md`（Production の部品の高さ） | 28 px | 22 px |
| `.rr-section-body` の行間 `gap` / 上下の余白 | 4 px / 8 px | 2 px / 4 px |
| Inspector の 1 行の間隔 | 32 px | 24 px（高さ 600 px に 18 行 → 25 行） |
| `.rr-section-head` | 28 px | 22 px |
| `--vj-size-timeline-row` | 24 px | 20 px |
| `.rr-menu-item`（`--vj-control-h` を読む） | 28 px | 22 px |
| `--vj-text-size` | 12 px | 12 px のまま（11 px にするかは決める点 2） |
| `.rr-dock` の font-size | 無し（16 px を継ぐ） | `var(--vj-text-size)` を足す。パネルごとの `text-xs` は残してよい |

- 変わる範囲: `styles/vj-tokens.css`、`kit/kit.css` の数行、`shell/dock.css` 1 行。パネルのコードは原則変えない。Tailwind の固定の高さを使っている所（`hierarchy/HierarchyPanel.tsx:528` の `h-7`、`palette/CommandPalette.tsx` の `min-h-8`）は個別に見る。
- 起こりうる問題:
  - 決定 0013 の「Production の Inspector の部品は 28 px 以上」を変える必要がある。`apps/desktop/e2e/inspector.spec.ts:241` が落ちる。0013 に追記して下限を 22 px にし、spec の数値を合わせる（検査を弱めるのではなく、決定を変えて検査を合わせる。`docs/decisions/` に残す）。
  - クリックできる大きさが 28 → 22 px になる。公式の値で比べられたのは Tweeq の 24 px だけで、UE / Blender の高さは未確認（2-5）。タッチで使う Show 配置は 32 px のまま。
  - 基準画像: 部品の高さが変わるので 73 枚のうち `screen-*` 27 枚、`part-card-*` 19 枚、`states-*` 17 枚、`variants-*` 6 枚、`popup-*` 4 枚がほぼすべて作り直しになる（`design-ref.spec.ts --update-snapshots`）。
  - `design-stable.spec.ts`（動かない規則）は値の大きさに依らないので落ちない見込み。`timeline-*.spec.ts` は boundingBox から座標を計算しており行の高さを直書きしていないので、行 20 px でも落ちない見込み（直書きの 24 / 28 は grep で見つからなかった）。
  - `styles/contrast.test.ts` は色を変えないので影響なし。
- 作業量: 3 タスク（A1 トークンと `.rr-dock` の font-size + 0013 の追記 + `inspector.spec.ts`、A2 Tailwind の固定の高さの洗い出しと置き換え、A3 基準画像の作り直しと実アプリでの目視）。
- F2 との並行: できる。衝突するのは `vj-tokens.css`（Timeline のトークンも同じファイル）、`kit/kit.css`、基準画像の PNG。AT3（kit TreePicker、kit と design-ref に足す）と AT5（基準画像）と同時に進めると PNG の merge が衝突するので、A3 は AT5 の後か前にまとめて行う。F2 C（audio / events）は大半が `packages/timeline/` と host 側で、UI は C3 の BPM グリッド（`timeline/lane-draw.ts`、ルーラー）と Show deck の Elapsed だけなので衝突は小さい。

### 案 B: UE / Blender のような値の一覧（A を含む）

A の密度に加えて、Inspector の行と値の欄の形を変える。

- 値の欄を「枠の箱」から「塗りの欄」にする（UE の Details、Blender のプロパティ）。NumberField は欄全体がドラッグで値の変わる面になり、いまの値の割合を欄の塗りで見せる（Blender の slider 型）かは部品ごとに選ぶ。
- ラベル列を Details 全体で 1 本の幅にし、境目をドラッグして変えられるようにする（Tweeq の `ParameterGrid` は全行のラベルと入力を揃える。UE の splitter は出典で未確認）。いまは `minmax(6.5rem, 38%)` で固定。
- vector の x / y / z の文字に軸の色を付ける。いまは灰色の文字（`.rr-vector-name`）。参考ツールの軸の色は出典で確かめていない。
- 行の右端の固定の枠に、キーマーカー（すでにある、決定 0032 D12）と「既定値に戻す」操作を置く（UE は既定値と違う値に印を出してそこから戻す、C4D と Tweeq は右クリック）。
- Section 見出しとツールバーにアイコンを使う（アイコンのセットを 1 つ決める。いまは手描きの SVG が 6 ファイル）。
- 数値入力の操作（Tweeq 風を含めるかは決める点 3）:
  - いま: 3 px 動かすとドラッグになり、1 px あたり `step`、Shift で 10 倍、Alt で 0.1 倍（`kit/number-field-model.ts`）。クリックで文字入力。これは Tweeq の Shift / Alt と同じ向き。
  - 足せるもの: 文字入力で式を受け付ける（`2*pi`、`x+0.5`。Blender と C4D は欄に式、Tweeq は `Cmd+=` で式）、複数の欄を同時に変える（Blender は縦ドラッグ、C4D は Ctrl ドラッグ、Tweeq は Shift / Cmd で欄を選ぶ）、Q でスナップ（Tweeq）、ドラッグ中のポインタを隠して画面端で回り込ませる（pointer lock。参考ツールでの扱いは未確認）。
- 変わる範囲: トークン（A の分 + 値の欄の塗り、軸の色、ラベル列の幅）、kit 部品（`NumberField`、`TextField`、`FieldRow`、`Section`、`KeyMarker` の枠、vector の行、新しく IconSet）、パネル（Inspector の各 `*Rows.tsx`、Timeline の toolbar `TimelineEditBar.tsx` / `TimelineNav.tsx`、Hierarchy の toolbar）。
- 起こりうる問題:
  - A の問題すべて。
  - 塗りの欄にすると `styles/contrast.test.ts` の「部品の枠 >= 3:1」（UI01 ほか）をどう扱うかを決める必要がある（1-3 節: 3:1 を満たす塗りは #5c6270 前後で、文字との比が 4.82:1 に下がる）。
  - NumberField のドラッグの面が欄全体になると、いまの「クリックで文字入力、3 px 動けばドラッグ」の区別は保てるが、複数の欄の同時編集や式を足すと `NumberField.test.tsx`、`kit-gallery.spec.ts`、`inspector.spec.ts` の数値入力の手順、Record（決定 0031: Inspector の値の変更がキーになる）の経路（`edit/field-edit.ts`）を見直すことになる。複数の欄の同時編集は undo 1 回にまとめる必要がある。
  - ラベル列の幅をドラッグで変えると、その幅をどこに保存するか（layout と同じ localStorage か）を決める必要がある。
- 作業量: 8〜11 タスク（A の 3 + 値の欄の部品、ラベル列の splitter、軸の色と reset、アイコンのセットと置き換え 2、数値入力の追加 1〜3（式 / 同時編集 / スナップ）、最終レビュー）。
- F2 との並行: 一部はできる。`kit/NumberField.tsx`、`kit/KeyMarker.tsx`、`inspector/*Rows.tsx` は F2 の Record とキーマーカーの経路（`inspector/key-marker-wiring.tsx`、`edit/field-edit.ts`）と同じ所を触る。Timeline の toolbar のアイコン化は AT4（EditBar の配線、`TrackRow` の枠）とぶつかる。AT4 / AT5 が merge した後に B の Timeline 部分を始め、Inspector 部分は F2 C と並行で進めるのが衝突が少ない。

### 案 C: 全体を作り直す

色の体系（面の明るさの段、アクセントの色）、書体、アイコン、パネルの見出しとタブ、メニュー、Timeline の描画まで、デザインを一から決めて全部のパネルに当てる。

- 変わる範囲: トークン全部、kit 全部（約 30 部品）、全パネル（Inspector、Hierarchy、Project、Console、Timeline、Scene view の toolbar、Header、Show deck、Frame Debugger、Dialog）。
- 起こりうる問題:
  - 基準画像 73 枚すべての作り直しと、決定 0017 の UI05〜UI12 の値の決め直し。`styles/contrast.test.ts` と `timeline-curve-tokens.test.ts` の組の見直し。
  - Show 配置（VJ の本番で使う）の見た目も変わるので、本番の機材での確認（`docs/handoff.md` の「プロジェクターでの配置の確認」）がやり直しになる。
  - e2e は role / test id で部品を探すので（決定 0017 UI03）見た目の変更だけなら多くは落ちないが、部品の構造を変えると `kit-gallery.spec.ts`、`ua-defaults.spec.ts`、`design-stable.spec.ts` とパネルごとの spec の手順が変わる。
- 作業量: 15〜25 タスク。デザインの案（画像か design reference の新しいページ）を先に作ってユーザーが選ぶ段が要る。
- F2 との並行: 難しい。kit と全パネルを触るので、F2 C の UI（C3 の BPM グリッド、Show deck）と AT2〜AT5 のどれとも衝突する。F2 を止めるか、F2 の UI の作業が終わってから始めることになる。

### 3 案の比較

| | A | B | C |
|---|---|---|---|
| 1 行の間隔（Inspector） | 32 → 24 px | 32 → 24 px（同じ） | 決め直し |
| 直る指摘 | 密度、文字の大きさの決め方 | A + 値の欄の見え方、数値入力 | すべて（ただし決め直し） |
| 変える規則 | 0013 の 28 px 下限 | A + 部品の枠 3:1 の検査の扱い | 0017 の値のほぼすべて |
| 基準画像 | ほぼ全部作り直し（1 回） | ほぼ全部（2 回: A の後と B の後。まとめれば 1 回） | 全部 |
| タスク数の目安 | 3 | 8〜11 | 15〜25 |
| F2 との並行 | できる（PNG の作り直しの時期だけ合わせる） | Inspector 部分はできる、Timeline 部分は AT4 / AT5 の後 | 難しい |

推奨: **案 B を、A を先に切り出して 2 段で進める**。A（3 タスク）は F2 と並行ででき、密度と文字の指摘を早く直せる。B の残り（値の欄、ラベル列、数値入力）は A を実アプリで見てから決めても手戻りが少ない。C は今の指摘（個別の場所はすでに直っている）に対して範囲が大きく、F2 を止める理由になるほどの問題は 1 章で見つからなかった。

## 4. ユーザーに決めてもらう点

1. **方向**: (a) A だけ (b) A を先に、B を後で（推奨） (c) C。
   - 推奨 (b): A は 3 タスクで F2 と並行でき、B は A を見てから範囲を絞れる。
2. **Production の部品の高さと文字の大きさ**: (a) 28 px / 12 px のまま (b) 22 px / 12 px（推奨） (c) 20 px / 11 px。
   - 推奨 (b): 1 行の間隔が 32 → 24 px で、高さ 600 px の Inspector に 18 → 25 行入る。文字を 11 px にすると日本語（Noto Sans JP）の画数の多い字が潰れやすく、決定 0013 の下限 11 px ちょうどになり余裕が無い。いずれも決定 0013 の 28 px 下限の変更が要る。
3. **数値入力に足す操作（B を選んだとき）**: (a) 足さない (b) 文字入力の式だけ（推奨） (c) 式 + 複数の欄の同時編集 + Q のスナップ（Tweeq に揃える）。
   - 推奨 (b): 式は `kit/number-field-model.ts` の `parseNumberText` を広げる閉じた変更で、Record や undo の経路を変えない。同時編集は Record（決定 0031）と undo を 1 回にまとめる設計が要るので、要望が出てからにする。Shift / Alt の倍率はいまも Tweeq と同じ向き。
4. **値の欄の見せ方（B を選んだとき）**: (a) いまの枠線の箱 (b) 塗りの欄 + フォーカスと hover のときだけ枠（推奨） (c) 塗りの欄で塗りを 3:1 以上にする。
   - 推奨 (b): UE / Blender と同じ見え方になる。そのかわり `styles/contrast.test.ts` の「部品の枠 >= 3:1」を「塗りと値の文字 >= 4.5:1、フォーカスの輪 >= 3:1」に置き換えることになり、`docs/decisions/` に理由を残す。(c) は塗りが #5c6270 前後の明るい灰色になり、欄が並ぶと画面が明るくなる。
5. **アイコン（B を選んだとき）**: (a) いまの手描きの SVG を増やす (b) OSS のアイコンセットを 1 つ入れる（推奨。候補はライセンスと 12〜16 px での見え方で別途比べる） (c) 文字のボタンのまま。
   - 推奨 (b): ツールバーと Section 見出しに 30 個前後のアイコンが要り、手描きでは線の太さと大きさが揃わない。
6. **進める時期**: (a) F2 C と並行で A を始める（推奨） (b) F2 C の後 (c) AT（2 段の `+ Track`）の後、F2 C の前。
   - 推奨 (a): A の衝突は `vj-tokens.css`、`kit/kit.css` と基準画像だけ。基準画像の作り直し（A3）を AT5 の後に置けば PNG の衝突は避けられる。
