# UI lab: 実際の component で見た目を確かめる場（2026-12-15）

## 目的

`ui-design-research.md` の目標の見た目と入力の方法を、`apps/desktop` の実際の kit component を使って確かめる。アプリのコードには影響させない。Electron は使わず、ブラウザで開く。

## 方針

- 新しい workspace `apps/ui-lab`（Vite + React、private）を作る。ブラウザで開く dev server だけを持つ。
- kit は `apps/desktop/src/renderer/src/kit/` を読み込むだけで、変えない。kit は react 以外に依存しない（2026-12-15 に import を確かめた）。
- 目標の見た目は ui-lab の中の上書きの CSS（`--vj-*` トークンと kit のクラス）で作る。上書きは `.lab-next` の中だけに効かせ、今と目標を同じページで並べられるようにする。
- 新しい部品や入力の方法（バー付きの数値、色のピッカーなど）は ui-lab の中の試作の component として作る。kit の model（`number-field-model.ts` など）は読み込んで使ってよいが変えない。
- 向きは ui-lab → desktop の一方だけ。desktop から ui-lab を import しない。
- テストは見た目の確認だけにする。ページが描画できることを vitest で確かめる程度で、操作のテストは書かない。
- 確かめた見た目は、後で kit へ移す（別の計画）。

## 受け入れ条件

- `npm run dev -w @render-riff/ui-lab` でブラウザ用のページが開く。Electron は起動しない。
- ページに今と目標を並べて出す。対象は kit の Button、TextField、NumberField、Slider、Select、Checkbox / Toggle、ColorField、Chip、Section、Tabs と、Inspector の数行の例。
- 試作の NumberField（バー、◂ ▸、ドラッグ中の目盛りの帯、ƒ の式入力、スナップのボタン）を ui-lab に作る。
- `apps/desktop` の差分が無い。`harness check --since` が通る。

## タスク

| ID | 内容 | 状態 |
|---|---|---|
| UL1 | ui-lab の土台、目標のトークンと kit の上書き、今と目標の比較ページ、試作の NumberField | 済み（実装、レビュー前） |
| UL2a | Inputs lab の場（値の種類ごとに A / B / C の試作を並べ、1 つの値を共有する）と、色の入力 3 通り（A: ポップオーバーのピッカー、B: 欄の中のドラッグ、C: 行の下に開く帯） | 済み（実装、ユーザーの選択待ち） |
| UL2b | Inputs lab: 選択肢（Select、2〜4 択、Chip の追加） | 未着手 |
| UL2c | Inputs lab: ベクトル / 角度 | 未着手 |
| UL2d | Inputs lab: On / Off（A Switch、B Checkbox、C 平たい塗りのボタン、複数行のストローク）と時間（A タイムコード、B フレーム数、C 時計の overlay）。TextField の消す / 間違いの表示は未着手 | 済み（実装、ユーザーの選択待ち） |
| UL3 | デザインガイドライン: 入力だけでなく見出し・文字の階層とレイアウトの規則を決める | 途中 |
| UL3a | ui-lab の「Guidelines」ページ（`#guidelines`）に見出しの階層の案 A / B / C を作り、見比べられるようにする | 済み（実装、ユーザーの選択待ち） |
| UL3b | ユーザーが案を選んだ後、`docs/design/ui-guidelines.md` にガイドラインを書く | 未着手 |

## 決定ログ

- 2026-12-15: ユーザーが「実際の component で、実際のコードに影響しないよう切り出して、モックとして確かめたい。テストは見た目だけでよい」とした。Storybook は入れない方針（handoff の「後で決める」）なので、Vite の小さなページにした。

## 進捗

- 2026-12-15: 計画を書いた。
- 2026-12-15: UL1 を実装した。`apps/ui-lab`（`npm run dev -w @render-riff/ui-lab`、ポート 5180）。kit は `src/kit.ts` から相対パスで読み込む。目標の見た目は `src/next/next.css`（`.lab-next` の中だけ）、試作は `src/next/NumberFieldNext.tsx` と `number-field-next-model.ts`（式は `x` を使う自前の構文解析で読み、`Function` を使わない）。比較ページの hover / focus は kit の `data-force` で固定して見せる（Select、Section、Tabs は渡せないのでポインタで確かめる）。portal で body に出る popup は `.lab-next` の外になるので、Select の一覧は `:has()` で目標の見た目にし、比較用に一覧の静的な写しも置いた。
- 2026-12-15: UL1 で見つけた点: popup のぼかし（3 章の規則 11）は backdrop-filter で、決定 0003（`styles/no-backdrop-filter.test.ts`）がアプリの renderer で禁じている。ui-lab では比べるために使った。kit へ移す前に、ぼかしをやめるか決定 0003 を改めるかを決める。
- 2026-12-15: UL1b（ユーザーが 5180 を見ての手直し）: (1) 目標の列のメニューと開くボタンを作り直した。ボタンは灰の塗り + chevron にし、状態は小さな件数の丸（エラーの赤はその丸だけ）で示す。kit の ChipRow のボタンの文字（「More (3) ▾」）は CSS で変えられないので、kit の寸法合わせ（`fitChips` / `useFit`）を使う `next/ChipRowNext.tsx` を ui-lab に置いた。メニューの項目は先頭に固定幅の列を持ち、状態を色の点で示す。portal で body に出た popup には `.lab-next` のトークンが届かないので、同じトークンを `body:has(...) > .rr-popup` にも置いた。(2) 比較の列を中身の最小幅より狭くしないようにし、1180 px 未満では行の題を 2 つのセルの上に移した（Tabs の「Frame Debugger」が切れていた）。(3) 目標の列の NumberField、Slider、Inspector の数値を `NumberFieldNext` にした。
- 2026-12-15: UL2a を実装した。ページに「Inputs lab」（`#inputs`）を足した。値の種類は `src/inputs/kinds.tsx` のデータで、`defineKind(...)` を 1 つ足すと次の種類（UL2b〜d）の行ができる。各行は A / B / C のカードと、Inspector の行の大きさで 3 つを並べたパネルを持ち、3 つは 1 つの値を共有する。色の値は HSV + アルファで持ち（`next/color-next-model.ts`）、グレーや黒を通っても色相を失わない。B と C のドラッグは NumberFieldNext と同じ速さの規則（`speedExp`）と目盛りの帯を使う（`next/use-scrub.ts`）。手がかりに言葉は使わず、名前は `aria-label` / `title` にだけ置いた。
- 2026-12-16: UL2a5 を実装した。Tweeq の修飾キーを 1 つのキー表（`next/tweak-keys.ts`、単体テストあり）にまとめ、すべての入力が使う。ドラッグ中は Shift = x10、Alt / Option = x0.1、Q = スナップで、ドラッグ中だけ window でキーを読むので途中で押しても効く。数値欄は ↑ ↓ = 1 step、Shift = スナップ幅、Alt = 0.1 step、Cmd+=（macOS 以外は Ctrl+=）= 式の入力。色 B はドラッグ中に Shift / H・S・V・Alt / A・R・G・B で channel を選び（RGB を色のモデルに足した）、表示の帯もキーに従う。帯・面・輪・円盤も Shift / Alt / Q に従う。キーの効きは速さのゲージの端の印・目盛り・磁石の小さな印で見える。Position / Angle / Time / Checkbox のキーもデータだけ先に置いた。あわせて全 next 入力に `disabled` / `invalid` を共通の helper と CSS（`next/field-state.tsx`, `field-state.css`）で入れ、Inputs lab に状態の切り替えと 3 状態を並べたパネルを足した。
- 2026-12-16: UL2d を実装した。Inputs lab に「On / Off」と「Time」の行を足した。On / Off（`next/ToggleNext.tsx`、`toggle-next-model.ts`）は Tweeq の InputSwitch / InputCheckbox に揃え、押して離すと切り替わり、横のドラッグで右 = On、左 = Off になる（離すまで行き来でき、Switch のつまみはポインタに付いて動き、離すと端に戻る）。C は Ableton 風の四角いボタンで、On はアクセントの塗りになる。フォーカス中は T Y 1 P = On、F N 0 M = Off。5 行の列を縦にドラッグすると、最初の 1 つが取った状態を通った行すべてに入れ、通った行は短く光る（戻ると元に戻る）。時間（`next/TimeNext.tsx`、`time-next-model.ts`）は値をフレーム数と 24 / 30 / 60 fps で持つ。A は HH:MM:SS:FF の区切りごとに横ドラッグでその単位を変え（数値欄と同じ縦の速さと Shift / Alt）、ドラッグ中に H M S F で単位を選び、Q で繰り上がり無しにする。クリックで文字入力、右クリックでタイムコードとフレーム数を切り替える。B は NumberFieldNext のフレーム数（Q と Shift+↑ は 1 秒刻み）で、hover / focus 中に欄の中へタイムコードを小さく出す。C は A に、ドラッグ中だけ時計の overlay（選んだ単位の針がアクセント）を足した。カードに固定の値を持たない部品のために `InputKind.extras` を足した。TextField の消す / 間違いの表示はまだ扱っていない。
- 2026-12-16: UL3a を実装した。ui-lab に「Guidelines」ページ（`#guidelines&opt=a|b|c`、ページと案はハッシュで look の前に置く）を足した。Inspector に似たパネル（パネルの見出しとタブ、5 つの Section のうち 1 つは閉じた状態、Section の有効の切り替え・件数・reset・⋯、Section の中の group、next の入力）を 320 px と 240 px で並べ、下に 6 段（パネルの見出し、Section の見出し、group の見出し、行のラベル、値、単位や件数）の値の表を出す。案は A（全段 11 px、太さと明るさと帯で分ける、Blender 風）、B（Section を 1 px 小さい大文字 + 字間で暗い灰、帯なし、上に余白、UE / Ableton 風）、C（Section を 1 px 大きく、中身を字下げして Section の色の細い線、group は字下げ + 題の後の線、C4D / AE 風）。値は `src/guidelines/headings.css` の `--gl-<段>-<項目>` だけに書き、表は実行時に同じ変数を読む。
- 2026-12-20: 終了。入力部品・Inputs lab・Guidelines は vernia-ui のリポジトリ（ライブラリと playground）へ移り（決定 0038 §5）、未着手の UL2b / UL2c などはそちらで続ける。ui-lab は今の kit と目標の比較ページだけになった（DG2、`docs/plans/active/design-guidelines.md`）。
