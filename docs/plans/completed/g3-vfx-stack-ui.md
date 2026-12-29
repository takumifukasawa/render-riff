# G3 VFX スタックの UI

状態: 済み（G3-0〜G3-8、2026-12-22）。下書き 2026-12-22（統括の依頼で設計役が作成）。[f4-node-graph.md](../active/f4-node-graph.md) の G3 行、決定 [0043](../../decisions/0043-f4-effect-stacks.md) #11 / #12、G1c / G2a / G2a-2 / G2b の報告から。Q-G31〜Q-G34 は 2026-12-22 にユーザーが決めた（全部 (a)。決定ログの末尾）。結果は 0043「G3 result」、境界は `docs/architecture.md` の「VFX stack panel」。

r2 (Fable review、2026-12-22): 入口の file:line を全部コードと照らした（行は合っていた）。コードと違った記述を直した: vecN の param は無い、`params` の無い module には `set [.., 'params', name]` が通らない、live 値はエディターに届いていない、`vfx.blocks` はカスタム module の param を返さない、既定のレイアウトの入口。足した物: 出力側の apply の直列化と undo の失敗時の巻き戻し、出力ウィンドウが無い / 読み直されたときの動き、作り直しの失敗を `vfx.get` で返す、ドラッグのプレビューを出力側の `vfx.preview` にする、並べ替えを remove + insert にする、`enabled` と kills / trails の規則。質問は Q-G34（コードの置き場）を下書きで決め、live 値の上書きの規則に入れ替えた。タスクは G3-1 と G3-4 を分け、live 値を G3-7 にした。

略記: `R` = `apps/desktop/src/renderer/src/`、`S` = `apps/desktop/src/shared/`、`V` = `packages/vfx/src/`。

## 目的

エフェクトファイル（`vfx/<name>.vfx.json`）のスタックを、人がファイルを開かずにエディターの画面で編集できるようにする。対象は emitter / initialize / update / render の module の一覧、オン / オフ、追加・削除・並べ替え、param の値・bind・式、カスタム module のコード。編集はすべて AI と同じ `vfx.apply` の ops を通し、UI だけの経路を作らない。試用後にノードのキャンバス（G6）が要るかを判断する材料にもなる。

## コードで確かめた前提

- **エフェクトの文書は出力ウィンドウにある**: `R/stage3/vfx/vfx-docs.ts:74`（`VfxDocs`）、`:280`（`applyVfxOps`）、`:318`（`undoVfxDoc`。API は無い）。redo の関数は無い（doc-ops の `redoDoc` は `packages/doc-ops/src/doc-history.ts:257`）。文書が変わると `self.rev++` するが通知の口は無い。履歴はメモリだけにあり、出力ウィンドウを閉じるか読み直すと消える（ファイルは apply のたびに書くので残る）。出力が無い間、`vfx.*` は `noOutput` を返す（`R/api/output/vfx.ts:38`、`docs/architecture.md` の Routing）。
- **apply は直列になっていない**: `applyVfxOps` は検査（`:287`）と履歴への適用（`:311`）の間に `await`（module のコンパイル、`:298`）がある。UI と AI の apply が重なると、後から書くファイルの文字列（`r.text`）に先の編集が入らず、履歴とファイルがずれる。`undoVfxDoc` は履歴を戻した後で検査に落ちると throw する（`:323-325`）ので、履歴だけが戻った状態が残る。
- **エディターから出力への要求の型は既にある**: Render Graph パネルが `getEngineClient().request('graph.describe', {})`（`R/render-graph-view/page.ts:13`）で出力の `endpoint.handle`（`R/host/engine-service.ts:849`、型は `R/host/protocol.ts:300`）を呼ぶ。通知は `endpoint.emit`（`engine-service.ts:414` など、型は `protocol.ts:658` の並び）で、つながっている全部の port に届く（`R/host/transport.ts:377`）。文書が出力に 1 つなので、エディター側の表示が複数あっても同じ写しになる。
- **op は set / insert / remove の 3 つ**（`packages/doc-ops/src/doc-ops.ts:24`）。move は無い。path の文字列は module の id（`S/api/methods-vfx.ts:16`）。途中の key は作られない: `params` を持たない module に `set [stage, id, 'params', name]` を送ると `no key "params"` で拒否される（`doc-ops.ts:71` の `resolveSegment`）。1 回の `vfx.apply` の ops は何個でも undo 1 step（`vfx-docs.ts:276`）。
- **スタックの要素にオン / オフの欄が無い**: `EffectModule` は `{id, module, params?}` だけ（`V/schema.ts:71`）。slot は `resolveModule` が param ごとに順に振る（`schema.ts:318`）。update には kills の module がちょうど 1 つ、trails の module には組の規則がある（`schema.ts:465` の `stackErrors`）。
- **param の型は float / int / bool / enum だけ**（`V/blocks.ts:82`）。カスタム module の vecN の param は成分ごとの float（`<name>.x` など）に展開される（`V/custom-module.ts:123`）。カスタム module を置けるのは initialize / update だけ（`custom-module.ts:154`）。
- **`vfx.blocks` は組み込みの module だけを返す**（`V/effect-api.ts:193`）。カスタム module の宣言（param・reads / writes）は出力の `VfxDoc.modules`（`vfx-docs.ts:71`）にあり、`vfx.get` は返さない。`vfx.get` が `problems` を返すのは `status: bad` のときだけで（`R/api/output/vfx.ts:105`）、作り直しの失敗（`stage: build`）は apply の答えにしか無い。
- **param の値は 2 層**: ファイルの値は全エンティティ共通の既定値。エンティティごとの live 値は registry の `vfx.<entity id>.<module id>.<param>`（`V/lane-params.ts:27` / `:59`）で、MIDI・timeline が書く。保存されない（`S/preload-api.ts:140`）。ファイルの既定値を変えると、その param の live 値だけが全エンティティで新しい既定値になり、他の param の live 値は残る（`packages/params/src/param-set.ts:277` の `reschemaParamSet`、G1a の統括の決定）。timeline が握っている param は hold の base が新しい既定値になる（`:296`）。codegen の param と bind / 式の param は live 値を持たない（`lane-params.ts:79`）。
- **live 値はエディターに届いていない**: `hud.tick` の `params` はレーンの Throttle など HUD の分だけ（`R/stage3/stage3-runtime.ts:439`、`protocol.ts:484`）。`param.set` は id を `userParams` に入れ、stage-3 のビューが閉じていると警告を出して捨てる（`R/host/engine-service/params.ts:49`）。
- **1 回の apply は「ファイルの書き込み + そのエフェクトを走らせる全レーンの作り直し」**（`vfx-docs.ts:257` の `writeAndRebuild`）。計測（0043、f4-node-graph.md の G1a）: 編集から差し替えまで 4096 粒子で 24.9 ms、1M 粒子で 80.9 ms、lit（Voxels）の 1M で 190 ms。メインスレッドは要求 0.6 ms + 差し替えのフレーム 0.9 ms。答えはレーンの差し替えを最長 5 秒待つ（`R/stage3/vfx/active-layer.ts:127`）。
- **module のコードは関数 `vfxModule.<name>` として Code パネルで開ける**（`R/editor/functions/app-functions.ts:102`）。パネルから関数を開く型は `R/render-graph-view/RenderGraphPanel.tsx:42`（`openFunction`）。新しい module ファイルを作る UI は無い。
- **Inspector の Particles セクションは lane の読み取り表示（`Readout`）だけ**（`R/inspector/EntityRows.tsx:1353`）。
- **パネルごとのキーの型**: `scope: 'timeline'`（`R/commands/keymap.ts:40`、`:65`）と focus の判定（`R/timeline/commands-panel.ts:25` / `:37`）。シーンのコマンドは Timeline パネルの中で無効になる（`R/hierarchy/scene-edit-commands.ts:84` / `:102` / `:169`）。
- **既定のレイアウト**: Production の右の列は `[inspector, settings, midi]`、幅 360 px（`R/shell/layouts.ts:57`）。保存済みのレイアウトに後から足すパネルは `MIGRATED_PANELS`（`layouts.ts:129`）。`CENTRE_PANELS`（`:203`）は中央のタブ用。
- 組み込みエフェクトは `vfx.get` がプロジェクトへコピーしてから返す（`vfx-docs.ts:158`、Q-G1 (a)）。`vfx.create` の `from` は組み込みだけ（`R/api/output/vfx.ts:140`）。

## 受け入れ条件（2026-12-22 に確定）

- vitest: UI の 1 操作（オン / オフ、追加、削除、並べ替え、param の確定、モードの切り替え）が `vfx.apply` 1 回を作り、undo 1 回で元の文書に戻る。エラー文字列から module / param / 式の列を取り出せる。`enabled: false` の module は呼び出しが生成 WGSL から消え、他の param の slot は動かない。重なった 2 つの apply の後で、ファイルの文字列と文書が同じになる。
- e2e（`vfx-stack-ui.spec.ts`、`E2E_ONLY_SPECS=1 bash apps/desktop/e2e/run-check.sh` で単独）: パネルで module の追加・並べ替え・param の変更をすると出力のレーンの revision が上がり、描画が変わる。Mod+Z で戻る。壊れた式は param の行にエラーが出て、出力は前の見た目のまま。
- AI が `vfx.apply` で行った編集がパネルに 1 秒以内に出て、パネルの Mod+Z で戻せる（履歴は 1 本）。
- 数値のドラッグ中にレーンを作り直さない（ドラッグ中の revision が変わらない）。Esc の後、全レーンの live 値がドラッグ前と同じになる。
- パネルを閉じている間は、エディターが VFX の通知を購読せず、要求も送らない。
- 出力ウィンドウが無いとき、パネルは一覧の代わりに理由と「Start output」を出す。出力が戻ると写しを取り直す。

## UI の置き場（Q-G31）

推奨は「スタックは専用パネル、Inspector はエンティティの分だけ」。

- **VFX パネル**（id `vfx-stack`、タイトル「VFX」）: エフェクトファイル 1 つを編集する。登録は `S/panels.ts:7`（`PANEL_IDS`）/ `:34` と `R/shell/app-panels.tsx:53`。Production の右の列（`layouts.ts:57`）に Inspector のタブとして足し、既定で前に出すのは Inspector のままにする。保存済みのレイアウトには `MIGRATED_PANELS` で足す。幅 280 px から使える 1 列の作りにする。
- **Inspector の Particles セクション**: Lane の `Readout` を「Effect」の Select（`vfx.list` の名前、シーンの `particles.lane` を書く。出力が無い間は今の `Readout`）に変え、右に `IconButton`（label「Edit effect」）を置く。押すと `panel.show {id: 'vfx-stack'}` でそのエフェクトを開く。
- パネルが表示するエフェクト: particles エンティティを選ぶとそのエフェクトに切り替わる。他の物を選んだときは最後のエフェクトのまま。ヘッダーの Select で直接選べる。
- 理由: エフェクトファイルは複数のエンティティが共有する。Inspector は「選択した物が持つ値」を編集する場所で、そこに共有ファイルの編集を置くと、1 つのエンティティを直したつもりで全部が変わる。4 ステージ分の一覧は Inspector の 1 セクションには長い。
- レーンが使う組み込みエフェクトは stage-3 のビューを開いた時点でプロジェクトへコピー済み（`R/stage3/vfx/lane-effects.ts:57`、Q-G1 (a)）。どのレーンも使っていない組み込みは、ヘッダーの Select で選んで表示した時点でコピーされる（`vfx.get` の今の動き）。Select では `vfx.list` の `status: builtin` を「(built-in)」つきで出す。

```
(a) 専用パネル、右の列のタブ（推奨）   (b) Inspector の中に全部         (c) 専用パネル、自分の列
┌ Inspector │ VFX ─────────────┐   ┌ Inspector ───────────────┐   ┌ Code ──┬ VFX ─────┬ Inspector ┐
│ [pointcloud ▾]  ×3       ⋯   │   │ ▾ Transform              │   │        │ [pc ▾] ×3│ ▾ Transf. │
│ ▾ Emitter                    │   │ ▾ Particles              │   │ 中央が │ ▾ Emitter│ ▾ Partic. │
│   [SpawnRate ▾]              │   │   Effect [pointcloud ▾]  │   │ 280 px │ ▾ Update │   Effect  │
│ ▾ Initialize             [+] │   │   ▾ Emitter              │   │ 狭く   │ ● ⠿ Drag │   [pc ▾]  │
│   ⠿ PositionFromDepth        │   │   ▾ Initialize       [+] │   │ なる   │ ○ ⠿ Turb.│           │
│ ● ⠿ ColorFromCapture         │   │   ● ⠿ ColorFromCapture   │   └────────┴──────────┴───────────┘
│ ▾ Update                 [+] │   │   ▾ Update           [+] │    VFX と Inspector を同時に見られる
│ ● ⠿ Drag           ← 選択中  │   │   ● ⠿ Drag               │
│     Coefficient [ 1.50 ] [#] │   │       Coefficient [1.50] │
│ ○ ⠿ Turbulence    （オフ）   │   │ ▾ Mesh ...               │
│ ● ⠿ curl.glsl          [{}]  │   └──────────────────────────┘
│   ⠿ AgeAndKill               │
│ ▾ Render                     │
│   [OutputQuad ▾]             │
│ update.curl: unknown ... 1/2 │
└──────────────────────────────┘
```

## ステージごとのレイアウト

- **ヘッダー**: エフェクトの Select、共有の数（「×3」。エディターが持つシーンの `particles.lane` から数える。押すとエンティティ名の `Menu`、選ぶと Hierarchy で選択）、`⋯` の `DropdownMenu`（Undo <label> / Redo <label>、Duplicate as…、Open file）。
- **ステージ**: kit の `Section` を 4 つ（Emitter / Initialize / Update / Render）。Initialize と Update は見出しの右に `[+]`（`IconButton`）。押すと `Combobox` が開き、`vfx.blocks` のそのステージの module、プロジェクトの `vfx/*.glsl`、「New custom module…」を文字で絞り込める。
- **emitter と render は 1 つだけ**なので、オン / オフ・並べ替え・削除を出さず、module 名を Select にして入れ替える。initialize の先頭（位置の module）も同じ扱いにする。kills の module（AgeAndKill）はオン / オフと削除を出さず、並べ替えだけできる。出さない列は空けたままにし、幅を変えない。
- **module の行**（kit の `ListBox` / `ListRow`、高さ 18 px）: 固定幅の列を左から「オン / オフ（`Toggle`）| つかみ（⠿）| module 名 | エラーの点 | コード（カスタム module だけ）| 行の Menu（Move up / Move down / Duplicate / Remove）」。オフの行は文字を `text.inert` にするだけで、高さも列も変えない（[layout.md](https://github.com/takumifukasawa/vernia-ui/blob/main/guidelines/layout.md)「状態で箱の大きさを変えない」）。id は module 名と違うときだけ `title` に出す。
- **param の行**: 選択した module の下に開く（複数を開いたままにできる。Section と同じ矢印）。`FieldRow` でラベル | 値 | モードのボタン。値の欄は型で選ぶ: float / int は `NumberField`（単位は欄の後ろ、min / max があればバー）、bool は `Toggle`、enum は `Select`。カスタム module の vecN は成分ごとの float の行（`<name>.x` …）になる。1 本の `VectorField` にまとめるのは G3 に入れない（成分ごとに live param と bind を持つため）。doc は `title`。reads / writes は module 行の `title` に 1 行で出す。カスタム module の param の宣言は `vfx.get` の `modules` から取る（G3-1a）。
- **値 / bind / 式のモード（Q-G32）**: 行の右端の固定幅の `IconButton`（`#` 値、`⇄` bind、`ƒ` 式）が `Menu` を開く。bind は `Select`（`vfx.blocks` の `binds`）、式は `TextField`（等幅）に変わる。欄の箱の大きさはモードで変えない。ボタンを出すのは initialize / update の float / int で codegen でない param だけ（G2b の対象、`schema.ts` の `bindParam`）。[inputs.md](https://github.com/takumifukasawa/vernia-ui/blob/main/guidelines/inputs.md) は 2〜4 択を `Segmented` と決めているので、(a) はその例外になる。採るなら決定に理由（280 px の幅）を残す。
- **カスタム module のコード（r2 で決定）**: 行の `IconButton`（label「Open code」）が Code パネルで `vfxModule.<name>` を開く（`openFunction` と同じ 2 行）。パネルの中にコードの欄は作らない（落選案）。「New custom module…」は名前を聞いて `vfx/<name>.glsl` を既定の本文（`packages/features/src/slots.ts:50`）で作り、スタックに 1 回の apply で入れる。

```
param の行（Q-G32）
(a) 推奨: ボタン + Menu                 (b) Segmented を常に出す          (c) 欄に = を打つと式
 Coefficient [        1.50 ] [#]     Coefficient [  1.50 ] [#|⇄|ƒ]    Coefficient [        1.50 ]
 Size        [ age01      ▾] [⇄]     Size        [age01  ▾] [#|⇄|ƒ]    Size        [ =1.0-age01 ]
 Size        [ 1.0 - age01 ] [ƒ]     Size        [1.0-age ] [#|⇄|ƒ]    （手がかりが画面に無い）
```

## エラーの見せ方

エラーは `vfx.apply` / `vfx.check` の `errors: string[]` と、`vfx.get` の `problems` / `build`（G3-1a）で届く。形: `<stage>.<id>.params.<param>: …`（値の型・範囲）、`<stage>.<id>.<param>[:<列>]: …`（bind / 式）、`<stage>.<id>: …`（module）、`<stage>[<i>]…` / `<stage>: …` / `params: …`（ステージ・全体）、`<file>.glsl:<行>: …`（module ファイル）、`lane <id>: …`（作り直しの失敗）。op が当たらないとき（AI が先にその module を消したなど）は答えではなく `invalid` の拒否で届く。

- 純粋な関数 `locateVfxError(text, doc)` が `{stage?, moduleId?, param?, column?, file?, line?, message}` を返す。取り出せない物はパネル全体のエラーにする。
- **module**: 行のエラーの列に点。`title` と `aria-describedby` に文。閉じたステージには見出しに点を出す。
- **param**: 欄を invalid の輪だけで示す（[states.md](https://github.com/takumifukasawa/vernia-ui/blob/main/guidelines/states.md)。アイコンは足さない）。行の高さは変えない。
- **式の列**: エラーを選ぶと式の欄に focus し、`setSelectionRange(列, 列 + 1)` でその文字を選択する。
- **module ファイル**: コードのボタンに点。押すと Code パネルの診断（G2a-2 で既に行に下線が出る）へ行く。
- **下端の 1 行の帯**（高さ固定、`role="status"`）: 選択中のエラー、無ければ最初のエラーと件数。押すと該当の行へスクロールする。作り方は `R/editor/ErrorStrip.tsx` に合わせる。
- `stage: validate`（何も変わっていない）: 欄は入力した文字を保ったまま invalid にし、文書の値には戻さない。Esc で文書の値に戻る。`stage: build`（ファイルは変わり、出力は前の見た目）: 帯に「出力は前のバージョンのまま」と Undo のボタンを出す。パネルを開き直した後と AI の apply の後も出るように、出力が文書ごとに最後の作り直しの結果を持ち、`vfx.get` が `build: {status, errors, revision}` で返す。
- `invalid` の拒否: 帯に文を出し、写しを取り直す。
- ファイルが検証に通らない（`status: bad`）: 一覧を出さず、`problems` と「Open file」だけを出す。有効なバージョンがあるのに module ファイルが壊れているとき（`status: ok` で `problems` あり）は一覧を出し、該当の行に点を出す。
- **出力ウィンドウが無い / つながっていない**: 一覧を出さず、kit の `Notice` で理由と「Start output」（コマンド `output.start`、`R/ui/StartOutputButton.tsx`）を出す。Scene / Game ビューと同じ扱い。パネルがファイルを直接書く経路は作らない（検証と module のコンパイルが出力側にあり、2 つ目の経路になるため）。

## 編集の流れと undo

- **文書と履歴の置き場（未決だった点の決定）: 出力ウィンドウのまま動かさない。** `vfx.undo` / `vfx.redo {name}` を API に足し、エディターは読み取り専用の写しを持つ。
  - 理由 1: apply の答えはレーンの revision を待つ（G1c）。文書をエディターへ移すと、検証（module のコンパイルを含む、G2a / G2b）・ファイルの監視・作り直しの待ちを窓をまたいで作り直すことになる。G1c〜G2b の 4 タスクの配線が対象になる。
  - 理由 2: 履歴が 1 本になる。AI の編集を人が Mod+Z で戻せて、AI も `vfx.undo` で戻せる。エディターに置くと AI の apply もエディター経由に変える必要がある。
  - 理由 3: UI に要るのは `vfx.get` の結果と変更の通知だけで、エディター側は小さい。
  - 費用: 編集 1 回ごとに窓をまたぐ要求が 1 往復ある。Render Graph パネルが 2 Hz で使っている経路と同じ。
  - 受け入れる制約: 出力ウィンドウを閉じるか読み直すと履歴が消える（ファイルは残る）。出力が無い間は編集できない。エディターは `engine.status` が linked に戻ったときに写しを取り直し、送ったままの apply は失敗として欄を文書の値に戻す。
- **AI と同時に編集したとき**: 出力がエフェクトごとに apply / undo / redo を 1 本ずつ順に実行する（G3-1a。上の「apply は直列になっていない」を直す）。履歴は 1 本なので、Mod+Z は最後の step を戻す。それが AI の編集のこともある。`vfx.get` が `undoLabel` / `redoLabel` を返し、`⋯` の Menu に「Undo API effect edit」のように何を戻すかを出す。UI の op は module を id で指すので、AI が別の module を変えた直後でも当たる。
- **undo / redo が検査に落ちたとき**（戻した先が今は無い module ファイルを指すなど）: 出力が履歴を元の位置へ戻し、`{status: failed, stage: validate, errors}` を答える。throw しない。
- **経路**: エディターの store → `getEngineClient().request('vfx.call', {method, params})` → 出力が `R/api/output/vfx.ts` の同じ関数（`vfxApply` など、export 済み）を呼ぶ。API のカタログと実装を共有し、UI 専用の op は作らない。出力は文書が変わるたびに `vfx.changed {name, rev}` を emit し、エディターは表示中のエフェクトなら `vfx.get` で写しを取り直す。自分の apply の途中にも届くので、答えが来るまで欄は入力した値を保つ。
- **1 操作 = `vfx.apply` 1 回 = undo 1 step**（label は操作名）:

| 操作 | ops |
|---|---|
| オン / オフ | `set [stage, id, 'enabled']` |
| 追加 | `insert [stage]`（`index`、value は `{id, module}`。id は module 名から重ならない名前を作る） |
| 削除 | `remove [stage, id]` |
| 並べ替え | `remove [stage, id]` + `insert [stage]`（同じ apply の 2 op。配列ごとの `set [stage]` は、古い写しから作ると AI が同じステージに入れた編集を消すので使わない） |
| param の確定、モードの切り替え | `set [stage, id, 'params', name]`（数値 / `{bind}` / `{expr}`）。module に `params` が無いときは `set [stage, id, 'params']` に `{name: 値}` |
| emitter / render / initialize の先頭の入れ替え | `set [stage, 0]` |

- f4-node-graph.md の G3 行の「ops 1 つ」は「apply 1 回」に読み替える（並べ替えが 2 op になるため。undo は 1 step のまま）。
- 数値のドラッグは離したときに apply 1 回。途中は下の「プレビューの費用」のとおり文書に触れない。式と数値の文字入力は Enter か blur で apply 1 回。
- エディターの store も apply を 1 本ずつ順に送る。答えを待つ間、欄は入力した値を保つ（`R/inspector/held-value.ts` と同じ考え方）。
- undo / redo はエフェクトファイルごとの履歴で、シーンと timeline の履歴とは別（timeline と同じ扱い）。`vfx.create` と組み込みのコピーは undo できない（G1c のまま）。外からのファイルの変更は 1 step として履歴に入る（`takeoverDoc`、G1c のまま）。

## エンティティごとの値とエフェクトファイル（Q-G33、Q-G34）

- パネルが編集するのは常にファイルの値で、全エンティティに効く。ヘッダーが共有の数を常に出す。
- **ファイルの値を変えたときの live 値（Q-G34）**: 今の規則（G1a）では、変えた param の live 値が全エンティティで新しい値になる。MIDI で動かしてあった値も上書きされ、次に CC が届くまでファイルの値で描かれる。timeline の param トラックが握っている param は、トラックの値のまま描かれる。undo するとファイルの値は戻るが、上書き前の live 値は戻らない。G3 でドラッグのたびに起きるようになるので、この規則のままでよいかを聞く。
- エンティティごとの live 値を見る・書く UI（Q-G33）は、出力からエディターへ live 値を運ぶ経路が要る（今は無い）。G3-7 に分ける。
  - 要求 `vfx.live {lane}`（そのレーンの `<module>.<param>` → 値）を、パネルか Inspector の Particles セクションが表示中で particles エンティティを選択している間だけ、`hud.tick` に合わせて 2 Hz で送る（Render Graph パネルと同じ型）。
  - パネルの param の行は、選択中のエンティティの live 値がファイルの値と違うときに、値の欄の左の固定幅の列へ小さい点を出す（`title`: 「live: 2.30」）。行の Menu の「Write live value to file」がその値を apply 1 回で書く。
  - Inspector の Particles セクションに live 値の行（`ParamRow`、`param.set`）を出す。
- 1 つのエンティティだけを変えたいときは `⋯` → 「Duplicate as…」でエフェクトを複製し、選択中のエンティティの `particles.lane` を新しい名前にする（`vfx.create` の `from` をプロジェクトのエフェクトにも広げる。G3-1a）。ファイルの作成は undo できず、`particles.lane` の変更はシーンの undo 1 step になる。
- エンティティごとの上書きをシーンに保存する機能は G3 に入れない（落選案）。

## プレビューの費用

- 構造の編集（追加・削除・並べ替え・オン / オフ・モード・式・codegen の param・bool / enum）は確定時に 1 回 apply する。作り直しは非同期で、出力のフレームは止まらない（G-S2）。作り直しは latest wins（G1a）。
- **live param（float / int）の数値のドラッグ中は作り直さない**: エディターは command `vfx.preview {name, module, param, value}` を送る。出力は、そのエフェクトを今走らせているレーンごとに最初の 1 回だけ今の live 値を覚え、レーンの param に値を書く（uniform の書き込みだけ）。
  - 離したとき、値がファイルの値と違えば `vfx.apply` を 1 回送る。既定値が変わるので全レーンの live 値は新しい値になり、出力は覚えた値を捨てる。値がファイルの値と同じなら apply を送らず、`vfx.previewEnd {name, restore: true}` で覚えた値に戻す。Esc も同じ `restore: true`。
  - `param.set` を使わない理由: エディターは live 値を知らないので Esc で戻せない。`param.set` は id を `userParams` に入れる。stage-3 のビューが閉じていると 1 移動ごとに警告が出る。
  - 走らせているレーンが無い（`lanes: []`）ときは何も書かない。ドラッグ中に MIDI の CC が届いたレーンはその値になり、次の移動でプレビューの値に戻る。timeline が握っている param は hold の base だけが変わり、見た目は変わらない。
  - ドラッグの途中でエディターが落ちたときは、プレビューの値が live 値として残る（次の編集か Restart で消える）。
  - codegen の param は live 値が無いので、ドラッグ中は欄の数字だけが変わり、離したときに描画が変わる。
- 式の入力中は 150 ms の debounce で `vfx.check`（出力に触れない dry run）を送り、エラーだけを先に出す。apply は Enter / blur。
- **パネルが隠れている間の費用**: 表示されているときだけ `vfx.changed` を聞く（`R/render-graph-view/store.ts:157` の `connectRenderGraph` と同じ型、表示の判定は `R/render-graph-view/page.ts:24` の `panelPresence`）。隠れている間は要求も表示データの計算もしない。表示に戻ったときに `vfx.get` を 1 回送る。文書の定期的な問い合わせはしない。出力側の費用は、文書が変わったときの emit 1 回だけ。

## キーボード

パネルに focus があり、文字の欄の中でないときだけ効く（`scope: 'vfx'` を `R/commands/keymap.ts:40` に足し、シーンの行より前に置く。シーンの undo / delete / duplicate は `scene-edit-commands.ts:84` / `:102` / `:169` でパネルの中では無効にする）。すべてポインタでもできる（[principles.md](https://github.com/takumifukasawa/vernia-ui/blob/main/guidelines/principles.md) 3）。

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

数値の欄の修飾キーは vernia-ui のまま（[keys.md](https://github.com/takumifukasawa/vernia-ui/blob/main/guidelines/keys.md)）。コマンドは `vfx.undo` / `vfx.redo` / `vfx.moveUp` / `vfx.moveDown` / `vfx.remove` / `vfx.duplicate` / `vfx.toggleEnabled` をパレットにも出す。API の `vfx.undo` と名前が同じでも、コマンドは表示中のエフェクトの名前を足して API を呼ぶだけにする。

## アクセシビリティ

- ステージごとの一覧は `role="listbox"`（kit の `ListBox`）で、focus は一覧に 1 つ（roving tabindex）。Tab はステージの見出し → 一覧 → 開いた param の欄の順。
- アイコンだけのボタン（`[+]`、モード、コード、`⋯`）は `IconButton` の `label` を持つ。オン / オフは `aria-label="Enable <module>"` の switch。
- エラーは色だけにしない: 点 + `aria-invalid` + `aria-describedby`、帯は `role="status"`（`aria-live="polite"`）。
- 並べ替えはドラッグ無しでできる（Alt+↑↓ と Menu）。動かした後に帯へ「Drag moved to 2 of 4」を出す。
- 部品は kit（中身は vernia-ui）だけを使い（決定 0017）、高さ 18 px・Geist 11 px・トークンは [render-riff.md](../../design/render-riff.md) のまま。エラーの色はエラーだけに使う。

## 落選案

- **文書をエディターへ移す**: 上の「編集の流れ」の理由 1・2。UI が出力の文書を使えるので、移す利点（窓をまたがない、出力が無くても編集できる）より作り直しの量が大きい。
- **出力が無いときはパネルがファイルを直接書く**: 検証と module のコンパイルを通らない 2 つ目の経路になる。
- **UI 専用の高水準の op（`vfx.addModule` など）**: AI と人の経路が分かれ、片方だけのバグが出る。op を作る純粋な関数（G3-2）で足りる。
- **並べ替えを `set [stage]`（配列ごと）にする**: 1 op で済むが、古い写しから作ると AI が同じステージに入れた編集を消す。
- **ドラッグの各移動で apply**: 1M 粒子で 1 回 80.9 ms の作り直しが 60 Hz で積まれ、ファイルも毎回書く。
- **ドラッグのプレビューを `param.set` で送る**: 「プレビューの費用」の理由。
- **ドラッグを doc-history の replace トランザクションにする**（timeline の `EditTarget` と同じ）: 文書が出力にあり、移動ごとに窓をまたぐ。live 値でのプレビューなら文書に触れずに済む。
- **オフ = スタックから外して UI が覚える**: ファイルに残らず、AI から見えない。`enabled` を schema に足す。
- **オフの module の slot を詰める**: オン / オフのたびに他の param の slot がずれ、live param の id と値の対応が崩れる（G2b の式の param と同じ理由）。
- **パネルの中に 2 つ目のコードエディター / 読み取り専用のプレビュー**（r1 の Q-G34 (b) / (c)）: 診断・apply・名前変更の配線が Code パネルと二重になる。プレビューは行の高さを変える。
- **エンティティごとの param の上書きをシーンに保存**: schema とレーンの初期化が変わる。エフェクトの複製で代わりになる。

## 未決（ユーザーへの質問）

- **Q-G31 スタックの UI の置き場**: (a) 専用の VFX パネルを右の列に Inspector のタブとして置く。Inspector は Effect の選択と「Edit」/ (b) Inspector の Particles セクションに全部 / (c) 専用の VFX パネルを Inspector の左に自分の列（280 px）として置く。推奨 (a)。(c) は両方を同時に見られるが、中央（コードとビュー）が 280 px 狭くなる。どれでもパネルはドラッグで動かせる。図は「UI の置き場」。
- **Q-G32 param の値 / bind / 式の切り替え**: (a) 行の右端の固定幅のボタン + Menu / (b) 行ごとに 3 つの Segmented を常に出す / (c) 数値の欄に `=` を打つと式になる。推奨 (a)。(a) はガイドライン（2〜4 択は Segmented）の例外になる。(b) は 280 px の幅で値の欄が 3 割狭くなる。(c) は `NumberField` の計算式の入力と見分けられず、画面に手がかりが無い。図は「ステージごとのレイアウト」。
- **Q-G33 パネルでの live 値の扱い**: (a) パネルはファイルの値だけ、live 値と違う行に点と「Write live value to file」/ (b) 行に「ファイルの値 | 選択中のエンティティの live 値」の 2 欄 / (c) 選択中のエンティティがあるときは live 値を編集し、ファイルへは明示のボタンで書く / (d) G3 では live 値を出さない（G3-7 を後回しにする）。推奨 (a)。(b) は欄が半分の幅になる。(c) は同じ欄の書き先が選択で変わる。
- **Q-G34 ファイルの値を変えたときの live 値**: (a) 今の規則のまま。変えた param は全エンティティで新しい値になり、MIDI で動かしてあった値も上書きする / (b) live 値がファイルの値と違っていたエンティティは live 値を保つ（`reschemaParamSet` の規則を変える）。推奨 (a)。(b) はパネルで値を変えても描画が変わらないエンティティが出て、Q-G33 の点を見ないと理由が分からない。

```
Q-G33 (a) 推奨                       (b)                               (c)
 Coefficient • [ 1.50 ] [#]     Coefficient [1.50]|[2.30] [#]     Coefficient [ 2.30 ] [#] [↧]
 （• = live が違う。title に値）  （左: file、右: live）              （選択中は live を編集、↧ で file へ）
```

## タスク（2026-12-22 に確定。入口は r2 で確認）

| ID | 内容 | 受け入れ条件 | 入口 | 依存 |
|---|---|---|---|---|
| G3-0 | **済み**（755d035b）。schema に `enabled?: boolean`（既定 true）。オフの module は呼び出しだけを出さず、検証・slot・live param・関数と binding の宣言は保つ。`local.*` の書き手、kills の数、trails の規則はオンの module だけで数える（オフの書き手を後ろが読む、kills が 0 になる、は module id つきのエラー）。emitter / render / initialize の先頭に `enabled: false` はエラー。`vfx.blocks` の規則に追加 | vitest: 受け入れ条件の `enabled` の行、4 つの組み込みの生成 WGSL が変わらない、オフにしても `laneParamSchema` の id が同じ | `V/schema.ts:71`（EffectModule）/ `:318`（resolveModule）/ `:436`（resolveLocals）/ `:465`（stackErrors）、`V/codegen.ts:299` / `:343`（呼び出しを並べる所）、`V/lane-params.ts:79`、`V/effect-api.ts:193`（vfxBlocksInfo） | なし |
| G3-1a | **済み（2026-12-22）。`vfx.get` の `modules` は `VfxApiModuleInfo`（shared に `VfxModuleInfo` と同じ形を書いた。shared の型を rr-mcp が読むため `@render-riff/vfx` を import しない）。何も戻せない `vfx.undo` / `vfx.redo` は `invalid`。購読口は `subscribeVfxDocs(docs, fn({name, rev}))`** 出力の文書と API: エフェクトごとの直列化、`redoVfxDoc`、undo / redo の失敗で履歴を戻す、変更の購読口（name つき）、最後の作り直しの結果の保持。API `vfx.undo` / `vfx.redo`。`vfx.get` に `canRedo` / `undoLabel` / `redoLabel` / `build` / `modules`（カスタム module の `VfxModuleInfo`）、`status: ok` でも `problems`。`vfx.create` の `from` をプロジェクトのエフェクトにも | vitest: 重ねた 2 つの apply でファイルと文書が同じ、undo → redo で同じ文書、落ちた undo で履歴が動かない、通知が変更ごとに 1 回。e2e `vfx-api.spec.ts` に undo / redo を 1 ケース | `R/stage3/vfx/vfx-docs.ts:64`（VfxDoc）/ `:280` / `:318` / `:333`、`R/api/output/vfx.ts:95`（vfxGet）/ `:145`、`S/api/methods-vfx.ts:113`、`V/effect-api.ts:130` | なし |
| G3-1b | **済み（2026-12-22）。`vfx.call {method, params}` は `api/output/vfx.ts` の `runVfxCall` を呼び、API と同じ関数表（`VFX_METHODS`）で答える。エラーは engine の要求の reject では `code` / `data.path` が落ちるので、`{ok: false, error: {code, message, data}}` のデータで返す。`vfx.changed` は `subscribeVfxDocs` から出し、同じ通知でそのエフェクトの覚えた値を捨てる（apply 以外の完了した変更でも捨てる）。プレビューは `host/engine-service/vfx-preview.ts`: 元の値は `liveParamValue`（timeline が握っていれば hold の base）、書き込みは `setParamAny`。ビューが作り直されて param set が変わったレーンは戻さない。** エンジンの口: 要求 `vfx.call`、通知 `vfx.changed`、command `vfx.preview` / `vfx.previewEnd`（レーンごとの元の値の保持と復元） | vitest: `vfx.call` が API と同じ関数を呼ぶ、preview → restore で全レーンの値が戻る、preview → apply で覚えた値を捨てる、レーンが無いと何も書かない | `R/host/protocol.ts:95` / `:300` / `:658`、`R/host/engine-service.ts:838` / `:849`、`R/host/engine-service/params.ts:49`、`R/stage3/stage3-runtime.ts:495`（resolveParam）、`R/stage3/vfx/active-layer.ts:93` | G3-1a |
| G3-2 | **済（2026-12-22）。`enabled` は model.ts に任意の欄として型を持つ。`@render-riff/vfx` は import しない（x1-boundary C1 / C2）** エディターの純粋な model（新規 `R/vfx-stack/model.ts`）: 文書 + `vfx.blocks` + `modules` → ステージ・行・param の表示データ（出せる操作の判定を含む）、操作ごとの ops を作る関数、`locateVfxError`、重ならない id | vitest: 1 操作 = apply 1 回分の ops、doc-ops で適用して undo で戻る、`params` の無い module への param の確定、エラーの各形の取り出し | `packages/doc-ops/src/doc-ops.ts:24` / `:71`、`V/effect-api.ts:117`（VfxParamInfo）/ `:130`（VfxModuleInfo）、`V/param-expr.ts:46`（PARAM_BINDS） | `enabled` と `vfx.get` の欄の名前だけ G3-0 / G3-1a と合わせる |
| G3-3 | **済み（2026-12-22）。`vfx-stack/store.ts` / `page.ts`。式の入力中の `vfx.check` は表示中・linked のときだけ送り、古い答えは捨てる。送る前の同じ欄の apply は新しいほうだけ残す（`held.key` で判定）。apply が落ちたらドラッグのプレビューも `previewEnd {restore: true}` で戻す。パネルの dock id は仮に `page.ts` の `VFX_STACK_PANEL_ID`（G3-4a が `PANEL_IDS` に登録して差し替える）** エディターの store（新規 `R/vfx-stack/store.ts` / `page.ts`）: 写しの取得、`vfx.changed` の購読（表示中だけ）、出力の link の変化、apply の直列化と保持、ドラッグの preview と取り消し、式の debounce の `vfx.check` | vitest: ドラッグ中に apply を送らない・離して 1 回、値が同じなら restore、Esc で restore、非表示で購読も要求もしない、unlinked で空の状態・linked で取り直し | `R/render-graph-view/store.ts:67` / `:157`、`R/render-graph-view/page.ts:13` / `:24`、`R/inspector/held-value.ts:27` | G3-1b、G3-2 |
| G3-4a | **済み（2026-12-22）。`vfx-stack/VfxStackPanel.tsx` / `ModuleRow.tsx` / `panel-model.ts` / `effect-list.ts`（ヘッダーの `vfx.list` はスタックの store の外に置き、G3-3 の要求の順を変えない）。param の行は `renderParams(row)` の slot（G3-4b）。Duplicate as… / Open file / コードのボタンは無効の stub（G3-6）。狭い画面の rail（`shell/narrow.ts`）にも足した** パネルの骨組み（新規 `R/vfx-stack/VfxStackPanel.tsx` と module の行）: 登録と既定のレイアウト、ヘッダー、4 ステージ、module の行（オン / オフ、追加の Combobox、行の Menu、つかみのドラッグ）、空の状態（出力なし・`bad`・エフェクトなし） | RTL の vitest: 行の操作が store の関数を 1 回呼ぶ、オフ / エラーで行の高さが同じ、aria の属性、保存済みのレイアウトにタブが足される | `S/panels.ts:7` / `:34`、`R/shell/app-panels.tsx:53`、`R/shell/layouts.ts:57` / `:129`、`R/kit/index.ts`、`R/ui/StartOutputButton.tsx` | G3-3、Q-G31 |
| G3-4b | **済み（2026-12-22）。`vfx-stack/ParamRows.tsx`（`renderParams` の既定）/ `VfxErrorStrip.tsx` / `strip-model.ts`。kit の `NumberField` と `Select` に `invalid` を足した（states.md の輪）。式の列は 1 始まりなので、その文字を `setSelectionRange(列 - 1, 列)` で選ぶ。帯の `›` で次のエラーへ移る** param の行とエラー: 型ごとの欄、モードの切り替え、invalid の表示、式の列の選択、下端の帯、`build` の失敗の表示 | RTL の vitest: モードで欄の箱が同じ大きさ、エラーが該当の行に出る、帯を押すと行へ移る | G3-4a のファイル、`R/editor/ErrorStrip.tsx` | G3-4a、Q-G32 |
| G3-5 | **済み（2026-12-22）。`vfx-stack/commands.ts` / `commands-panel.ts`（focus は `[data-slot="vfx-stack"]` の中で文字の欄の外、選択行 = focus のある `.rr-vfx-module`、パネルの root は `tabIndex=-1`）。キーは Mod+Z / Mod+Shift+Z / Alt+↑↓ / Delete・Backspace / Mod+D / Space。Space は focus がボタン・switch のときは本人のクリックに任せる。API には focus も選択行も無いので行のコマンドは API では使えない（`vfx.apply` を使う）。** コマンドとキー: `vfx.undo` / `redo` / `moveUp` / `moveDown` / `remove` / `duplicate` / `toggleEnabled`、`scope: 'vfx'`、focus の判定、シーンのコマンドをパネルの中で無効に | vitest: keymap の表、focus の外では無効でシーンの undo が効く、文字の欄の中では無効 | `R/commands/keymap.ts:40` / `:65`、`R/timeline/commands-panel.ts:25` / `:37`、`R/timeline/commands.ts:626`、`R/hierarchy/scene-edit-commands.ts:84` | G3-4a |
| G3-6 | **済み（2026-12-22）。`inspector/ParticlesRows.tsx`（Effect の Select = `setEntityValue` 1 回、一覧が無い間は Readout、Edit effect。Inspector 用の `vfx.list` は表示中だけ）、`vfx-stack/effect-actions.ts` / `page-actions.ts` / `NameDialog.tsx`。Open file はエフェクトファイルを Project パネルの reveal（`files.reveal`）でファイルマネージャーに出す（Code パネルは関数しか開けないため）** Inspector と module ファイル: Particles セクションの Effect の Select と「Edit effect」、コードのボタンで関数を開く、「New custom module…」のファイル作成、「Duplicate as…」 | vitest: Select がシーンの op を 1 つ作る、新しい module ファイルが関数の一覧に出る | `R/inspector/EntityRows.tsx:1353`、`R/render-graph-view/RenderGraphPanel.tsx:42`、`R/editor/functions/app-functions.ts:102`、`packages/features/src/slots.ts:50` | G3-4a |
| G3-7 | **済み（2026-12-22）。要求 `vfx.live {name}` → `{lanes: {<entity>: {decls, values}}}`（`host/engine-service/vfx-live.ts`。値は hold の下の値 `liveParamValue`、throttle は除く）。エディターは `vfx-stack/live.ts` の 1 つの store を VFX パネルと Inspector で共有し、HUD の同じ tick を 1 回だけ数え、エフェクトごとに要求を 1 本にする。`vfx.changed` でそのエフェクトの値を捨て、前に送った要求の答えも捨てる。パネルの点は値の欄の左の固定幅の列で、点そのものが Menu（「Write live value to file」= apply 1 回）。Inspector の行は `PARTICLES_LIVE_ROW`（`EntityRow` が行で包まない）。あわせて `addModule` は index なしなら kills の module の前に入れ、エラーの帯は `vfx/<name>.vfx.json: ` を外して出す** live 値（Q-G33 が (d) なら G3 から外す）: 要求 `vfx.live`、表示中だけの 2 Hz の取得、パネルの点と「Write live value to file」、Inspector の live 値の行 | vitest: 非表示・particles 以外の選択で要求しない、点が出る条件、書き込みが apply 1 回 | `R/host/protocol.ts:300`、`R/render-graph-view/store.ts:157`、`R/inspector/ParamRow.tsx`、`R/inspector/EntityRows.tsx:1353` | G3-4b、G3-6、Q-G33 |
| G3-8 | **済み（2026-12-22）。`apps/desktop/e2e/vfx-stack-ui.spec.ts`（1 本の実アプリ: パネルの param・Alt+↓ の並べ替え・追加で revision が上がりレーンが新しいエフェクトを走らせる、Mod+Z で戻る / 壊れた式は行と帯にエラー、revision とレーンはそのまま / `vfx.apply`（API）が 1 秒以内にパネルに出てパネルの Mod+Z で戻る / ドラッグ中は revision が変わらず Esc で全レーンの live 値がドラッグ前に戻る / live の点と Write live value to file が apply 1 回）。areas.json に登録。docs: architecture.md「VFX stack panel」、0043「G3 result」、inputs.md の例外、f4-node-graph.md の G3 行** e2e `vfx-stack-ui.spec.ts`、`apps/desktop/e2e/areas.json`（`:411` の並び）、docs（architecture.md、0043 の追記、f4-node-graph.md の G3 行） | 上の受け入れ条件の e2e。`harness check --task G3-8` | `apps/desktop/e2e/vfx-api.spec.ts`、`apps/desktop/e2e/inspector.spec.ts` | 他の全部 |

### 並列の波

| 波 | タスク | 触る場所が重ならない理由 |
|---|---|---|
| 1 | G3-0、G3-1a、G3-2 | `packages/vfx` / 出力の文書と API / エディターの新規フォルダ。`V/effect-api.ts` は G3-0 が規則、G3-1a は型を読むだけ |
| 2 | G3-1b | `protocol.ts` と `engine-service` |
| 3 | G3-3 | 単独（G3-4a〜7 が全部これを使う） |
| 4 | G3-4a | 単独（パネルの登録と行の部品を G3-4b〜6 が使う） |
| 5 | G3-4b、G3-5、G3-6 | param の行 / keymap とコマンド / Inspector と functions |
| 6 | G3-7 | param の行と `EntityRows.tsx` を触るので波 5 の後 |
| 7 | G3-8 | e2e と docs |

## 決定ログ

- 2026-12-22: 下書き r1。文書と履歴は出力ウィンドウのままにし、`vfx.undo` / `vfx.redo` を足す（「編集の流れと undo」）。スタックの要素に `enabled` が無いことを確認し G3-0 にした。並べ替えは `set [stage]` の 1 op。数値のドラッグは live param でプレビューし、離したときに 1 op。
- 2026-12-22: r2（Fable のレビュー）。(1) 並べ替えは `remove` + `insert` を 1 回の apply で送る（落選: `set [stage]`）。(2) ドラッグのプレビューは出力側の `vfx.preview` にする（落選: `param.set`）。(3) 出力がエフェクトごとに apply / undo / redo を直列にし、undo / redo の失敗で履歴を戻す。(4) 出力が無い間は編集できず「Start output」を出す（落選: パネルがファイルを直接書く）。(5) カスタム module のコードは Code パネルで開く（r1 の Q-G34 を下書きで決定。G2a-2 で関数と診断の配線が Code パネルにあるため）。(6) オフの module は呼び出しだけを消し slot を保つ。kills と位置の module はオフにできない。(7) live 値の UI は G3-7 に分ける（live 値がエディターに届く経路が無いため）。
- 2026-12-22: G3-0 実装。オフの module は `local.*` を書かず、自分の読みも検査されない（オンにしたときに検査される）。trails の拡張はオフを含むどれかの module が trails なら使用中とみなす（宣言を保つため）。kills / AllocStrip / EmitTrailEvents の数のエラーは末尾に `; disabled: <stage>.<id>` を付ける。apply の経路は `validateEffect` だけで、stage3/vfx は変えていない。
- 2026-12-22: G3-1a 実装。エフェクトごとの列（`serial`）に apply / undo / redo / create / 外からのファイル変更 / module ファイルの再検査を通し、検査から作り直しの答えまでを 1 本で実行する。undo / redo は step を当てた結果を検査してから履歴を動かす（落ちたら履歴はそのまま）。通知は変更が終わったときに 1 回（`rev` もそこで上がる。以前は保存の直後）。`build` は編集・外からの変更・module の再検査の作り直しで更新し、起動時の読み込みでは作らない（`vfx.get` で欠ける）。`vfx.create {from}` はプロジェクトのエフェクトを優先する（built-in と同じ名前のプロジェクトの写しがあればそちら）。module ファイルは写さず共有する。
- 2026-12-22: G-R1（最終レビュー review-G-conc の F1〜F10 の修正）。保存が成功してから履歴を動かす（F1）。書けたら `problems` を消す（F4）。新しいレーンの元にする定義は作り直しが失敗しなかったときだけ更新する（F5）。`staged` はすぐ答え、フレーム待ちは列の外で行い、`d.build` と通知だけ列に戻って記録する（F6）。doc-ops に前提の op `test` を足し、`setParam`（params の無い module）と `moveModule` の前に置く（F7。落選: `vfx.apply` に rev を渡す。変更が他の module にも及ぶと通らなくなるため）。ウォッチャーの読みを保存と同じ列に入れ、同じ文書の takeover は undo step にしない（F8）。式の compile id は `_` を含むと module id の長さを前に付ける（F9）。プレビュー前の値は窓（`client`）と param ごとに持ち、その窓の `previewEnd`（apply 後は `restore: false`）まで消さない。リンクが変わったドラッグは戻す（F2 / F3 / F10）。

- 2026-12-22 ユーザーの回答（全部推奨）: Q-G31 (a) 専用の VFX パネルを右の列に Inspector のタブとして置き、Inspector は Effect の選択と「Edit」だけ。Q-G32 (a) 行の右端の固定幅のボタン + Menu で値 / bind / 式を切り替える（inputs.md の「2〜4 択は Segmented」の例外。理由は 280 px の幅）。Q-G33 (a) パネルはファイルの値だけを編集し、live 値と違う行に点と「Write live value to file」。Q-G34 (a) ファイルの値を変えると全エンティティの live 値が新しい値になる（G1a の規則のまま）。
