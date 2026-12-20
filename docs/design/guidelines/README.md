# デザインガイドライン（共通）

細かい値を調整する道具（パラメータの Inspector、タイムライン、ノードのプロパティなど）の画面に使う、見た目と操作の規則。部品は npm パッケージ [vernia-ui](https://www.npmjs.com/package/vernia-ui) を使い、値はそのテーマのキー（`createTheme` に渡すキー）で書く。

部品の振る舞い（キー、ドラッグ、状態の描き方）は vernia-ui の実装に合わせる。このガイドラインと vernia-ui が食い違ったときは vernia-ui を優先し、変えたいときは vernia-ui を直して公開してから、ここを合わせる。

このフォルダは特定のプロジェクトに依存しない。プロジェクトごとの値は、そのプロジェクトの差分の文書に書く。

| 文書 | 中身 |
|---|---|
| [principles.md](principles.md) | 原則 5 つ。迷ったときはここに戻る |
| [tokens.md](tokens.md) | 色・文字・大きさ・間隔のトークンと既定値 |
| [layout.md](layout.md) | パネル、Section、行、間隔、面 |
| [inputs.md](inputs.md) | 入力部品ごとの見た目と入力の方法 |
| [states.md](states.md) | hover / focus / 使えない / 値が不正 / On |
| [keys.md](keys.md) | 修飾キーの共通の意味 |

## 決まっていないこと

- Section 見出しの形（案 A / B / C）。vernia-ui の playground の Guidelines ページで比べている。
- アイコンのセット。候補は MDI で、ライセンスと 18 px での見え方を比べてから決める。
- 明るいテーマ。今は暗いテーマだけを決めている。
