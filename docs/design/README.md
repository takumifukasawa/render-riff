# design — デザインガイドライン

どのプロジェクトでも同じ見た目と操作の規則は npm パッケージ vernia-ui にあり、このフォルダには render-riff の差分だけを置く。

| 場所 | 中身 |
|---|---|
| `node_modules/vernia-ui/guidelines/`（入口は `README.md`。GitHub は https://github.com/takumifukasawa/vernia-ui/tree/main/guidelines ） | 共通の規則。入れた vernia-ui のバージョンと同じ内容。値は vernia-ui のテーマのキーで書いてある |
| [render-riff.md](render-riff.md) | このプロジェクトだけの値と、共通の規則からの差分 |

## 分け方の規則

- プロジェクト固有の値と例外は `render-riff.md` に書く。共通の規則を変えたいときは vernia-ui を直し、このリポジトリにはコピーを作らない。
- 規則の根拠（参考の画面の読み取り、論文、試した案）は [plans/active/ui-design-research.md](../plans/active/ui-design-research.md) と [plans/active/ui-design-study.md](../plans/active/ui-design-study.md) に残す。
- 部品の実装と既定のテーマも vernia-ui（[npm](https://www.npmjs.com/package/vernia-ui)）が持つ。部品のキー操作の一覧は vernia-ui の README を参照する。
