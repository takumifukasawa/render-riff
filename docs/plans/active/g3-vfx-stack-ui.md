# G3 VFX スタックの UI — 下書き r1

下書き 2026-12-22（統括の依頼で設計役が作成）。[f4-node-graph.md](f4-node-graph.md) の G3 行、決定 [0043](../../decisions/0043-f4-effect-stacks.md) #11 / #12、G1c / G2a / G2a-2 / G2b の報告から。Q-G31〜Q-G34 は決まっていない。回答後に 0043 へ追記し、受け入れ条件とタスクを確定する。

略記: `R` = `apps/desktop/src/renderer/src/`、`S` = `apps/desktop/src/shared/`、`V` = `packages/vfx/src/`。

## 目的

エフェクトファイル（`vfx/<name>.vfx.json`）のスタックを、人がファイルを開かずにエディターの画面で編集できるようにする。対象は emitter / initialize / update / render の module の一覧、オン / オフ、追加・削除・並べ替え、param の値・bind・式、カスタム module のコード。編集はすべて AI と同じ `vfx.apply` の ops を通し、UI だけの経路を作らない。試用後にノードのキャンバス（G6）が要るかを判断する材料にもなる。

## コードで確かめた前提

- **エフェクトの文書は出力ウィンドウにある**: `R/stage3/vfx/vfx-docs.ts:74`（`VfxDocs`）、`:280`（`applyVfxOps`）、`:318`（`undoVfxDoc`。API は無い）。redo の関数は無い（doc-ops の `redoDoc` は `packages/doc-ops/src/doc-history.ts:257` にある）。文書が変わると `self.rev++` するが、通知の口は無い。
- **エディターから出力への要求の型は既にある**: Render Graph パネルが `getEngineClient().request('graph.describe', {})`（`R/render-graph-view/page.ts:13`）で出力の `endpoint.handle`（`R/host/engine-service.ts:849`、型は `R/host/protocol.ts:300`）を呼ぶ。出力からの通知は `endpoint.emit`（`engine-service.ts:414` など、型は `protocol.ts:658` の並び）。
- **op は set / insert / remove の 3 つ**（`packages/doc-ops/src/doc-ops.ts:24`）。move は無い。path の文字列は module の id（`S/api/methods-vfx.ts:16`）。
- **スタックの要素にオン / オフの欄が無い**: `EffectModule` は `{id, module, params?}` だけ（`V/schema.ts:71`）。G3 で `enabled` を足す必要がある（G3-0）。
- **param の値は 2 層**: ファイルの値は全エンティティ共通の既定値。エンティティごとの live 値は registry の `vfx.<entity id>.<module id>.<param>`（`V/lane-params.ts:27` / `:59`）で、MIDI・timeline・HUD が書く。プロジェクトには保存されない（アプリのセッション内だけ、`S/preload-api.ts:140`）。ファイルの既定値を変えると、その param の live 値は全エンティティで新しい既定値に戻る（`packages/params/src/param-set.ts:277` の `reschemaParamSet`）。codegen の param と bind / 式の param は live 値を持たない。
- **1 回の apply は「ファイルの書き込み + そのエフェクトを走らせる全レーンの作り直し」**（`vfx-docs.ts:257` の `writeAndRebuild`）。G-S2 の計測（0043）: 編集から差し替えまで 4096 粒子で 24.9 ms、1M 粒子で 80.9 ms。メインスレッドは要求 0.6 ms + 差し替えのフレーム 0.9 ms。
- **module のコードは関数 `vfxModule.<name>` として Code パネルで開ける**（`R/editor/functions/app-functions.ts:102`）。パネルから関数を開く型は `R/render-graph-view/RenderGraphPanel.tsx:42`（`openFunction`）。新しい module ファイルを作る UI は無い（G2a-2 の報告）。
- **Inspector の Particles セクションは lane の読み取り表示だけ**（`R/inspector/EntityRows.tsx:1353`）。
- **パネルごとのキーの型**: `scope: 'timeline'`（`R/commands/keymap.ts:40`、`:65`）と focus の判定（`R/timeline/commands-panel.ts:25` / `:37`）。
- 組み込みエフェクトは `vfx.get` がプロジェクトへコピーしてから返す（`methods-vfx.ts` の `vfx.get`、Q-G1 (a)）。`vfx.create` の `from` は組み込みだけ（`R/api/output/vfx.ts:140`）。

## 受け入れ条件（Q の回答で確定する）

- vitest: UI の 1 操作（オン / オフ、追加、削除、並べ替え、param の確定、モードの切り替え）が ops 1 つを作り、undo 1 回で元の文書に戻る。エラー文字列から module / param / 式の列を取り出せる。`enabled: false` の module は呼び出しが生成 WGSL から消え、他の param の slot は動かない。
- e2e（`vfx-stack-ui.spec.ts`、`E2E_ONLY_SPECS=1 bash apps/desktop/e2e/run-check.sh` で単独）: パネルで module の追加・並べ替え・param の変更をすると出力のレーンの revision が上がり、描画が変わる。Mod+Z で戻る。壊れた式は param の行にエラーが出て、出力は前の見た目のまま。
- AI が `vfx.apply` で行った編集がパネルに 1 秒以内に出て、パネルの Mod+Z で戻せる（履歴は 1 本）。
- 数値のドラッグ中にレーンを作り直さない（ドラッグ中の revision が変わらない）。
- パネルを閉じている間は、エディターが VFX の通知を購読しない。

## UI の置き場（Q-G31）

推奨は「スタックは専用パネル、Inspector はエンティティの分だけ」。

- **VFX パネル**（id `vfx-stack`、タイトル「VFX」）: エフェクトファイル 1 つを編集する。登録は `S/panels.ts:34` と `R/shell/app-panels.tsx:53`。右の列の Inspector と同じタブグループに置く（幅 280 px から使える 1 列の作り）。
- **Inspector の Particles セクション**: Lane の読み取り表示を「Effect」の Select（`vfx.list` の名前、シーンの `particles.lane` を書く）に変え、右に「Edit」ボタンを置く。押すと `panel.show {id: 'vfx-stack'}` でそのエフェクトを開く。エンティティごとの live 値はここに残す（下の「エンティティごとの値とエフェクトファイル」）。
- パネルが表示するエフェクト: particles エンティティを選ぶとそのエフェクトに切り替わる。他の物を選んだときは最後のエフェクトのまま。ヘッダーの Select で直接選べる。
- 理由: エフェクトファイルは複数のエンティティが共有する。Inspector は「選択した物が持つ値」を編集する場所で、そこに共有ファイルの編集を置くと、1 つのエンティティを直したつもりで全部が変わる。4 ステージ分の一覧は Inspector の 1 セクションには長い。

```
(a) 専用パネル + Inspector は入口（推奨）        (b) Inspector の中に全部
┌ VFX ──────────────────────────┐              ┌ Inspector ───────────────┐
│ [pointcloud ▾] ⧉3 entities  ⋯ │              │ ▾ Transform              │
│ ▾ Emitter                     │              │ ▾ Particles              │
│   SpawnRate                   │              │   Effect [pointcloud ▾]  │
│ ▾ Initialize              [+] │              │   ▾ Emitter              │
│ ● ⠿ PositionFromDepth         │              │     SpawnRate            │
│ ● ⠿ ColorFromCapture          │              │   ▾ Initialize       [+] │
│ ▾ Update                  [+] │              │   ● ⠿ PositionFromDepth  │
│ ● ⠿ Drag            ← 選択中  │              │   ▾ Update           [+] │
│     Coefficient [  1.50 ] [#] │              │   ● ⠿ Drag               │
│ ○ ⠿ Turbulence     （オフ）   │              │       Coefficient [1.50] │
│ ● ⠿ curl.glsl          [Code] │              │ ▾ Mesh ...               │
│ ▾ Render                      │              └──────────────────────────┘
│   OutputQuad                  │
│ ───────────────────────────── │
│ ⚠ update.curl:12: unknown ... │
└───────────────────────────────┘
```

## ステージごとのレイアウト

- **ヘッダー**: エフェクトの Select、共有の数のチップ（「3 entities」。押すとエンティティ名の Menu、選ぶと Hierarchy で選択）、`⋯` の Menu（Duplicate as…、Open file、Undo / Redo）。
- **ステージ**: kit の `Section` を 4 つ（Emitter / Initialize / Update / Render）。見出しの右に `[+]`（`IconButton`）。押すと `Combobox` が開き、`vfx.blocks` のそのステージの module と、プロジェクトの `vfx/*.glsl`、「New custom module…」を型で絞り込める。
- **emitter と render は 1 つだけ**なので、オン / オフ・並べ替え・削除を出さず、module 名を Select にして入れ替える。initialize の先頭（位置の module）は並べ替えと削除ができず、入れ替えだけできる。
- **module の行**（kit の `ListBox` / `ListRow`、高さ 18 px）: 固定幅の列を左から「オン / オフ（`Toggle`）| つかみ（⠿）| module 名 | エラーの印 | 行の Menu（Move up / Move down / Duplicate / Remove）」。オフの行は文字を `text.inert` にするだけで、高さも列も変えない（[layout.md](../../design/guidelines/layout.md)「状態で箱の大きさを変えない」）。id は module 名と違うときだけ `title` に出す。
- **param の行**: 選択した module の下に開く（複数を開いたままにできる。Section と同じ矢印）。`FieldRow` でラベル | 値 | モードのボタン。値の欄は型で選ぶ: float / int は `NumberField`（単位は欄の後ろ、min / max は `vfx.blocks` から）、vecN は `VectorField`、bool は `Toggle`、enum は `Select`。doc は `title`。reads / writes は module 行の `title` に 1 行で出す。
- **値 / bind / 式のモード（Q-G32）**: 行の右端の固定幅のボタン（`#` 値、`⇄` bind、`ƒ` 式）が Menu を開く。bind は `Select`（`vfx.blocks` の `binds`）、式は `TextField`（等幅）に変わる。欄の箱の大きさはモードで変えない。ボタンを出すのは initialize / update の float / int の param だけ（G2b の対象）。`NumberField` の中の計算式（入力中の ƒ、結果は数値になる）とは別の物なので、欄の中の ƒ ではなく行の右のボタンで区別する。
- **カスタム module（Q-G34）**: 行の右に「Code」ボタン。押すと Code パネルで `vfxModule.<name>` を開く（`openFunction` と同じ 2 行）。param は宣言（先頭コメントの JSON）から組み込みと同じ行になる。「New custom module…」は名前を聞いて `vfx/<name>.glsl` を既定の本文（`packages/features/src/slots.ts:50`）で作り、スタックに 1 op で入れる。

```
param の行（Q-G32 (a)、推奨）
 Coefficient  [      1.50 ] [#]     値
 Size         [ age01    ▾] [⇄]     bind
 Size         [ 1.0 - particle.age01 * 0.5 ] [ƒ]   式
```

## エラーの見せ方

エラーは `vfx.apply` / `vfx.check` の `errors: string[]` で届く。形は 4 つある: `<stage>.<module id>.<param>:<列>: …`（式、G2b）、module id を含む検証のエラー（G0b）、`<file>.glsl:<行>: …`（module ファイル、G2a）、`lane <id>: …`（作り直しの失敗）。

- 純粋な関数 `locateVfxError(text, doc)` が `{stage?, moduleId?, param?, column?, file?, line?, message}` を返す。取り出せない物はパネル全体のエラーにする。
- **module**: 行のエラーの列に赤い点。`title` と `aria-describedby` に文。閉じたステージには見出しに点を出す。
- **param**: 欄を invalid の見た目（`aria-invalid`）にする。行の高さは変えない。
- **式の列**: エラーを選ぶと式の欄に focus し、`setSelectionRange(列, 列 + 1)` でその文字を選択する。
- **module ファイル**: 「Code」ボタンに点。押すと Code パネルの診断（G2a-2 で既に行に下線が出る）へ行く。
- **下端の 1 行の帯**（高さ固定、`role="status"`）: 選択中のエラー、無ければ最初のエラーと件数。押すと該当の行へスクロールする。作り方は `R/editor/ErrorStrip.tsx` に合わせる。
- `stage: validate`（何も変わっていない）: 欄は入力した文字を保ったまま invalid にし、文書の値には戻さない。Esc で文書の値に戻る。`stage: build`（ファイルは変わり、出力は前の見た目）: 帯に「出力は前のバージョンのまま」と Undo のボタンを出す。
- ファイルが検証に通らない（`status: bad`）: 一覧を出さず、`problems` と「Open file」だけを出す。編集はできない。

## 編集の流れと undo

- **文書と履歴の置き場（未決だった点の決定）: 出力ウィンドウのまま動かさない。** `vfx.undo` / `vfx.redo {name}` を API に足し、エディターは読み取り専用の写しを持つ。
  - 理由 1: apply の答えはレーンの revision を待つ（G1c）。文書をエディターへ移すと、検証（module のコンパイルを含む、G2a / G2b）・ファイルの監視・作り直しの待ちを窓をまたいで作り直すことになる。G1c〜G2b の 4 タスクの配線が対象になる。
  - 理由 2: 履歴が 1 本になる。AI の編集を人が Mod+Z で戻せて、AI も `vfx.undo` で戻せる。エディターに置くと AI の apply もエディター経由に変える必要がある。
  - 理由 3: UI に要るのは `vfx.get` の結果と変更の通知だけで、エディター側は小さい。
  - 費用: 編集 1 回ごとに窓をまたぐ要求が 1 往復ある。Render Graph パネルが 2 Hz で使っている経路と同じ。
- **経路**: エディターの store → `getEngineClient().request('vfx.call', {method, params})` → 出力が `R/api/output/vfx.ts` の同じ関数（`vfxApply` など）を呼ぶ。API のカタログと実装を共有し、UI 専用の op は作らない。出力は文書が変わるたびに `vfx.changed {name, rev}` を emit し、エディターは `vfx.get` で写しを取り直す。
- **1 操作 = 1 op = undo 1 step**（label は操作名）:

| 操作 | op |
|---|---|
| オン / オフ | `set [stage, id, 'enabled']` |
| 追加 | `insert [stage]`（`index`、value は `{id, module}`。id は module 名から重ならない名前を作る） |
| 削除 | `remove [stage, id]` |
| 並べ替え | `set [stage]`（並べ替えた配列。move の op が無く、remove + insert は 2 op になるため） |
| param の確定、モードの切り替え | `set [stage, id, 'params', name]`（数値 / `{bind}` / `{expr}`） |
| emitter / render の入れ替え | `set [stage, 0]` |

- 数値のドラッグは離したときに 1 op。途中は下の「プレビューの費用」のとおり文書に触れない。式と数値の文字入力は Enter か blur で 1 op。
- apply は store が 1 本ずつ順に送る。答えを待つ間、欄は入力した値を保つ（`R/inspector/held-value.ts` と同じ考え方）。
- undo / redo はエフェクトファイルごとの履歴で、シーンと timeline の履歴とは別（timeline と同じ扱い）。`vfx.create` と組み込みのコピーは undo できない（G1c のまま）。

## エンティティごとの値とエフェクトファイル（Q-G33）

- パネルが編集するのは常にファイルの値で、全エンティティに効く。ヘッダーのチップが共有の数を常に出す。2 つ以上で共有しているときはチップを `onStyle` の塗りにする（色だけにせず数字も出す）。
- エンティティごとの live 値（MIDI / timeline / HUD が書く、保存されない値）は Inspector の Particles セクションに既存の `ParamRow` で出す。パネルには出さない。
- パネルの param の行は、選択中のエンティティの live 値がファイルの値と違うときに、値の欄の左の固定幅の列へ小さい点を出す（`title`: 「live: 2.30」）。行の Menu の「Write live value to file」がその値を 1 op で書く。
- 1 つのエンティティだけを変えたいときは `⋯` → 「Duplicate as…」でエフェクトを複製し、選択中のエンティティの `particles.lane` を新しい名前にする（`vfx.create` の `from` をプロジェクトのエフェクトにも広げる。G3-1）。
- エンティティごとの上書きをシーンに保存する機能は G3 に入れない（落選案）。

## プレビューの費用

- 構造の編集（追加・削除・並べ替え・オン / オフ・モード・式・codegen の param）は確定時に 1 回 apply する。作り直しは非同期で、出力のフレームは止まらない（G-S2）。作り直しは latest wins（G1a）。
- **live param の数値のドラッグ中は作り直さない**: そのエフェクトを走らせる全レーンの `vfx.<lane>.<module>.<param>` へ `param.set`（`R/host/protocol.ts:95`、uniform の書き込みだけ）を送る。離したときに `vfx.apply` を 1 回送る。既定値が変わるので live 値は新しい値に揃う。Esc はドラッグ前の live 値を送り直す。codegen の param は live 値が無いので、ドラッグ中は欄の数字だけが変わり、離したときに描画が変わる。
- 式の入力中は 150 ms の debounce で `vfx.check`（出力に触れない dry run）を送り、エラーだけを先に出す。apply は Enter / blur。
- パネルが表示されているときだけ `vfx.changed` を購読する（`R/render-graph-view/store.ts:157` の `connectRenderGraph` と同じ）。定期的な問い合わせはしない。

## キーボード

パネルに focus があり、文字の欄の中でないときだけ効く（`scope: 'vfx'` を `R/commands/keymap.ts:40` に足し、シーンの行より前に置く）。すべてポインタでもできる（[principles.md](../../design/guidelines/principles.md) 3）。

| キー | 動き | ポインタでの同じ操作 |
|---|---|---|
| ↑ / ↓ | module の行を移る（ステージをまたぐ） | クリック |
| → / ← | param を開く / 閉じる | 矢印 |
| Alt+↑ / Alt+↓ | 同じステージの中で並べ替え | つかみをドラッグ、Menu の Move up / down |
| Space | オン / オフ | Toggle |
| Delete / Backspace | 削除（undo できる） | Menu の Remove |
| Mod+D | 複製 | Menu の Duplicate |
| Mod+Z / Mod+Shift+Z | `vfx.undo` / `vfx.redo` | `⋯` の Menu |
| Enter | 選択中の module の最初の param へ | クリック |
| Esc | 入力・ドラッグの取り消し | — |

数値の欄の修飾キーは vernia-ui のまま（[keys.md](../../design/guidelines/keys.md)）。コマンドは `vfx.undo` / `vfx.redo` / `vfx.moveUp` / `vfx.moveDown` / `vfx.remove` / `vfx.duplicate` / `vfx.toggleEnabled` をパレットにも出す。

## アクセシビリティ

- ステージごとの一覧は `role="listbox"`（kit の `ListBox`）で、focus は一覧に 1 つ（roving tabindex）。Tab はステージの見出し → 一覧 → 開いた param の欄の順。
- アイコンだけのボタン（`[+]`、モード、Code、`⋯`）は `aria-label` と `title` を持つ。オン / オフは `aria-label="Enable <module>"` の switch。
- エラーは色だけにしない: 点 + `aria-invalid` + `aria-describedby`、帯は `role="status"`（`aria-live="polite"`）。
- 並べ替えはドラッグ無しでできる（Alt+↑↓ と Menu）。動かした後に帯へ「Drag moved to 2 of 4」を出す。
- 部品は kit（中身は vernia-ui）だけを使い（決定 0017）、高さ 18 px・Geist 11 px・トークンは [render-riff.md](../../design/render-riff.md) のまま。赤はエラーだけに使う。

## 落選案

- **文書をエディターへ移す**: 上の「編集の流れ」の理由 1・2。UI が出力の文書を使えるので、移す利点（窓をまたがない）より作り直しの量が大きい。
- **UI 専用の高水準の op（`vfx.addModule` など）**: AI と人の経路が分かれ、片方だけのバグが出る。op を作る純粋な関数（G3-2）で足りる。
- **ドラッグの各移動で apply**: 1M 粒子で 1 回 80.9 ms の作り直しが 60 Hz で積まれ、ファイルも毎回書く。
- **ドラッグを doc-history の replace トランザクションにする**（timeline の `EditTarget` と同じ）: 文書が出力にあり、移動ごとに窓をまたぐ。live 値でのプレビューなら文書に触れずに済む。
- **オフ = スタックから外して UI が覚える**: ファイルに残らず、AI から見えない。`enabled` を schema に足す。
- **パネルの中に 2 つ目のコードエディター**: Q-G34 (b)。診断・apply・名前変更の配線が Code パネルと二重になる。
- **エンティティごとの param の上書きをシーンに保存**: schema とレーンの初期化が変わる。エフェクトの複製で代わりになる。

## 未決（ユーザーへの質問）

- **Q-G31 スタックの UI の置き場**: (a) 専用の VFX パネル + Inspector は Effect の選択と「Edit」と live 値 / (b) Inspector の Particles セクションに全部 / (c) 両方に同じ一覧。推奨 (a)。図は「UI の置き場」。
- **Q-G32 param の値 / bind / 式の切り替え**: (a) 行の右端の固定幅のボタン + Menu / (b) 行ごとに 3 つの Segmented を常に出す / (c) 数値の欄に `=` を打つと式になる。推奨 (a)。(b) は 280 px の幅で値の欄が 3 割狭くなる。(c) は `NumberField` の計算式の入力と見分けられず、画面に手がかりが無い。
- **Q-G33 パネルでの live 値の扱い**: (a) パネルはファイルの値だけ、live 値と違う行に点と「Write live value to file」/ (b) 行に「ファイルの値 | 選択中のエンティティの live 値」の 2 欄 / (c) 選択中のエンティティがあるときは live 値を編集し、ファイルへは明示のボタンで書く。推奨 (a)。(b) は欄が半分の幅になる。(c) は同じ欄の書き先が選択で変わる。
- **Q-G34 カスタム module のコード**: (a) 「Code」ボタンで Code パネルの `vfxModule.<name>` を開く / (b) VFX パネルの中にコードのタブ / (c) module の行の下に数行の読み取り専用のプレビュー + (a)。推奨 (a)。

```
Q-G33 (a) 推奨                       (b)                               (c)
 Coefficient • [ 1.50 ] [#]     Coefficient [1.50]|[2.30] [#]     Coefficient [ 2.30 ] [#] [↧file]
 （• = live が違う。title に値）  （左: file、右: live）              （選択中は live を編集）
```

## タスク（Q の回答後に確定。入口は 2026-12-22 に確認）

| ID | 内容 | 受け入れ条件 | 入口 | 依存 |
|---|---|---|---|---|
| G3-0 | schema に `enabled?: boolean`（既定 true）。オフの module は呼び出しを出さず、slot と live param は保つ。オフの module が書く `local.*` を後ろが読むと module id つきのエラー。emitter / render / initialize の先頭はオフにできない。`vfx.blocks` の規則に追加 | vitest: 上の受け入れ条件の `enabled` の行、4 つの組み込みの生成 WGSL が変わらない | `V/schema.ts:71`（EffectModule）/ `:504`（validateEffect）/ `:560`（resolveEffect）、`V/codegen.ts:147`（blockArgs）/ `:158`（callCustom）、`V/effect-api.ts:193`（vfxBlocksInfo） | なし |
| G3-1 | 出力側: `redoVfxDoc`、API `vfx.undo` / `vfx.redo`、`vfx.get` に `canRedo`、`vfx.create` の `from` をプロジェクトのエフェクトにも。エンジンの要求 `vfx.call` と通知 `vfx.changed`（文書の変更の購読口を `VfxDocs` に足す） | vitest: undo → redo で同じ文書、redo 後の作り直し、通知が rev ごとに 1 回。e2e `vfx-api.spec.ts` に undo / redo を 1 ケース | `R/stage3/vfx/vfx-docs.ts:318`（undoVfxDoc）/ `:333`（createVfxDoc）、`R/api/output/vfx.ts:145`（registerOutputVfxHandlers）、`S/api/methods-vfx.ts:113`、`R/host/protocol.ts:300` / `:658`、`R/host/engine-service.ts:849` | なし |
| G3-2 | エディターの純粋な model（新規 `R/vfx-stack/model.ts`）: 文書 + `vfx.blocks` → ステージ・行・param の表示データ、操作ごとの op を作る関数、`locateVfxError`、重ならない id | vitest: 1 操作 = 1 op、doc-ops で適用して undo で戻る、エラー 4 形の取り出し | `packages/doc-ops/src/doc-ops.ts:24`、`V/effect-api.ts:117`（VfxParamInfo）/ `:130`（VfxModuleInfo）、`V/param-expr.ts:46`（PARAM_BINDS） | `enabled` の名前だけ G3-0 と合わせる |
| G3-3 | エディターの store（新規 `R/vfx-stack/store.ts` / `page.ts`）: 写しの取得、`vfx.changed` の購読（表示中だけ）、apply の直列化と保持、ドラッグ中の `param.set` と取り消し、式の debounce の `vfx.check` | vitest: ドラッグ中に apply を送らない・離して 1 回、Esc で live 値が戻る、非表示で購読しない | `R/render-graph-view/store.ts:67` / `:157`、`R/render-graph-view/page.ts:13`、`R/inspector/held-value.ts:27`、`R/host/protocol.ts:95` | G3-1、G3-2 |
| G3-4 | パネルの UI（新規 `R/vfx-stack/VfxStackPanel.tsx` と行の部品）: ヘッダー、ステージ、module の行、param の行とモード、追加の Combobox、エラーの印と帯、つかみのドラッグ。パネルの登録と既定のレイアウト | RTL の vitest: 行の操作が store の関数を 1 回呼ぶ、オフ / エラー / モードで行の高さが同じ、aria の属性 | `S/panels.ts:34`、`R/shell/app-panels.tsx:53`、`R/shell/layouts.ts:203`、`R/kit/index.ts`、`R/editor/ErrorStrip.tsx` | G3-2、G3-3、Q-G31 / Q-G32 / Q-G33 |
| G3-5 | コマンドとキー: `vfx.undo` / `redo` / `moveUp` / `moveDown` / `remove` / `duplicate` / `toggleEnabled`、`scope: 'vfx'`、focus の判定 | vitest: keymap の表、focus の外では無効でシーンの undo が効く、文字の欄の中では無効 | `R/commands/keymap.ts:40` / `:65`、`R/timeline/commands-panel.ts:25` / `:37`、`R/timeline/commands.ts:626` | G3-3 |
| G3-6 | Inspector と module ファイル: Particles セクションの Effect の Select と「Edit」、「Code」で関数を開く、「New custom module…」のファイル作成、「Duplicate as…」 | vitest: Select がシーンの op を 1 つ作る、新しい module ファイルが関数の一覧に出る | `R/inspector/EntityRows.tsx:1353`、`R/render-graph-view/RenderGraphPanel.tsx:42`、`R/editor/functions/app-functions.ts:102`、`packages/features/src/slots.ts:50` | G3-3、Q-G34 |
| G3-7 | e2e `vfx-stack-ui.spec.ts`、`apps/desktop/e2e/areas.json`（`:411` の並び）、docs（architecture.md、0043 の追記、f4-node-graph.md の G3 行） | 上の受け入れ条件の e2e。`harness check --task G3-7` | `apps/desktop/e2e/vfx-api.spec.ts`、`apps/desktop/e2e/inspector.spec.ts` | G3-4、G3-5、G3-6 |

### 並列の波

| 波 | タスク | 触る場所が重ならない理由 |
|---|---|---|
| 1 | G3-0、G3-1、G3-2 | `packages/vfx` / 出力側と API / エディターの新規フォルダ。G3-1 は `vfx-docs.ts`、G3-0 は触らない |
| 2 | G3-3 | 単独（G3-4〜6 が全部これを使う） |
| 3 | G3-4、G3-5、G3-6 | パネルの新規ファイルと登録 / keymap とコマンド / Inspector と functions |
| 4 | G3-7 | e2e と docs |

## 決定ログ

- 2026-12-22: 下書き r1。文書と履歴は出力ウィンドウのままにし、`vfx.undo` / `vfx.redo` を足す（「編集の流れと undo」）。スタックの要素に `enabled` が無いことを確認し G3-0 にした。並べ替えは `set [stage]` の 1 op。数値のドラッグは live param でプレビューし、離したときに 1 op。
