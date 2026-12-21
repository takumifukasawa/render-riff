# 選択なしの Inspector から設定を出す（Scene 行と Settings）

- 開始: 2026-12-21
- 状態: 完了（2026-12-21。S1・S2・S4 済み、S3 は取りやめ）
- 関係: [0013 エディタ UI のシェル](../../decisions/0013-editor-ui-shell.md)、[DG6](../completed/dg6-vernia-kit.md) の後

## 目的

今は Hierarchy で何も選んでいないと、Inspector にシーンとアプリの設定がまとめて出る（`apps/desktop/src/renderer/src/inspector/inspector-model.ts` の `globalSections()`：Post Process の近道、Full pass、Output、Render、MIDI、Modules、Editor look、Lighting、Shadow、SDF）。Inspector は「選んだものの中身」を出す場所なので、選択なしで設定が出るのは筋が通らない（ユーザーの指摘、2026-12-21）。

## 決めたこと

- 2026-12-21 ユーザー: 案 1 で進める。「2 もありえる」ので、案 2 に寄せられる形で作る。
  - 案 1（採用）: Hierarchy の一番上に Scene 行を置き、選ぶとシーンの設定を Inspector に出す。アプリ全体の設定は Settings に分ける。選択なしの Inspector は空（案内 1 行）。
  - 案 2（保留）: シーンの設定もアプリの設定も、dock のタブにした Settings パネルにまとめる。
  - 案 3（落選）: 今のまま。Inspector の意味が選択に従わない。
  - 案 2 に寄せられるように: セクションの定義（`SectionSpec`）は 1 か所に置き、Inspector（Scene 選択時）と Settings パネルの両方が同じ定義から描く。どのセクションをどちらに出すかは表 1 つで切り替えられるようにする。

- 2026-12-21 ユーザー: S1 の調査で fullpass / lighting / shadow / sdf がシーンに保存されないライブ値と分かったので、案 2 に切り替える（Scene 行は作らない）。
  - 理由: これらを Scene 行に出すと「シーンを保存すれば残る」と読める。Settings に回すと Scene 行に残るのは Post Process の近道 1 行だけで、行を作る意味が薄い。
  - 落選: (a) Scene 行に出して「見るときの調整」と割り切る、(c) Scene 行に出して「保存されない」と注記。どちらも置き場所と保存先が食い違う。
  - Post Process は Hierarchy の Post Process Volume を選んで触る。Settings の Post Process 節は、その Volume を選ぶ近道として残す。

## 受け入れ条件（案 2。下の 1〜3 は案 1 のときのもので、S2 の受け入れ条件が置き換える）

- A1: 選択なしで出ていた全セクションが Settings パネル（dock のタブ、Window メニューから開く）に出る（`SECTION_PLACE` は全部 'settings'）。
- A2: 何も選んでいないときの Inspector は空で、案内を 1 行出す。
- A3: 値の書き込み、undo、MIDI の learn、検索（keywords）、コマンドパレットの飛び先は今と同じに動く。Inspector の検索で設定が見つかったら Settings を開く。
- A4: design-ref の基準画像と e2e が新しい置き場所に合っている。

## 受け入れ条件（案 1、参考）

1. Hierarchy の一番上に Scene 行がある。選ぶと Inspector にシーンの設定（Post Process の近道、Full pass、Lighting、Shadow、SDF）が出る。
2. アプリ全体の設定（Output、Render、MIDI、Modules、Editor look）は Settings パネル（dock のタブ、Window メニューから開く）に出る。
3. 何も選んでいないときの Inspector は空で、「Hierarchy で選ぶ」旨の案内を 1 行出す。
4. 値の書き込み、undo、MIDI の learn、Inspector の検索（keywords）は今と同じに動く。検索で見つかった設定が Settings 側にあれば、そちらを開く。
5. コマンドパレット（`palette/palette-host.ts`）から設定に飛ぶ経路が壊れない。
6. design-ref の基準画像と e2e が新しい置き場所に合っている。

## 調べた結果（S1、2026-12-21）

パスは `apps/desktop/src/` 起点。「ライブ値」は param として engine に書かれ、シーンのファイルにも project.json にも入らず、undo の対象でもない値（`shared/last-good.ts:68-79` の P402 のコメント: 設定として残るのは `render.resolution` だけで、それ以外の param は Start / リロードでシーンの authored 値か既定値に戻る）。

| セクション | 保存先 | undo | 根拠 |
|---|---|---|---|
| post-volume（Post Process の近道） | シーン（Post Process Volume エンティティ。行は選択・追加の近道だけ） | シーンの undo | `renderer/src/inspector/inspector-model.ts:118-122`（P401 のコメント） |
| fullpass | 保存されない（ライブ値。`param.set` → `ctx.userParams`） | なし | `renderer/src/host/engine-service/params.ts:44-65`、`shared/last-good.ts:68-79` |
| lighting / shadow / sdf | 保存されない（ライブ値。stage-3 を閉じている間は `paramState` に溜まり、開くと反映） | なし | `renderer/src/host/engine-service/params.ts:25-30,56-66`、`shared/last-good.ts:68-79`、`renderer/src/host/engine-service.ts:892-900`（Restart で消える） |
| output（Display / Always on top / Fullscreen / Output window / Start in Play Standalone / A/V offset） | アプリ設定（userData の `output-placement.json`、`play-settings.json`）。シーンのファイルには入らない | なし | `main/placement-ipc.ts:14`、`shared/play-settings.ts:12`、`main/play-settings-ipc.ts` |
| render（Resolution） | last-good の設定（userData、プロジェクトフォルダごと。唯一の「設定」param） | なし | `shared/last-good.ts:65-79` |
| render（Monitor windows / Scene view post・resolution・rate） | engine のメモリ上だけ（`ctx.sceneSettings`、`monitor.setOpen`）。保存なし | なし | `renderer/src/host/engine-service.ts:1221-1225` |
| midi | ブラウザ localStorage（マシンごと。マッピング `render-riff.midi.mapping.v1`、Keyboard device は `rr.*` の prefs）。シーン・project.json には入らない | なし | `renderer/src/midi/midi-input.ts:16`、`renderer/src/midi/keymap-prefs.ts:2-3` |
| modules | project.json の `settings.modules`（読み取り専用の一覧。UI は未実装） | なし（編集不可） | `renderer/src/inspector/ModulesRows.tsx:2-3`、`main/scripts-ipc.ts:226` |
| look（Editor look） | project.json の `settings.look` | プロジェクト設定の保存（シーンの undo ではない） | `shared/project-look.ts:3`、`main/project-look.ts:3` |

結論: 計画の初期案で「Scene」に置いた fullpass / lighting / shadow / sdf は、**シーンのデータではなくライブ値**。「Scene 行に出す」は意味がずれる。S1 では表の値を変えず（初期案のまま）、ユーザーの判断を待つ。選択肢は、(a) そのまま Scene に置く（「シーンを見るときの調整」と割り切る）、(b) Settings に回す、(c) Scene 側に残しつつ「保存されない」旨の注記を付ける。表は 1 か所なので、どれでも差し替えは 1 行で済む。

## タスク分解（案）

| ID | 内容 | 触る範囲 | 依存 | モデル |
|---|---|---|---|---|
| S1 | 設定の保存先を調べる（上の未確定）。セクション定義を「Scene」「Settings」に分ける表を作る（`inspector-model.ts`）。vitest | inspector/inspector-model.ts と test | なし | sonnet |
| S2（案 2） | Settings パネルを新設し全セクションを移す、選択なしの Inspector を空に（A1〜A3）。以下は案 1 の元の文: Settings パネルを新設（dock のタブ、Window メニュー）。表の Settings 側のセクションを Inspector と同じ行の部品で描く。検索と palette の飛び先 | 新規 settings/、dock の登録、palette | S1 | sonnet |
| ~~S3~~ | 取りやめ（案 2）: Hierarchy に Scene 行。選択 `kind: 'scene'`。Inspector は Scene 選択でシーン側のセクション、選択なしで案内 1 行 | hierarchy/、selection/、inspector/Inspector.tsx | S1 | sonnet |
| S4 | e2e と design-ref の基準画像の追従、0013 への追記 | e2e/、design-ref/、docs/decisions/0013 | S2、S3 | sonnet |

S2 と S3 は触る範囲が重ならないので worktree で並列にする。

## 進捗

- 2026-12-21: 計画を書いた。分解の合意待ち。
- 2026-12-21: S1 の調査と、セクション id → 置き場所の表（`inspector-model.ts` の `SECTION_PLACE`）を入れた。fullpass / lighting / shadow / sdf がシーンに保存されない点はユーザー判断待ち。
- 2026-12-21: 案 2 に切り替え（ユーザー）。S3 取りやめ。S2 → S4 の順。
- 2026-12-21: S4: 保存済み dock に Settings タブを足す移行（`panelsToMigrate`）、design-ref の screen-details-empty を案内 1 行に作り直し・screen-settings を追加、0013 に追記。
- 2026-12-21: S4 済み（保存済みレイアウトに Settings タブを足す、design-ref の Settings 画面、0013 追記）。検査 `--since 24715be` pass=21 fail=0。完了。残り: design-ref の Settings 画面はセクションを畳んで撮っている（Screens.tsx の SettingsFolded が共有の inspector の開閉状態を書き換える）。選択なしの Inspector に中身の無い検索欄が残る。
