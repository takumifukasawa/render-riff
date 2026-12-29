# render-riff のデザインの差分

共通の規則は vernia-ui の [guidelines/](https://github.com/takumifukasawa/vernia-ui/blob/main/guidelines/README.md)（手元では `node_modules/vernia-ui/guidelines/`）にある。ここには render-riff だけの値と、共通の規則から外れる点を書く。

## vernia-ui の使い方

- npm の `vernia-ui`（`^0.5.1`）を使う。使うのは `apps/ui-lab` と `apps/desktop` だけで、`scripts/check-package-deps.mjs` の STANDALONE が他からの利用を止めている。desktop への導入は [plans/active/design-guidelines.md](../plans/active/design-guidelines.md) の DG5（1 部品）→ DG6（kit 全体）の順に進める。
- desktop の kit の入力部品は、すべて中身が vernia-ui になった（決定 [0041](../decisions/0041-vernia-ui-in-desktop.md) の追記）。DG5 の `VerniaNumberField` と Spinbutton は K2 で無くなり、kit の `NumberField` が vernia-ui の NumberField を包む。テーマのルートは `<html>` で、`apps/desktop/src/renderer/src/kit/vernia-theme.ts` の `applyDesktopTheme` が `main.tsx` で 1 回だけ付ける（K1）。高さ・文字の大きさ・余白・角丸・書体は desktop のトークン（18 px、Geist 11 px）を指し、色は vernia-ui の既定のまま。`.vn` の `font-size` で 1rem が変わらないよう、`index.css` の `html.vn { font-size: 100% }` が根の文字の大きさを戻している。`vernia-ui/styles.css` は `apps/desktop/src/renderer/src/index.css` で `layer(vernia)` に読む。
- `Button` / `IconButton` / `TextField` / `VectorField` は vernia-ui 0.3.3 ではまだ `vernia-ui/experimental` にあり、安定版に入るまで props が変わることがある。入ったら `vernia-ui` からの import と書き方を合わせる（採用済みで、バージョンを上げるときの注意）。
- desktop の kit（`apps/desktop/src/renderer/src/kit/`、`--vj-*` のトークン）は名前と props を残し、中身を DG6 で vernia-ui に置き換えた。対応は次のとおり: `Button` / `IconButton` = Button / IconButton（K4）、`TextField` = TextField、`Checkbox` = Checkbox、`Toggle` = Switch、`TimelineModeToggle` / `TimelineUnitToggle` = Segmented（K5）、`NumberField` = NumberField（K2）、`ColorField` = ColorField（K3）、`VectorField` = VectorField（K6）。計画は（[plans/completed/dg6-vernia-kit.md](../plans/completed/dg6-vernia-kit.md)）。大きさは K1 でガイドラインに揃えた: 部品の高さは Show を含むすべてのレイアウトで 18 px（`--vj-size-control`）、密度の段（`data-density`）は無い、本文は Geist 11 px（`--vj-text-size`）。決定 0013 の高さの下限はこれで置き換えた（決定 0013 の 2026-12-20 の追記）。決定 0017（kit の部品だけを使う規則）は残る。

## テーマの値

ui-lab の Look bar の preset「Chosen 2026-12-15」（`apps/ui-lab/src/look/look.ts` の `LOOK_PRESETS`）を使う。

| キー | 値 | 共通の既定との違い |
|---|---|---|
| `font.family` | Geist | 同じ。`geist@1.10.0` の `Geist-Variable.woff2` を `apps/desktop/src/renderer/src/assets/fonts/` に同梱している（決定 0003: 同梱の書体だけを使う） |
| `font.size` / `font.weight` | 11 px / 400 | 同じ |
| `controlHeight` | 18 px | 同じ |
| `padding` / `radius` | 8 px / 3 px | 同じ |
| 灰 | `tone=next` | 同じ |
| `onStyle` | `soft` | 同じ |
| `accent` | #fa934e（ui-lab の `vernia`） | 同じ。今は既定のままにしている（2026-12-20）。見た目の値なので、変えるときは `createTheme({ accent })` で上書きしてここに書く。それまでの仮の #ff9a2e は Ableton Live の On の色を見た目から推定した値だった |

## render-riff だけの制約

- **赤はアクセントにしない。** Timeline の再生位置（#ef4444）、Record、エラーに赤を使っている。アクセントの橙はこれと色相が離れている値を選ぶ。
- **浮く面に背景のぼかしを使わない**（決定 0003）。popover とメニューは不透明の面と影にする。
- **Electron でオフラインでも動く。** 書体とアイコンはビルドに同梱し、実行時に取りに行かない。

## 間隔と高さの例外

ユーザー 2026-12-25、決定 [0013](../decisions/0013-editor-ui-shell.md) の同日の追記。値は `apps/desktop/src/renderer/src/styles/vj-tokens.css` にある。

- **Section の行どうしは 2 px**（`--vj-gap-row`）。[guidelines/tokens.md](https://github.com/takumifukasawa/vernia-ui/blob/main/guidelines/tokens.md) の `gaps.control`（9 px）の例外。理由: Inspector は 1 つの entity で最大 34 行あり、高さ 900 px のウィンドウで全部の行を見せる。
- **Section の行の上下は 4 px**（`--vj-pad-section`）。
- **ヘッダーは 32 px**（`--vj-size-header`。`apps/desktop/src/shared/title-bar.ts` の `TITLE_BAR_HEIGHT` と同じ値にする）、**ドックのタブは 22 px**（`--vj-size-tab`）。

## 共通の規則と決定ログの食い違い

- [ui-design-research.md](../plans/active/ui-design-research.md) の 3 章の規則の値（高さ 24 px、角丸 4 px、14 px の見出し、青のアクセント）は 2026-12-15 の preset の選択より前のもの。値は [guidelines/tokens.md](https://github.com/takumifukasawa/vernia-ui/blob/main/guidelines/tokens.md) が新しい。
- **操作の定義（修飾キー、ドラッグ、キーでの増減）は vernia-ui に揃え、食い違ったら vernia-ui を優先する**（ユーザー、2026-12-20）。見た目の値は上書きしてよく、vernia-ui に定義が無いところはガイドラインかこの文書で補う（[guidelines/README.md](https://github.com/takumifukasawa/vernia-ui/blob/main/guidelines/README.md)）。
- これにより修飾キーは vernia-ui 0.1.0 の意味（Ctrl / Alt が最大 / 最小の刻み、Shift で今の速さに固定）にした（[guidelines/keys.md](https://github.com/takumifukasawa/vernia-ui/blob/main/guidelines/keys.md)）。ui-design-research.md の 2026-12-16 の決定ログ（Shift ×10 / Alt ×0.1、Control で倍率を固定）は置き換わった。
- **VFX パネルの param の行は値 / bind / 式を `Segmented` でなく行の右端の固定幅のボタン + `Menu` で切り替える**（Q-G32 (a)、ユーザー 2026-12-22、決定 [0043](../decisions/0043-f4-effect-stacks.md)、`apps/desktop/src/renderer/src/vfx-stack/ParamRows.tsx`）。[guidelines/inputs.md](https://github.com/takumifukasawa/vernia-ui/blob/main/guidelines/inputs.md) の「2〜4 択は Segmented」に認められた例外（幅の狭いパネル）を使う。理由: パネルは幅 280 px から使い、`Segmented` を並べると値の欄が 3 割狭くなる。
- **VFX パネルの param の行の左端の列**: 塗った点は「選んだ entity の live 値が保存値と違う」、輪だけの点は「選んだ entity がこの param を上書きしている（ここを変えてもその entity には効かない）」。どちらも同じ場所・同じ大きさで、両方に当たるときは塗った点だけを出す。理由は tip に書く（`apps/desktop/src/renderer/src/vfx-stack/ParamRows.tsx`）。
- **Inspector の Particles の行の上書きの印**: VFX パネルと同じ列に同じ意味の点を出し（輪だけの点 = 上書き、塗った点 = live 値が保存値と違う）、上書きした行は左端に行の高さの縦の棒も出す。塗った点が出ている間も棒で上書きと分かる。棒は文字の色で、アクセントの色を使わない（塗った点の橙と区別するため）。色の行で一部の成分だけを上書きしているときは、棒と輪を破線にする。どれも行の高さと欄の位置を変えない（`apps/desktop/src/renderer/src/inspector/particles-overrides.css`）。
- **VFX の色の param の行**: `ColorField` と強さの数値欄を 1 つの値としてつなげて並べ、R / G / B の行はラベルの前の ▸ で開く（`apps/desktop/src/renderer/src/vfx-stack/ColorParam.tsx`）。
- **VFX の `Value` の行**: module 名の後ろに、後の module から読む名前（`local.<名前>`）を等幅の灰の文字で出す。範囲は param の行と同じ列の `range` の行に `VectorField`（MIN / MAX）で出し、行の右端の × で外す。範囲が無いときは同じ箱に「Add range」のボタンを置き、行の高さを変えない（`apps/desktop/src/renderer/src/vfx-stack/ParamRows.tsx`）。
- **VFX の値の表**: スタックと下端のエラーの行の間に置き、既定では見出しの 1 行だけを出す。開いたときの高さは状態によらず固定し、状態は表の上の 1 行に文で出す（行が無いときは表の場所にも折り返して全文を出す）。数値は 9 文字分の固定幅の箱に等幅で右寄せし、slot の列と見出しはスクロールしても残す。死んだ粒子の行は薄く、NaN / Infinity は danger の色、値が無いところは灰の「—」にする。`Value` の列は最後に並ぶので、「Values」で slot と `Value` の列だけにできる（`apps/desktop/src/renderer/src/vfx-stack/ValueTable.tsx`）。
- **VFX パネルの拒否された編集**: 下端の行で、理由の前に「Edit not applied:」（Undo / Redo も同じ形）を出す。欄は元の値に戻るので、反映されなかったことを文で伝える（`apps/desktop/src/renderer/src/vfx-stack/VfxErrorStrip.tsx`）。

## 見て確かめる場所

- ui-lab: `npm run dev -w @render-riff/ui-lab` → `http://localhost:5180/`。Look bar の初期値が「Chosen 2026-12-15」（desktop と同じ 18 px・Geist 11 px）。2026-12-21 までの初期値（24 px・Inter 12 px）は preset「Earlier next (24 px)」。
- ui-lab の Guidelines ページ（実物の部品の一覧と、vernia-ui の guidelines の md を折りたたんだ規則）: `npm run dev -w @render-riff/ui-lab` → `http://localhost:5180/?page=guidelines`。
- vernia-ui の playground（Inputs lab、Guidelines）: vernia-ui のリポジトリで `npm run dev` → `http://localhost:5190/`。
