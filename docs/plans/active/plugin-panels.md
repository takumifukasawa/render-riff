# plugin の UI をパネルに集め、無効なら消す（2026-12-21）

決定: [0042](../../decisions/0042-plugin-ui-in-own-panel.md)。MIDI は別セッション（branch `takumifukasawa/move-midi-settings-to`）が MIDI パネルを作り、このブランチの仕組みに 1 行足す。

## 目的

- iPhone の表示と操作を Source パネル（タイトル `iPhone`）1 つに集め、ヘッダーと Code パネル下の capture bar から外す。
- `project.json` の `settings.modules` で `render-riff/iphone` が無効なら、パネル・ヘッダーのチップ・main の capture utility を止める。

## 受け入れ条件

- ヘッダーに `Source:` チップが無い。`iPhone:` チップはエラー・再接続中・切断（接続後に切れた）のときだけ出て、押すと iPhone パネルが開く。
- Code パネル下の capture bar が無い。Record / Stop rec、経過時間、接続状態と詳細、capture debug を開く操作が iPhone パネルにある。
- `render-riff/iphone` が無効: dock に iPhone パネルが無い。Window > Panels と `panel.show` で開けない。ヘッダーにチップが無い。capture utility が動いていない。保存済み dock は壊れず、有効に戻すと既定のグループにタブが戻る（ユーザーが閉じていたら閉じたまま）。
- パネル id → module の対応表が 1 か所にあり、MIDI パネルは 1 行足すだけで同じ扱いになる。

## タスク

| ID | 内容 | 状態 |
|---|---|---|
| PP1 | main: plugin の状態を `settings.modules` から計算（`packages/scene` の registry + `parseModuleConfig` + `moduleState`）。起動時・プロジェクトを開いたとき・スクリプトが module 設定を読んだときに更新し、editor に送る（channel + preload）。iPhone が無効なら capture host を止め、有効になったら起動する | 済み（`main/module-gate.ts`, `main/modules-ipc.ts`, `capture-ipc.ts` `setEnabled`） |
| PP2 | renderer: module 状態の store。`PANEL_MODULES`（`shared/panels.ts`）。無効な module のパネルを dock から外す / 戻す、`panel.show` と Window > Panels（main の menu）から外す | 済み（`shell/inactive-modules.ts`, `layouts.ts` `withoutPanels` / `PLUGIN_PANELS`, `DockShell` の `hidden`） |
| PP3 | renderer: iPhone パネル（接続状態、Record、debug リンク）、capture bar 削除、ヘッダーの Source チップ削除、iPhone チップを異常時だけにする | 済み |
| PP4 | テスト: vitest（状態計算、チップのモデル、パネル表）、e2e（capture.spec などの追従）、design-ref の更新。decision 0013 に 0042 への参照 | 済み |

## 決定ログ

- 2026-12-21: UI も隠す。ヘッダーより各 plugin のパネルにまとめる。MIDI も同じ（ユーザー）。
- 2026-12-21: main 側も止める・ヘッダーは異常時だけ・Show の既定 dock には入れない（推奨案で進めた。ユーザーの回答待ちの間に着手。違えば戻す）。
- 2026-12-21: project.json を手で書き換えたときの反映は、スクリプトの次の読み込み（Play など）かプロジェクトを開き直したとき。即時反映は F5 の toggle UI で扱う。

## 進捗

- 2026-12-21: decision 0042 と計画を書いた。MIDI セッションに共通ルールを送った。
- 2026-12-21: PP1〜PP3 を実装。`npx vitest run apps/desktop/src packages/scene` は 4921 件通過。保存済み dock は、plugin が無効の間に保存されてもパネルを失わない（有効に戻すと既定のグループに戻る）。
- 2026-12-21: e2e を追従させ、design-ref のヘッダーの基準画像を作り直した（Source / iPhone のチップが消えただけ）。明示的な disconnect で `lastError` を消す（0042 §2）。`harness check --since auto` で落ちた stage3 T315 と timeline の @timing は、単独で回し直すと通った（load average 8〜16）。commit 4e92f4c7。
- 2026-12-21: stage4 の MIDI パネルを取り込み、MIDI も 0042 に揃えた（`PANEL_MODULES`、`midiAlertChip`、`setEnabledMidiInput`）。ユーザーの了承済み。
