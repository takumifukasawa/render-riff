# docs 索引

このプロジェクトの永続事実の正本。エージェントも人間も、まずここを読んで必要な doc だけ開く。
索引に無い doc は「存在しないもの」として扱われるので、doc を足したら必ず行を足す（`harness gc` が食い違いを検知する）。
下の表の場所は雛形の既定で、**この索引が正**。既に別の場所にある doc（例: 既存の仕様書）は移さなくてよく、ここに行を足せば流儀どおりになる。
リポジトリの外（チャット・会議・頭の中）にある知識は、ここに書き戻すまで「存在しない」。

| doc | 何が書いてあるか | 更新するタイミング |
|---|---|---|
| [handoff.md](handoff.md) | 現在地。何が済み / 何が途中 / 次の一手 / 順序制約。active な plan への入口 | セッション終了時（session-handoff） |
| [checks-by-people.md](checks-by-people.md) | 人が確かめること（試用、目視、実機）の手順と未確認の項目 | 人の確認が要る物を取り込んだ時、確認が済んだ時 |
| [architecture.md](architecture.md) | モジュール境界・依存の向き・機械的に強制している不変条件と、その強制手段 | 境界や不変条件を変えた時 |
| [web-dev.md](web-dev.md) | ブラウザで開く開発版（`npm run dev:web`）の仕組み、使えない機能、IPC を足すときの手順 | ブラウザ版の範囲や仕組みを変えた時 |
| [plans/](plans/README.md) | 数セッションに跨る作業の計画。進捗・決定ログ込み。`active/` と `completed/` | 着手前に作り、進めるごとに追記 |
| [decisions/](decisions/README.md) | 決定記録（採用案・落選案・理由） | 何かを決めた時 |
| [learnings.md](learnings.md) | 踏んだ罠と対処。ハーネスへ昇格する候補の溜まり場 | 罠を踏んで解決した直後 |
| [tech-debt.md](tech-debt.md) | 既知の負債と返済状況。gc と定期リファクタの対象 | 負債を作った時・返した時 |
| [references/](references/README.md) | 依存ライブラリの仕様抜粋など、外部知識をリポジトリに持ち込んだもの | 外部知識に依存する判断をした時 |
| [spec/](spec/README.md) | 何を作るかの唯一の正。受け入れ条件はここに | 合意が変わった時（会話ではなくここに書き戻す） |
| [../sketches/README.md](../sketches/README.md) | サンプルプロジェクトの利用者向け説明（現在は Timeline のみ。他の利用者向け文書は無い） | Timeline の機能を変えた時 |
| [roles/](roles/README.md) | 長期タスクの役割分担（統括 / 実装 / レビュー / 機械検査） | 役割の責務を変えた時 |
| [rules/](rules/README.md) | パス限定の規律（サブディレクトリ `AGENTS.md`）の一覧 | 規律を足した時 |
| [design/](design/README.md) | デザインガイドライン。共通の規則は `node_modules/vernia-ui/guidelines/`、`render-riff.md` はこのプロジェクトの差分 | 見た目や操作の規則を決めた時 |

<!-- プロジェクト固有の doc はこの下に追加する。例:
| generated/db-schema.md | スキーマの生成 doc。checks.sh が再生成する | 自動 |
-->

## プロジェクトのスキルと補助スクリプト

| スキル | 何をするか | スクリプト |
|---|---|---|
| `worktree-task`（`.agents/skills/` と `.claude/skills/` に同じ内容。検査 "project skills mirrored"） | 実装役 1 体ぶんの Orca worktree を作る・準備する・取り込む・消す。競合時の分担 | `scripts/agent/wt-new.sh`, `wt-setup.sh`, `wt-merge.sh` |
| MCP ブリッジ（F7、決定 0021） | 起動中のアプリを AI から操作する（`.mcp.json` から使う。シェルからは `node --import tsx tools/rr-mcp/src/cli.ts --call <method> [json]`）。アプリは起動しない | `tools/rr-mcp/` |
| `dev-run` | アプリを背景モードで起動し、ログの印まで待って確かめ、自分のプロセスだけ止める。フォーカス奪取も見る | `scripts/agent/dev-run.sh` |
| （スキルなし、決定 0039） | 実装役の transcript から turn 数・context・token のコストを集計する（次の slice で手順の効果を比べる） | `scripts/agent/transcript-tokens.py` |
