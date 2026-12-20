# 選択なしの Inspector から設定を出す（Scene 行と Settings）

- 開始: 2026-12-21
- 状態: 準備（分解の合意待ち）
- 関係: [0013 エディタ UI のシェル](../../decisions/0013-editor-ui-shell.md)、[DG6](../completed/dg6-vernia-kit.md) の後

## 目的

今は Hierarchy で何も選んでいないと、Inspector にシーンとアプリの設定がまとめて出る（`apps/desktop/src/renderer/src/inspector/inspector-model.ts` の `globalSections()`：Post Process の近道、Full pass、Output、Render、MIDI、Modules、Editor look、Lighting、Shadow、SDF）。Inspector は「選んだものの中身」を出す場所なので、選択なしで設定が出るのは筋が通らない（ユーザーの指摘、2026-12-21）。

## 決めたこと

- 2026-12-21 ユーザー: 案 1 で進める。「2 もありえる」ので、案 2 に寄せられる形で作る。
  - 案 1（採用）: Hierarchy の一番上に Scene 行を置き、選ぶとシーンの設定を Inspector に出す。アプリ全体の設定は Settings に分ける。選択なしの Inspector は空（案内 1 行）。
  - 案 2（保留）: シーンの設定もアプリの設定も、dock のタブにした Settings パネルにまとめる。
  - 案 3（落選）: 今のまま。Inspector の意味が選択に従わない。
  - 案 2 に寄せられるように: セクションの定義（`SectionSpec`）は 1 か所に置き、Inspector（Scene 選択時）と Settings パネルの両方が同じ定義から描く。どのセクションをどちらに出すかは表 1 つで切り替えられるようにする。

## 受け入れ条件

1. Hierarchy の一番上に Scene 行がある。選ぶと Inspector にシーンの設定（Post Process の近道、Full pass、Lighting、Shadow、SDF）が出る。
2. アプリ全体の設定（Output、Render、MIDI、Modules、Editor look）は Settings パネル（dock のタブ、Window メニューから開く）に出る。
3. 何も選んでいないときの Inspector は空で、「Hierarchy で選ぶ」旨の案内を 1 行出す。
4. 値の書き込み、undo、MIDI の learn、Inspector の検索（keywords）は今と同じに動く。検索で見つかった設定が Settings 側にあれば、そちらを開く。
5. コマンドパレット（`palette/palette-host.ts`）から設定に飛ぶ経路が壊れない。
6. design-ref の基準画像と e2e が新しい置き場所に合っている。

## 未確定

- Full pass / Lighting / Shadow / SDF の値がシーンのデータとして保存されるのか、アプリ（エンジン）の全体の値なのか。シーンのデータでなければ「Scene 行に出す」は意味がずれる。S1 の最初に調べ、結果をここに書く。シーンのデータでなければ、それらを Settings に回すかをユーザーに聞く。

## タスク分解（案）

| ID | 内容 | 触る範囲 | 依存 | モデル |
|---|---|---|---|---|
| S1 | 設定の保存先を調べる（上の未確定）。セクション定義を「Scene」「Settings」に分ける表を作る（`inspector-model.ts`）。vitest | inspector/inspector-model.ts と test | なし | sonnet |
| S2 | Settings パネルを新設（dock のタブ、Window メニュー）。表の Settings 側のセクションを Inspector と同じ行の部品で描く。検索と palette の飛び先 | 新規 settings/、dock の登録、palette | S1 | sonnet |
| S3 | Hierarchy に Scene 行。選択 `kind: 'scene'`。Inspector は Scene 選択でシーン側のセクション、選択なしで案内 1 行 | hierarchy/、selection/、inspector/Inspector.tsx | S1 | sonnet |
| S4 | e2e と design-ref の基準画像の追従、0013 への追記 | e2e/、design-ref/、docs/decisions/0013 | S2、S3 | sonnet |

S2 と S3 は触る範囲が重ならないので worktree で並列にする。

## 進捗

- 2026-12-21: 計画を書いた。分解の合意待ち。
