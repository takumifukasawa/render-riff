# デザインガイドラインと vernia-ui の npm 利用（2026-12-20）

## 目的

- `ui-design-research.md` の決定ログ・ui-lab・claude.ai の canvas に分かれている見た目と入力の規則を、1 つのデザインガイドラインにまとめる。
- ガイドラインは render-riff に置く。ただしプロジェクトに依存しない部分と render-riff 固有の部分を分け、共通の部分はフォルダごと別のリポジトリへ移せる形にする（ユーザー、2026-12-20）。
- render-riff から vernia-ui を npm（`vernia-ui`）で使う。範囲は ui-lab → desktop の 1 部品 → desktop の kit の順に広げる（ユーザー、2026-12-20）。

## 受け入れ条件

- `docs/design/guidelines/` にプロジェクト共通の規則がある。render-riff の名前・パス・決定番号を含まないことを検査が確かめ、含めば落ちる。
- `docs/design/render-riff.md` に render-riff 固有の値と、共通の規則からの差分だけがある。
- ui-lab は npm の `vernia-ui` を使い、`packages/vernia-ui`（workspace）は無い。ui-lab の見た目はガイドラインの preset で切り替え前と同じ。
- claude.ai の canvas が、ガイドラインの値（Geist 11 px、高さ 18 px、灰 next、On は soft、暖色のアクセント）で描き直されている。

## タスク

| ID | 内容 | 状態 |
|---|---|---|
| DG0 | stage4 と ul1 をこのブランチにマージ。計画を書く | 済み |
| DG1 | ui-lab を npm の `vernia-ui@^0.1.0` に切り替え、`packages/vernia-ui` を消す。`scripts/check-package-deps.mjs` の STANDALONE を外部パッケージの規則に直す | 済み（見た目の比較は未） |
| DG2 | ui-lab の `next/` のうち vernia-ui に同じ部品があるもの（数値・色・On / Off・時間・Knob）を vernia-ui の部品に置き換える。ui-lab に残すのは render-riff の今の kit との比較だけ（決定 0038 §5） | 済み |
| DG3 | ガイドラインを書く: `docs/design/guidelines/`（共通）と `docs/design/render-riff.md`（固有）。共通の部分に render-riff の語が入ったら落ちる検査 | 済み（キーは vernia-ui に揃える: ユーザー 2026-12-20） |
| DG4 | claude.ai の canvas をガイドラインに合わせて更新する | 済み（ユーザーの目視待ち） |
| DG5a | vernia-ui 0.2.0: 入力部品にドラッグの開始・終了の通知（`onDragStart` / `onDragEnd('commit' \| 'cancel' \| 'lost')`）を足す。作業は vernia-ui の worktree `gesture-callbacks`。公開はユーザーが承認する | 済み（0.2.0 公開） |
| DG5 | desktop に vernia-ui を入れ、Inspector の NumberField 1 つだけ置き換える（テーマのつなぎ方と分離の形を確かめる） | 済み（決定 0041） |
| DG6 | desktop の kit の置き換え。計画は [../completed/dg6-vernia-kit.md](../completed/dg6-vernia-kit.md) | 済み |

## ガイドラインの分け方（案）

- `docs/design/guidelines/README.md` と規則ごとのファイル（原則、トークン、入力部品、修飾キー、状態）。書くのは「どのプロジェクトでも同じ」規則と、vernia-ui のテーマのキーで表した値だけ。
- `docs/design/render-riff.md`: どの preset を使うか、アクセント色、Inspector の行、Timeline の色（playhead の赤との衝突）など、render-riff だけの決定。共通の規則への参照は相対リンクで書く。
- 根拠（参考の画像、論文の読み取り）は今の `ui-design-research.md` に残し、ガイドラインからはリンクしない（共通の部分を移すときにリンクが切れないため）。

## 決定ログ

- 2026-12-20: ガイドラインの置き場所は render-riff（vernia-ui は npm パッケージなので部品だけを持つ）。分離しやすい形にする（ユーザー）。
- 2026-12-20: vernia-ui を npm で使う範囲は ui-lab から始め、desktop の 1 部品、kit 全体の順に進める（ユーザー）。
- 2026-12-20: canvas「render-riff UI mock (Tweeq-style)」はガイドラインに合わせて更新する（ユーザー）。
- 2026-12-20: 操作の定義（修飾キーなど）は vernia-ui に揃え、食い違ったら vernia-ui を優先する。見た目の値（色など）はプロジェクトが上書きしてよく、vernia-ui に定義が無いところは上書き・補完してよい（ユーザー）。修飾キーは vernia-ui 0.1.0 の意味で確定し、ui-design-research.md の 2026-12-16 の修飾キーの決定を置き換えた。
- 2026-12-20: アクセントは vernia-ui の既定の #fa934e にする（ユーザー）。ui-lab に `vernia` を足して preset「Chosen 2026-12-15」をそれにし、canvas の 4 枚も揃えた（バー #562c0d、ドラッグ中 #683c1f、線 #e7a37a、vernia-ui 0.1.0 で計算）。`orange`（#ff9a2e）は Ableton 風の比較の preset にだけ残す。
- 2026-12-20: DG5 は Inspector の Transform の Position X 1 欄だけを置き換え、その欄は `createTheme` で 28 px と Inter に上書きして周りに揃える（ユーザー）。vernia-ui 0.1.0 の NumberField は `onChange` しか無く、undo を 1 回にまとめることと Record mode（決定 0031）が使う開始・終了の通知が無い。操作の定義なので vernia-ui に足して 0.2.0 にする（ユーザー）。
- 2026-12-20: このブランチは main から切られていたので、stage4（33280e5a）と ul1（dd04911e）をマージした。
- 2026-12-29: 共通の規則の置き場所を vernia-ui のパッケージ（0.5.1 から `guidelines/` を同梱）に移し、render-riff のコピーと、共通の部分に render-riff の語が入らないことを確かめる検査を消した（GL51）。上の 2026-12-20 の置き場所の決定と、受け入れ条件・分け方の案のうちコピーと検査の部分を置き換える。

## 進捗

- 2026-12-20: DG0。ui-lab が `vernia-ui` から import するシンボル 37 個は、すべて npm 0.1.0 の型定義にあった（シグネチャは DG1 の typecheck で確かめる）。
- 2026-12-20: DG1。ui-lab の依存を npm の `vernia-ui@^0.1.0` にし、`packages/vernia-ui` と root の workspaces の行を消した。typecheck・build 通過。`look.test.ts` の K1 の比較で警告色が 1/255 違った（#cfb105 → #cfb005。npm 版の色の丸め）ので期待値を更新した。`check-package-deps` の STANDALONE は「ui-lab だけが使う」制限として残した。
- 2026-12-20: DG3 の下書き。`docs/design/README.md`、`guidelines/`（principles / tokens / layout / inputs / states / keys）、`render-riff.md`。検査 `scripts/check-design-portable.mjs`（テスト 4 件）を `.harness/checks.sh` に登録した。修飾キーは vernia-ui 0.1.0 の実装に合わせて書いたので、12-16 の決定ログとの違いを render-riff.md に挙げた。
- 2026-12-20: DG4。canvas の Main / Inspector（目標の列だけ）/ Play / Inputs を Geist 11 px・高さ 18 px・角丸 3 px・アクセント #ff9a2e（バー #542e03、線 #e6a56b、vernia-ui 0.1.0 で計算）に描き直した。invalid は赤い輪だけ、popover はぼかしなしの不透明の面（決定 0003）、Play の修飾キーは vernia-ui 0.1.0 の意味。Section 見出しは 11 px / 600 にし、形は未決定と注記した。References と canvas.json は変えていない。
- 2026-12-20: DG2。ui-lab を「Current vs next」の比較ページだけにした。Inputs lab（`src/inputs/`）、Guidelines ページ（`src/guidelines/`）、NumberField prototype ページと、`next/` の試作（数値・色・On / Off・時間・Knob とそのモデル・テスト・CSS）を消した。次の列の数値と色は vernia-ui の `NumberField` / `SnapIcon` / `ColorField`。vernia-ui に無いチップ列とメニュー（`ChipRowNext`、`menu-next`）は残した。`vernia-ui/styles.css` は `layer(vernia)` で読む（`<html>` の `.vn` に付く font-size と focus の規則が今の列を変えたため。NumberField のドラッグ表示が `<body>` に portal されるのでテーマのルートは `<html>` のまま）。今の列は変更前とピクセル差 1/255 以内、次の列の差は色の見本の大きさだけ（vernia-ui の見本）。ui-lab のテスト 88 件通過。
- 2026-12-20: DG5a。vernia-ui の gesture-callbacks（4 commit、297 tests）を main にマージして push（a587ace）。Publish は npm の trusted publishing の設定の食い違いで OIDC の交換が 404 になり失敗した。ユーザーが npm 側の設定を直して回し直し、承認して 0.2.0 を公開した。
- 2026-12-20: DG5。desktop に `vernia-ui@^0.2.0`（ui-lab も 0.2.0）。kit の部品 `VerniaNumberField`（kit の `NumberFieldProps` を vernia-ui の `onChange` / `onDragStart` / `onDragEnd` に対応させる。snap は 10 キー刻み）を作り、Inspector → Transform → Position の X だけをそれにした。テーマのルートは `<html>` ではなくこの欄を包む要素（0.2.0 の NumberField は portal を使わない）。高さ・文字・余白・角丸・書体は desktop のトークン、色は vernia-ui の既定。狭い欄（Timeline と並ぶ Inspector。中央が覆われたので幅 32 px 以下）では ◂ ▸ が欄の中央を覆って click で入力に入れなかった（e2e timeline-record で露見）ので、幅 4rem 以下では ◂ ▸ を隠す。X の行は `<label>` でなく `<div>`（label の click が ◂ を押すため）。design-ref に VerniaNumberField のカードと状態の行（基準画像 2 枚）を足した。Details の画面の基準画像は X の変化が許容差（0.2 %）に収まり、更新していない。
- 2026-12-20: 狭い欄で ◂ ▸ を隠す規則を vernia-ui に移した（ユーザー）。vernia-ui 0.2.1（幅 64 px 以下の NumberField は ◂ ▸ を出さない、名前付き container `vn-num`）を公開し、render-riff は `^0.2.1` に上げて `kit.css` の同じ規則を消した。
- 2026-12-20: ガイドラインの見え方の確認。claude.ai の Design System の artifact（ガイドライン全文 + vernia-ui の実物の見本。URL はコミットしない）を作ったあと、ユーザーの要望で localhost の 1 枚のページに切り替えた。ユーザーの方針: 最初に見たいのは見た目の整合性（input・見出しなどの実物の一覧）で、規則の文は毎回は読まないので後ろに折りたたむ。ページは一時フォルダにあり、リポジトリには入っていない。
- 2026-12-20 ユーザー決定: 一覧ページは ui-lab の Guidelines ページにする（規則は guidelines の md を読み込んで折りたたむ）。GL1 で実装。
