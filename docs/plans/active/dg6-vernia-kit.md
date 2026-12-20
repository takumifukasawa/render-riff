# DG6: desktop の kit を vernia-ui に置き換える（2026-12-20、準備中）

[design-guidelines.md](design-guidelines.md) の DG6。DG5（Position X の 1 欄、決定 0041）の次。

## 目的

- desktop の UI 部品を vernia-ui（npm）に置き換え、見た目と操作をガイドライン（`docs/design/`）に揃える。
- vernia-ui に無い部品は vernia-ui に新しく作る（render-riff の kit で作り足さない）。

## 決まったこと（ユーザー、2026-12-20）

- 大きさはガイドラインが正: 部品の高さ 18 px、Geist 11 px。決定 0013 の 28 px の下限は改める。Geist は同梱する（決定 0003）。
- desktop が要る部品で vernia-ui に無いものは vernia-ui に新設する。基本部品（Button、TextField、Segmented の stable 化）を先に作る。
- Vector2 / Vector3 / Vector4 の入力も vernia-ui に作る（Inspector の Position などが使う）。
- vernia-ui 側の部品づくりは vernia-ui のセッションで進める。render-riff の置き換えは task-orchestrate で、worktree を並べて進める。

## kit と vernia-ui 0.2.1 の対応（2026-12-20 の調査）

使用数は kit/ の外の JSX の数 / ファイル数。分類: a = vernia-ui の stable 部品にそのまま置き換え、b = prop を足してから置き換え、c = vernia-ui に新設、d = アプリ固有で kit に残し見た目だけ揃える。

| kit 部品 | 使用 | 置き換えに効く挙動 | 近い vernia-ui | 分類 |
|---|---|---|---|---|
| Button / IconButton | 122/34、14/5 | variant 9 種（default, primary, danger, ok, warn, ghost, link, caption, card）、size sm/md/lg、`tip`、IconButton の `label` が aria-label | なし（ToggleButton は On / Off で別物） | c |
| TextField | 22/11 | 文字入力。ua-defaults 検査（spellCheck、autoComplete） | `parts/TextInput.tsx`（非公開） | b/c |
| Select | 20/12 | portal のリスト、↑↓・確定・Esc / Tab で閉じる（`select-model`） | なし | c |
| Combobox | 1/1 | 入力 + リスト。閉じた状態の Esc は値を戻して親に渡す | なし | c |
| Checkbox / Toggle | 9/7、19/11 | `mixed`（aria-checked="mixed"） | Checkbox / Switch / ToggleButton | b（mixed） |
| ColorField | 3/2 | hex 入力 + 見本、Esc か不正値で戻す、`parseHexColor` | ColorField / ColorPopover | a/b |
| Slider | 14/10 | ドラッグごとに undo 1 段、型入力、Esc で戻す、`valueText` | NumberField（バー表示） | c か NumberField |
| Spinbutton | 2/1 | +/- 付き数値 | NumberField | a |
| NumberField | 13/8 | `onDragStart/onDrag/onDragEnd/onDragCancel/onDragLost`、Esc claim | NumberField（0.2.0 で開始・終了の通知あり） | b（ラッパー `VerniaNumberField` が雛形） |
| Tooltip | 54/28 | `tip` 経由、portal | なし | c |
| Menu / DropdownMenu | 9/6、2/2 | 先頭文字で移動、Enter / Space で実行、Esc / Tab で閉じる、portal（`menu-model`） | なし | c |
| TextContextMenu | 3/3 | テキスト面の右クリック | なし | c（Menu の上） |
| Popover（+ use-popup、position） | 1/1 | `usePopupPosition`、`useOutsidePress` を他の部品も使う | `placement.ts` | c |
| Dialog | 4/4 | role=dialog、aria-modal、Tab を閉じ込める、Esc、portal | なし | c |
| Tabs | 5/4 | あふれの処理（`tab-fit`） | なし | c |
| Notice | 8/6 | action 付きの通知 | なし | c |
| ListRow / ListBox | 14/9、5/5 | listbox の role、選択 | なし | c |
| FieldRow / Section | 21/5、6/4 | ラベルと input の id の連結 | なし（theme の gaps） | c |
| Chip / ChipRow | 4/2、1/1 | tone | なし | c |
| ScrollArea | 2/2 | スクロールバーの見た目 | なし | c |
| TreePicker | 3/2 | `tree-picker-model` | なし | c か d（未決） |
| TimelineModeToggle / UnitToggle | 2/2、2/2 | 2 択 | Segmented（experimental） | b（stable 化） |
| TrackRow、TimelineCanvas、TimelinePlayhead、KeyMarker、Gallery*、TokenSheet | — | アプリ固有、design-ref の見本帳 | なし | d |

補足:

- body に portal する kit 部品（Combobox、Dialog、Menu、Popover、Select、Tooltip、TreePicker）は、portal 先にも vernia-ui のテーマ（`vn` クラスと `--vn-*`）が要る。vernia-ui の stable 部品で portal するのは Knob だけ。
- vernia-ui の高さは `controlHeight` の 1 値。desktop は `--vj-size-control-sm/md/lg`（24/28/32 px）と density（Show の comfortable）を持つ。
- desktop の検査（native controls、ua-defaults、layout stability、hand-made controls、raw values。`.harness/checks.sh` 70〜83 行目）は「kit/ の外」を見ている。置き換えに合わせて対象を見直す。
- 基準画像は `apps/desktop/e2e/design-ref.spec.ts-snapshots` の 78 枚だけ。
- Geist の書体ファイルはリポジトリに無い。

## タスク

未分解（vernia-ui 側の 0.3.0 の範囲が決まってから分ける）。

## 決定ログ

- 2026-12-20: 上の「決まったこと」をユーザーと決めた。

## 進捗

- 2026-12-20: 計画を作り、kit と vernia-ui の対応を調べた。vernia-ui 側の部品づくりを vernia-ui のセッションに渡した。
