# AI からの操作とチャットの共通化（render-riff / silverbox）

- 作成: 2026-12-24
- 状態: 確定（ユーザー、2026-12-24）。S1・S2 完了。S3 は実装済みで実際の AI アプリからの接続確認が残る。S4 は不足を直して 0.2.0 を公開済みで、契約の固定（1.0.0）が残る
- 統括: 2026-12-26 に `render-riff-main` のセッションへ移した（ユーザー）。続きは次の「現在地と次の一手」
- 関連: 決定 [0021](../../decisions/0021-ai-control-interface.md)、[0045](../../decisions/0045-ai-chat-panel.md)、silverbox の決定 0008（AI からの操作は MCP から始める）
- 置き場: 共通パッケージのリポジトリができたら、仕様はそちらへ移し、ここには render-riff の作業だけを残す

## 現在地と次の一手（2026-12-26）

`app-mcp-bridge`（このリポジトリの隣の `../app-mcp-bridge`）は `main` = `origin/main` = `8af3906`、npm の `latest` は 0.2.0。残っている worktree とブランチは無い。render-riff は 0.1.0 を使う。silverbox の `main`（2694d33）は 0.2.0 を採用済み（silverbox のセッションの連絡、2026-12-26。AI アプリとの実際の接続は未確認。使うのは `createApiRevisions` の系統で、`createApiConflict`、`checkParams`、`chooseTool` は使わない）。

1. **silverbox への接続確認（ユーザーの操作待ち）** ユーザーが、変わっても困らない写真を開き、設定（⌘,）の「開いている写真を AI アプリが見て編集することを許可」をオンにする。オンになると `~/.silverbox/instances/` に json ができ、設定の画面に登録用のコマンドが出る。その後、Claude Code に silverbox の MCP サーバーを登録し、写真を見る、設定を読む、露出を少し変える、取り消す、古い番号での変更が断られる、の順に確かめる。登録と露出の試し書きはユーザーが承認済み（2026-12-25）。問題は silverbox のセッションへ知らせ、こちらでは直さない。
   - 2026-12-27: Claude Code への登録（このプロジェクトだけの local scope）と MCP サーバーの起動、ツール 4 つの一覧まで確認した。写真の読み取りと編集は未確認。許可は 23:32 にオンになり、確認の前にオフに戻っていた（`noInstance` で断られた。設定の `aiAccess` は false）。もう一度オンになったら、設定を読む所から続ける。
2. **Claude Desktop からの確認** 1 の後。設定ファイルの変更はユーザーに別に確認する。
3. **render-riff を 0.2.0 に上げる** 1 の結果を見てから。`conflict`、`checkParams`、`chooseTool` を使うかも決める。`params` の宣言 57 件に、検査が対応していないキーワードは無い（2026-12-25 に確認）。
4. **契約の固定（1.0.0）** render-riff と silverbox の両方で 0.2.0 を使った後。silverbox は採用済みで、残りは render-riff（3）。
5. **S5・S6** 別のアプリで使うか、アプリ内の会話を作るかをユーザーが決める。会話は silverbox で数週間使ってから。

守ること: `app-mcp-bridge` の push と npm への公開は、そのつどユーザーの承認を得る。`main` に push したversionが新しいと CI が npm に承認待ちで登録し、ユーザーが npmjs.com で承認する（同リポジトリの `docs/releasing.md`）。公開リポジトリの `src/`・README・CHANGELOG に特定のアプリ名を書かない。silverbox のコードと、起動中の silverbox には触らない。

未確認: Claude Code / Claude Desktop からの実際の接続、AI クライアントが `listChanged` に反応するか、Windows。

## 目的

複数のアプリが、AI にアプリを操作させる仕組みと、アプリの中で AI と会話する仕組みを、それぞれ一から作らずに済むようにする。

## 現状（2026-12-24 にコードと docs で確認）

| | render-riff | silverbox |
|---|---|---|
| 内容 | Electron の映像エディタ | Electron の RAW 現像 |
| 外の AI から操作する（MCP） | ある。ツール 40 個 | 無い。0008 で採用、画面の言語の切り替えの後に着手（切り替えはレビューの修正まで進んでいる） |
| アプリ内の会話 | 無い（0045 で見送り） | 無い（使ってから決める） |
| 外との接続口 | Unix socket + token、JSON-RPC | 無い |
| 状態と undo の場所 | editor の renderer | renderer（main からの応答つき呼び出しは無い） |
| 起動の仕方 | dev、パッケージした .app | dev、パッケージした .app、非表示ウィンドウの CLI |
| リポジトリ | 公開 | 公開 |

ここから分かること:

- 共通化の元になる操作の入口は render-riff にある。
- 0045 と silverbox の 0008 は、会話を作るなら ACP の adapter を使う案にしている。ほかの案とも比べ直す（下の「パッケージ 2」）。

## 分け方

2 つの独立したパッケージにする。片方だけを使うアプリがあるため（silverbox は 1 だけで始まる）。

### パッケージ 1: 操作の入口（先に作る）

| 部分 | 内容 |
|---|---|
| 契約 | メソッドの宣言（名前、JSON Schema、性質）、エラーの形、`seq` / `afterSeq` |
| アプリ側 | 接続口、token、起動中アプリの登録、JSON-RPC、振り分け、拒否、呼び出しの記録 |
| MCP 側 | 宣言から MCP のツールを作る、アプリを選ぶ、つなぎ直す |

アプリが渡すもの: アプリの名前、メソッドの宣言と中身、拒否のルール、呼び出し先の一覧（render-riff の `editor` / `output` など）、アプリ固有のエラーコード。

main から renderer を呼んで応答を受け取る部分（render-riff の `main/api/window-bridge.ts` と `renderer/src/api/registry.ts`）も入れる。silverbox は状態が renderer にあり、同じものが要る。

要件:

1. **メソッドの性質を必須で宣言する**。1 つの分類では表せない（`scene.apply` は undo できて、同時に出力へすぐ効く）ので、次の組にする。
   - `access`: `read` / `write`
   - `undo`（write のとき）: `app`（アプリの undo で戻る）/ `own`（別の履歴。`vfx.*`）/ `none`
   - `effects`（いくつでも）: `live`（表示や出力にすぐ効く）/ `file`（書き込み・書き出し）/ `external`（外部への送信や費用が出る。silverbox の画像の送信）
   - 引数で性質が変わるもの（`commands.run`、`params.set`、`remote.preset`）は「動的」と宣言し、呼び出しごとに判定する関数を必須にする。
   - 宣言が無ければ型とテストで落ちる。何を許すかはアプリが決める。
2. **振り分けと受け口を分ける**: socket を開かなくても、アプリの中からメソッドを呼べる。後でアプリ内の会話から使うため（今の `setupExternalApi` は両方を同時に作る）。
3. **MCP 側は接続の方法を知らない**: 「メソッドを呼ぶ関数」だけに依存する。
4. **アプリごとに MCP サーバーを 1 つ登録する**: Claude Desktop には作業フォルダが無く、今の「cwd で選ぶ」が効かない。同じアプリが複数動いているときは、`--instance` が無ければ一覧を返して止まる。
5. **パッケージした .app でも動く**: MCP 側は `tsx` に依存しない JS で配る。起動は、アプリ自身の Electron を Node として使う案を先に試す（Claude Desktop の設定で通るかは未確認）。
6. **既定は安全側**: パッケージした .app、CLI、テストの起動では受け付けない。ログに token を出さない。
7. **結果が画像であることを宣言に入れる**（今は `capture` という名前で判定している）。`seq` / `afterSeq` は任意にする。

入れないもの: undo の実装、画像の作り方、各アプリのツール、汎用の「何でも書ける」ツール。

### パッケージ 2: 会話の接続（後で決める）

| 案 | 良い点 | 弱い点 |
|---|---|---|
| A. adapter を自分で作る | 承認、再開、停止、使用量の扱いを自分で決められる | CLI の変更を自分で追う。Claude は利用者の MCP と設定を読むので絞る指定が要る。Codex にアプリのツールを渡す方法は未確認 |
| B. ACP の公開 adapter を使う | CLI の変更への追従を任せられる。アプリのツールを同じ接続で渡せる（README で確認、動作は未確認） | どのアプリでも動かしていない |

推奨: **今は決めない**。会話を 2 つ目のアプリに置くと決まった時点で、同じ短い試作を A と B で比べる。どちらでも画面側が変わらないように、出来事の形（文章、ツールの実行、承認の依頼、使用量、終了、エラー）を先に決める。

アプリが起動した会話中の AI に専用ツールを渡し、画面で確かめてから実行する形は、対象の会話を知っているこちら側で扱う。

画面の部品は、必要になったら `vernia-ui` に表示だけの部品を足すかを検討する。

どちらの案でも規約の確認は要る: Claude の契約プランを他社アプリの中から使う形は、個人で使う範囲を超えて配布する前に確認が要る（0045、silverbox 0008）。

## 進め方

| 段階 | 内容 | リポジトリ | 前提 |
|---|---|---|---|
| S0 | この計画のレビューと回答、パッケージ 1 の仕様の確定 | render-riff | — |
| S1 | render-riff の中で境目を作る: 性質を全メソッドに宣言、振り分けと受け口を分ける、名前・呼び出し先・宣言・エラーコードを引数にする。`remote.preset` から `panic.mode` を書ける穴も直し、Timeline のトラック経由で同じことができるかを確かめる | render-riff | S0 |
| S2 | パッケージのリポジトリを作り、コードとテストを移す。render-riff を載せ替える。S4 までは 0.x とし、互換を約束しない | 新規、render-riff | S1 |
| S3 | silverbox に 4 つのツール（写真を見る、設定を読む、設定を変える、undo する） | silverbox | S2。store-split の計画と同じ場所を触るので順番を調整する |
| S4 | 2 つのアプリで使って分かった不足を直し、契約を固定する | 新規 | S3 |
| S6 | 会話を silverbox か render-riff にも置くか決める。置くなら A / B の試作 | — | 数週間使った結果 |

共有するのはテストを除き約 1,700 行（レビューでの集計）。token の比較や socket の権限を含むので、コピーして別々に直すより共有する。

S1 は render-riff だけでも価値がある（権限の宣言が無い問題が直る）。S3 より先に silverbox が接続部分を自作し始めないように、S0 が決まったら silverbox に伝える。

## 受け入れ条件（パッケージ 1）

- render-riff の今の API のテストが、期待値を変えずに載せ替え後も通る（性質の宣言を足すことで変わる部分を除く）。
- 性質の宣言が無いメソッドを足すと型検査かテストが落ちる。
- render-riff と silverbox を同時に起動しても、AI が意図したアプリだけを操作する。
- Claude Desktop と Claude Code の両方から、両方のアプリの画像を取得し、設定を 1 つ変え、undo で戻せる。
- インストールした .app で、受付をオンにしたときだけつながる。

## 決めること（ユーザー）

1. パッケージの公開先: `vernia-ui` と同じく公開リポジトリ + npm（推奨。使う側の render-riff と silverbox が公開リポジトリなので、非公開だと他の人が build できない）か、当面は非公開か。

## 決定ログ

- 2026-12-24: 計画 r2 で確定し、S1 を始める（ユーザー）。
- 2026-12-24: 公開先は推奨（公開リポジトリ + npm）を前提に進め、S2 で公開する直前にユーザーへ確かめる。
- 2026-12-24: 公開リポジトリ + npm で公開する（ユーザー）。
- 2026-12-24（S1c）: AI からは `panic.mode` と `play.standalone` をプリセットでも Timeline の編集でも変えられないようにした。人が作ったトラックの再生は許可する（決定 0021 G）。

## S2 で決めたこと

- `writesProject`（project.json を書く）は render-riff だけの性質とし、パッケージには入れない。パッケージの性質は `live` / `file` / `external` で、アプリは自分の性質を足せる。
- 起動情報の `projectRoot` / `worktreeRoot` は任意の項目にした。
- `rr-mcp --call` の出力がパイプで 64 KB で切れる不具合は、パッケージへ移す前に直した（S2a）。
- 2 回目以降の公開は `vernia-ui` と同じにする。CI が npm に承認待ちで置き、ユーザーがパスキーで承認する（ユーザー、2026-12-24。手順はパッケージの `docs/releasing.md`）。
- Electron の配線（IPC の channel、送信元の確認、終了時の片付け）の共通の補助関数は、S3 で silverbox に入れるときに要るかを決める。

## 進捗

- 2026-12-24: アプリを調べ、下書き r1 を作成。
- 2026-12-24: Fable のレビューを反映して r2。性質の宣言を組にした、「提案だけのツール」をパッケージ 2 側へ移した。レビューの「承認の中継は Claude だけ」は採らなかった。
- 2026-12-24: S1a（`20cce9be`）: 全 42 メソッドに性質を宣言し、MCP の annotations と再送の判定もそこから作る。
- 2026-12-24: S1b（`7501d653`）: 移すファイルの一覧は `apps/desktop/src/main/api/boundary.test.ts` の `REUSABLE_FILES`（22 ファイル）。ウィンドウ 1 つの仮のアプリが共通部分だけで動くことを `tools/rr-mcp/src/second-app.test.ts` で確かめる。受け口を閉じていても振り分けは動く。
- 2026-12-24: S1c（`2435458e`）: 実機（使い捨てのプロジェクト）でプリセットと `timeline.apply` の拒否、ほかのトラックの編集と undo を確かめた。`panic.*` のトラックは以前から再生の対象外（RA2）で、Timeline から実際に届くのは `play.standalone` だけだった。
- 2026-12-24: S2a（`8b7f8e47`）: `--call` の出力を最後まで書いてから終了する。実際のアプリで `commands.list` の 93,448 バイトがパイプ経由で最後まで届くことを確かめた。
- 2026-12-24: S2b: `app-mcp-bridge`（https://github.com/takumifukasawa/app-mcp-bridge ）を作り、0.1.0 を npm に公開した。CI は Linux の Node 22 / 24 で通過。
- 2026-12-24: S2c（`66889d68`）: render-riff をパッケージに載せ替えた（決定 0047）。API の e2e 7 本とパッケージした .app の smoke が通過。未確認: Claude Desktop の画面からの操作、Windows。次は S3。
- 2026-12-24: S3 の仕様をユーザーが承認した（silverbox のブランチ `ai-access`、`docs/spec/ai-access.md`、`3e144ad`。未 push、`main` にも未取り込み）。最初は数値のスライダーと白黒の切り替えだけ、共通ルックの追従はスライダーと同じく外す、「受け付ける」のオンは次回の起動へ引き継ぐ。silverbox の実装は `features-next-spec` が `main` に入ってから始める。
- 2026-12-24: S3 の A0（パッケージ 0.1.1、画像の結果で JPEG）: `app-mcp-bridge` のブランチ `image-mime`（`1231fff`）で実装と検査が済んだ。未取り込み・未公開。`main` への push で CI が npm に承認待ちとして置くので、先にユーザーが npmjs.com の Trusted publishing を設定する。`app-mcp-bridge` に harness を導入した（`dc922af`、push 済み）。
- 2026-12-24: S3 の A0 が完了した。`app-mcp-bridge` 0.1.1 を CI の承認待ち登録とユーザーの承認で npm に公開した（この手順の最初の利用）。silverbox は 0.1.1 から使う。render-riff は 0.1.0 のままで動作に影響しない（JPEG を返すツールが無い）。次は S3 の A1 で、`features-next-spec` が silverbox の `main` に入るのを待つ。
- 2026-12-25: S3 は、silverbox 側が先に 0.1.1 で作っていた実装を採用した（silverbox の `main` の `3115812`、設定は既定オフ、GitHub へは未 push）。こちらでは silverbox のコードを書かない。承認済みの仕様との違いと写真の取り違えの修正も入った。こちらが作った worktree `ai-access` は片付けた。ブランチ `ai-access` は、silverbox の仕様が合意した文面として参照しているので残す。未確認: Claude Code と Claude Desktop からの実際の接続（ユーザーが silverbox の設定をオンにした後に確かめる）。
- 2026-12-25: silverbox で分かった不足のうち、設定で受け口をオン・オフする機能と、出力先のパイプが閉じたときの扱いを `app-mcp-bridge` 0.1.2 に入れた（`e48322b`、`harness check --full` は 7 件通過）。同日に CI の承認待ち登録とユーザーの承認で npm に公開し、npm から入れて受け口のオン・オフまで確かめた。silverbox は 0.1.1 のままで動く。
- S4 で契約を固定する前に決めること（`app-mcp-bridge` の `docs/tech-debt.md` #3〜#6）: `seq` を書き込みの前提として調べる仕組みと `conflict`、接続状態と呼び出しを画面に知らせる仕組み、schema の必須・型・範囲の検査、アプリが 2 つ開いているときの選び方。設計の下書きと試作を `app-mcp-bridge` のブランチ `contract-next` で進める（ユーザー、2026-12-25: 作業を先に進める）。採用と公開はユーザーが決める。
- 2026-12-25: S4 の実装と検査が済み、`app-mcp-bridge` 0.2.0 の候補とした（手元のブランチ `contract-next`、`190a414`。`main` へは未取り込み、未 push、未公開）。入れたもの: 書き込みの前提（`seq` と `conflict`）、引数の検査（`checkParams`、`apiParamProblems`）、アプリの選択（`chooseTool`）、違うバージョン同士の接続のテスト。画面の印の仕組みは入れず、README の例だけにした。`harness check --full` は 7 件通過、最新の npm での `check:pack` と漏えい検査（全履歴）も通過。決定とレビューの指摘は同リポジトリの `docs/plans/completed/contract-next.md`。
- （2026-12-25 時点。今は「現在地と次の一手」が優先）再開するとき（上から順に）: (1) 0.2.0 の push と npm への登録の承認をユーザーにもらう。もらったら `contract-next` を `main` に取り込み、`docs/releasing.md` の手順で進める。公開後に `test/version-compat.test.ts` へ 0.2.0 を足す。(2) ユーザーが silverbox の設定をオンにしたら、Claude Code に登録し、写真を見る、露出を変える、戻す、古い `seq` が断られる、の順に確かめる（登録と試し書きは承認済み、2026-12-25）。その後に Claude Desktop。(3) silverbox が 0.2.0 を使うか（`conflict` の理由の名前と、返事から今の `seq` を外す件を含む）は silverbox のセッションがユーザーに確かめる。(4) render-riff を 0.2.0 に上げ、両方のアプリで使ってから契約を固定する（1.0.0）。
- 2026-12-26: `app-mcp-bridge` 0.2.0 を npm に公開した（ユーザーの承認。`main` の `7d9e0b6`）。npm から入れ直して動作を確かめ、違うバージョン同士の接続のテストに 0.2.0 を足した（`8af3906`、39 件通過、同日に push 済み）。上の「再開するとき」の (1) は済み。次は (2) から。
