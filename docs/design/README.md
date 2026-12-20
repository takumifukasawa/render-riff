# design — デザインガイドライン

このフォルダは 2 つに分かれる。

| 場所 | 中身 | 他のプロジェクトへ |
|---|---|---|
| [guidelines/](guidelines/README.md) | どのプロジェクトでも同じ見た目と操作の規則。値は vernia-ui のテーマのキーで書く | フォルダごとコピーするか、別のリポジトリへ移す |
| [render-riff.md](render-riff.md) | このプロジェクトだけの値と、共通の規則からの差分 | 移さない |

## 分け方の規則

- `guidelines/` には、このプロジェクトの名前・パス・決定記録の番号・画面の名前を書かない。リンクは `guidelines/` の中か、外部の URL だけにする。`scripts/check-design-portable.mjs` が確かめる（`harness check` の「design guidelines are portable」）。
- プロジェクト固有の決定は `render-riff.md` に書き、共通の規則を変えるときは `guidelines/` を直す。`render-riff.md` から `guidelines/` へは相対リンクで参照してよい（逆向きは禁止）。
- 規則の根拠（参考の画面の読み取り、論文、試した案）は [plans/active/ui-design-research.md](../plans/active/ui-design-research.md) と [plans/active/ui-design-study.md](../plans/active/ui-design-study.md) に残す。`guidelines/` からはリンクしない。
- 部品の実装と既定のテーマは npm パッケージ [vernia-ui](https://www.npmjs.com/package/vernia-ui) が持つ。ガイドラインは「どの部品を、どの値で、どう並べるか」を書き、部品のキー操作の一覧は vernia-ui の README を参照する。

## 他のプロジェクトで使うとき

1. `docs/design/guidelines/` をコピーする（リンクは中で閉じているので切れない）。
2. そのプロジェクトの `docs/design/<project>.md` に、選んだ preset とアクセント色などの差分を書く。
3. `scripts/check-design-portable.mjs` をコピーし、禁止する語の一覧をそのプロジェクトの名前に変える。
