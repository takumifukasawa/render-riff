# DG6: desktop の kit を vernia-ui に置き換える（2026-12-20、完了）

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

## vernia-ui 側の予定（vernia-ui のセッションから、2026-12-20。計画は vernia-ui の `docs/plans/active/desktop-kit-parts.md`）

- 0.3.0（新しい部品は `vernia-ui/experimental`）:
  - Button。variant は default / primary / danger / ghost / link。`tip` は title になり、0.4.0 で Tooltip に変わる。
  - IconButton。`label` が aria-label と tip を兼ねる。
  - TextField。`invalid` と `numeric` がある。
  - VectorField。`value` は長さ 2〜4。`onChange(next, index)`、`spec`、`axes` があり、`onDragStart` / `onDragEnd` は欄ごとに来る。
  - stable の Checkbox に `mixed` を足す。
  - Segmented を stable に移す。
- 0.3.0 で作らないもの:
  - `size`。高さは `controlHeight` の 1 値にする。
  - variant の ok / warn / caption / card。kit 側で className を足して作る。
- 0.4.0: portal 先にテーマを届ける仕組み（body 直下の `vn` の入れ物に、最寄りの `.vn` の `--vn-*` を写す）。部品は Tooltip、Popover、Select、Menu / DropdownMenu。
- その後: FieldRow / Section、ListRow / ListBox、Dialog、Tabs、Notice、Chip、ScrollArea、Combobox。Slider は NumberField の範囲つきで足りるかを先に確かめる。

## タスク

方針: kit の部品の名前と props は残し、中身を vernia-ui の部品にする（呼び出し元はできるだけ変えない。「部品は kit/ の中だけ」の検査はそのまま使う）。

| ID | 内容 | 依存 | モデル | 状態 |
|---|---|---|---|---|
| W0 | `wt-new.sh` / `wt-merge.sh` を linked worktree の統括から使えるようにする | なし | sonnet | 済み |
| K1 | Geist の同梱、高さ 18 px・文字 11 px のトークン、密度の段をなくす、vernia-ui のテーマのルートを `<html>` に、決定 0013 / 0041 の改訂、基準画像の作り直し | なし | opus | 済み |
| K2 | kit の NumberField / Spinbutton の中身を vernia-ui の NumberField に（`VerniaNumberField` を畳み込む） | K1 | sonnet | 済み |
| K3 | kit の ColorField の中身を vernia-ui の ColorField に | K1 | sonnet | 済み |
| K3b | ColorField で vernia-ui 0.3.1 の `picker` と `invalidCommit` を使う | K3、0.3.1 | sonnet | 済み |
| K4 | kit の Button / IconButton の中身を vernia-ui に（0.3.0） | K1、0.3.0 | sonnet | 済み |
| K4F | capture-bar の e2e をガイドラインのコントラストの規則に合わせる（決定 0013 V03 の改訂） | K4 | sonnet | 済み |
| K5 | TextField、Checkbox / Toggle（mixed）、2 択の切り替え（Segmented）（0.3.0） | K1、K4 | sonnet | 済み |
| K5F | Checkbox / Toggle の押せる範囲を 18 px に（kit.css） | K5 | sonnet | 済み |
| K5b | vernia-ui 0.3.2 の属性の受け渡しで、Segmented / Checkbox のラッパーの補いを外す | K5F、0.3.2 | sonnet | 済み |
| K6 | Inspector の Position / Rotation / Scale を VectorField に（0.3.0。Scale は比率ロック `lock` / `onLockChange` を使う） | K2、K4 | sonnet | 済み |
| K7 | vernia-ui 0.3.3 で kit.css のトグルの 18 px の補いと VectorField の開始の遅延を外す | K5b、0.3.3 | sonnet | 済み |
| KB | 並列の取り込みの後に design-ref の基準画像を 1 回撮り直し、取り込み後の検査を通す | K5b、K7 | sonnet | 済み |

0.4.0 以降の部品（Tooltip、Select、Menu、Popover、Dialog、Tabs など）は、vernia-ui の公開に合わせて後でタスクにする。
| K8 | Button の `size` を呼び出し側から消す | K4 | sonnet | 済み |
| KB2 | K7 の後に design-ref の基準画像を撮り直す | K7、KB | sonnet | 済み |
| R1〜R4 | 最終レビューの指摘の修正（docs と告知、使われない prop と NumberField の tip、ColorField の Escape、VectorField のテストと Gallery の見本） | KB2 | sonnet | 済み |
| G1 | 共通ガイドラインを vernia-ui 0.3.3 と DG6 の決定に合わせる | KB2 | sonnet | 済み |
| GL1 | ui-lab の Guidelines ページ（実物の部品、規則は guidelines の md を読み込んで折りたたむ） | G1 | sonnet | 済み |
| K9 | vernia-ui 0.3.4 で ColorField の Escape の回避を外す | R3、0.3.4 | sonnet | 済み |

## 決定ログ

- 2026-12-20: Button の `size` は効果が無いので prop ごと消す（K8）。Notice の `large`、ChipRow / TextField の `size` も消す（R2）。
- 2026-12-20: 一覧ページは ui-lab の Guidelines ページにする（ユーザー決定。GL1）。
- 2026-12-20: picker のドラッグ中の Escape と書きかけの hex は vernia-ui 0.3.4 で直し、kit の回避は外す（K9）。`onInvalidCommit` は表示先が無いのでつながない。

- 2026-12-20: 上の「決まったこと」をユーザーと決めた。
- 2026-12-20: 高さは Show のレイアウトも含めてすべて 18 px にし、密度の段（compact / comfortable）をなくす（ユーザー）。
- 2026-12-20: タスク分解 K1〜K6 と「kit の名前と props を残して中身を替える」方針（ユーザー）。落選: 呼び出し元から vernia-ui を直接 import する案（変更が 40 ファイルを超え、kit だけを見る検査も作り直しになる）。

## 進捗

- 2026-12-20: 計画を作り、kit と vernia-ui の対応を調べた。vernia-ui 側の部品づくりを vernia-ui のセッションに渡した。
- 2026-12-20: vernia-ui 0.3.0 が npm に公開された（VectorField に比率ロック `lock` / `onLockChange` が加わった）。公開前のソースを alias で読む案は、新しい export が tsc で型エラーになるので採らなかった。
- 2026-12-20: W0。統括の worktree が linked worktree でも `wt-new.sh` / `wt-merge.sh` が動くようにした（`scripts/agent/wt-lib.sh`）。51b27d4a で取り込み、新しい `wt-merge.sh` の初回の実行で取り込みと片付けまで通った。
- 2026-12-20: K1（dc90b9d5）。Geist 1.10.0 を同梱し Inter を外した。高さのトークンは `--vj-size-control`（18 px）の 1 つ、文字は 11 px、vernia-ui のテーマのルートは `<html>`（`kit/vernia-theme.ts`）。決定 0013 / 0041 を改めた。基準画像 77 枚を作り直し、Density の 1 枚を消した。18 px で窮屈な所: ヘッダーのレイアウトのタブが「Fix…」「Sc…」に切れる、Inspector の行の間隔が 18 px の欄に対して広いまま、ドックのタブ（26 px）とヘッダー（40 px）は変えていない。
- 2026-12-20: K2・K3・K4 を worktree で並列に開始した（起点 51b27d4a）。
- 2026-12-20: K4（c8db6847）。vernia-ui ^0.3.0、Button / IconButton。押した状態は枠でなくアクセントの下線。`size` は効果のない prop として残した（約 70 箇所）。取り込み後に capture-bar の「枠 3:1」の e2e が落ち、K4F でガイドラインの規則（文字 4.5:1、フォーカスの輪 3:1）に直した（決定 0013 V03 の改訂、005e6499）。
- 2026-12-20: K2 と K3 を K2M で 1 本にまとめて取り込んだ（cbe8fd3e）。NumberField / ColorField が vernia-ui。Spinbutton と VerniaNumberField は消えた。
- 2026-12-20: K5（ad6dac6c）。TextField、Checkbox（mixed）、Toggle は Switch、2 択はラジオのグループ（`aria-checked`）。押せる箱が 12 px だったので K5F で 18 px にした（9b217efb）。
- 2026-12-20: K6（ed5c0f07）。Inspector の Position / Rotation / Scale が kit の VectorField。Scale は比率ロック（既定 off、ロック中の変更は undo 1 段）。
- 2026-12-20: K3b（39c416a8）。vernia-ui ^0.3.1、ColorField の見本からポップオーバーで色を選べる。ドラッグ 1 回が undo 1 段。
- 2026-12-20: vernia-ui に頼んで公開されたもの: 0.3.1（ColorField の picker / invalidCommit）、0.3.2（Segmented / Toggle の属性の受け渡し、children）。0.3.3（トグルの箱を controlHeight に、VectorField の軸番号）はユーザーの確認待ち。
- 2026-12-20: K5b・K8・K7・KB・KB2 を取り込み。最終レビュー（4 観点: high 0、medium 3、low 約 20）の前に `--full` が pass=25 fail=0（679277f4）。指摘は R1〜R4 で直し、取り込み後の検査 pass=25 fail=0（6f485fa4）。G1・GL1・K9 を取り込み、`--since 6f485fa4` が pass=21 fail=0（409ec039）。DG6 完了。
- 未解決（DG6 で変えていない所。認可レビューの注意）: Look の ColorField に `disabled` が無い。統括の worktree が detached HEAD だと `wt-new.sh` が失敗する。
- 後に回すもの: vernia-ui 0.4.0 の部品（ポータルのテーマ、Tooltip、Popover、Select、Menu）への置き換え。18 px で窮屈な所（ヘッダーのレイアウトのタブが「Fix…」「Sc…」に切れる、Inspector の行間、dock のタブ 26 px とヘッダー 40 px はそのまま）。NumberField の hover を Guidelines ページで出すには vernia-ui の `data-force` が要る。
