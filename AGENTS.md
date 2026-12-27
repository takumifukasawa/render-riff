<!-- harness:begin v=2.24.0 -->
# エージェント運用の共通ルール（agent-harness 管理領域）

このブロックは agent-harness が管理する。直したい場合は直してよいが、`harness diff` で差分を確認し上流へ戻すこと（詳細: `.agents/skills/harness-maintain/SKILL.md`）。
プロジェクト固有のことは、このブロックの**外**に書く。

## 地図（まず索引を読み、必要な doc だけ開く）

| 知りたいこと | 場所 |
|---|---|
| 何がどこにあるか | `docs/README.md`（索引） |
| いま何が済み・何が途中・次は何か | `docs/handoff.md` |
| 数セッションに跨る作業の計画・進捗・決定ログ | `docs/plans/active/`（完了後は `completed/`） |
| モジュール境界・依存の向き・機械的に強制している不変条件 | `docs/architecture.md` |
| なぜそう決めたか（採用案と落選案） | `docs/decisions/` |
| 過去に踏んだ罠と対処 | `docs/learnings.md` |
| 既知の負債 | `docs/tech-debt.md` |
| 依存ライブラリ等の外部知識の抜粋 | `docs/references/` |
| 何を作るか（唯一の正） | `docs/spec/` |
| 長期タスクの役割分担（統括 / 実装 / レビュー / 機械検査） | `docs/roles/` |
| 長期タスクの機械可読な進行状態 | `.harness/state/progress.json`, `stages.json`（gitignore。レポートも含め `git add -f` でコミットしない。`doctor` が FAIL にする） |
| 特定ディレクトリだけに効く規律 | そのディレクトリの `AGENTS.md`（一覧: `docs/rules/README.md`） |

表の場所は雛形の**既定**。プロジェクトが別の場所を使うなら `docs/README.md` の索引にそう書く。**索引が正**で、索引にある限り「流儀と違う」とは扱わず、置き場を変える提案もしない。
`docs/` がこのプロジェクトの永続事実の正本。エージェント固有のメモリ機能には「docs のどこを見るか」だけを残し、事実そのものは docs に書く。
**リポジトリに無い知識は存在しない**: チャット・会議・口頭で決まったことは、docs に書き戻すまで「決まっていない」とみなす。

## セッションの入口と出口

- 作業を始めるとき（質問に答えるだけなら不要）: `.agents/skills/session-catchup/SKILL.md` の手順で現在地を掴む。全 doc を頭から読まない。スキルや `.harness/scripts/` が無ければ配布物が未インストール（clone 直後など。コミットしない）なので、`harness install` を回す。
- 終了時・`/clear` 前・長い区切り: `.agents/skills/session-handoff/SKILL.md` の手順で `docs/handoff.md`（計画のある機能ブランチの上ではその計画）を更新し、`harness status` の結果を報告する。

## 検証と報告

- 実装後は `harness check --since auto`（`.harness/scripts/check.sh`。このタスクで変わったファイルに関係する検査だけが回る。起点は既定ブランチから分かれた点か、既定ブランチの上ならコミットしていない変更。始めに `git rev-parse HEAD` を控えたなら `--since <その ref>`）を回す。これが「完了」の客観条件。ここで落ちた検査は自分の変更のせいとして直す。例外は、差分に関係なく毎回全体を見る検査（`on` の無いもの）の失敗のうち、`docs/tech-debt.md` に既知の失敗として載っているものだけで、これは切り分けずに完了報告に 1 行書く。続けて `--full` を回すとき（push の直前など）は `--since auto` を省く（`--full` が同じ検査を含む）。全部回す `harness check --full` は、計画の最終レビューの前とリリースの前、それに push の関門が求めたとき（`checks.sh` に `PUSH_FULL_CHECK=always` があるプロジェクト）に回す。`--full` が通った後に中身を変えていなければ回し直さない。検査の後にテストだけを直したときは、直したテストと数秒で終わる検査（整形・lint・型）だけを回し直す。`--since auto` の検査をもう一度回すのは製品のコードを変えたときだけ。
- 振る舞いを変えたらテストを足す（バグ修正は再現テストから）。テスト基盤が無い・書けないときは足さずに完了報告へ理由を 1 行書く。確認は求めない。
- 結果は出力ごと報告する。失敗はそのまま伝え、スキップした検査は明言する。
- 検査を通すためにテストや検査そのものを弱めない。必要なら理由を `docs/decisions/` に残して人間に判断を委ねる。
- 検査のエラー文に修復手順が書かれていれば、それに従う。書かれていなければ、直した後に検査側へ修復手順を足す（同じ迷いを二度させない）。

## 計画と長期タスク

- 数セッションに跨る作業は、着手前に `docs/plans/active/<slug>.md` に計画を書く（目的・受け入れ条件・タスク分解・決定ログ・進捗）。
- 進捗と途中の決定は計画ファイルに追記する。会話に残さない。完了したら `docs/plans/completed/` へ移す。
- 1 セッションに収まらない大きなタスクは `.agents/skills/task-orchestrate/SKILL.md` の手順で進める（統括は自分で実装せず、実装は 1 タスク 1 体、検査は機械で。独立したタスクはスレッド = worktree ごとに並行で進める。役割の定義は `docs/roles/`）。
- 機械可読な進行状態は `.harness/state/` に置く。確定したことは spec / docs / コードに書き戻し、JSON には未確定だけ残す。

## 記録の作法

- 決定は「採用案・落選案・理由」の 3 点を `docs/decisions/` に書く。落選理由は再浮上時に効く。
- ユーザーと合意した仕様変更は、会話に残すのではなく spec や docs に**書き戻す**。
- 相対日付（「先週」「今日」）は絶対日付に直す。
- `docs/learnings.md` に書くのは、コードや git log から導出できない罠と対処だけ。「再発したらまず X を見る」の形にする。

## やらないこと

- 破壊的な git 操作（`push --force`、push 済みの履歴の書き換え、取り込んでいないブランチや未コミットの変更がある worktree の削除、リモートのブランチの削除）を指示なしに行わない。自分のセッションで作り、取り込みまで終えた worktree とブランチは、聞かずに片付けて報告する（`git worktree remove` と `git branch -d` だけを使う。断られたら `--force` や `-D` にせず残す）。自分が裏で起動したもの（開発サーバー、監視など）も、報告して終える前に PID を指定して止める（利用者が見るために残すなら、報告に書く）。push していないコミットは書き換えてよい（push 前のレビューで直すときなど）。push の関門が止めた push を `--no-verify` で通したり、`!` やターミナルで打つよう利用者に案内したりせず、止めた理由を直す。push してよいかを聞くのは、検査とレビューを済ませた後の 1 回にする。公開リポジトリなら未登録の固有名詞の候補も先に出し、新しく公開される語を添えて聞き、了承を受けてから記録を付ける。利用者が自分の指示ファイルや `AGENTS.md` で push を先に承認していれば、関門を通ったものは聞かずに push して報告する。秘密情報や、外に出してよいか迷う名前が見つかったら push せず、場所と直し方の案を示して聞く。
- 秘密情報・個人情報・機械識別子（端末の UDID、署名のチーム ID、端末名、LAN の IP。形では見分けられず機械では止まらないので、環境変数か実行時の取得にし、実装役への指示にも実物を書かない）をコミットしない。コミットメッセージにもコミットするファイルにも、claude.ai のリンク（`Claude-Session:` の行のセッションの URL、Artifact の URL など）を入れない（公開されうる履歴に ID が残る。Remote Control や Artifact を使うと付けるよう指示されることがある。push の関門が止める。前からファイルに残っているものは `doctor` が WARN で挙げるので、新しいコミットで外す。`Co-Authored-By:` は付けてよい）。
- ハーネス管理ファイル（`.harness/manifest.json` に `managed` と記録されているもの）を黙って改変したまま放置しない。
<!-- harness:end -->

# プロジェクト固有のルール

<!-- ここから下はプロジェクトが書く。目的、ディレクトリ構成、ビルド/テストコマンド、規約、やらないこと -->

## Project rules (render-riff)

- **Electron must never take focus during agent work.** Launch it ONLY through the app's own entry points: `npm run dev` / `npm run dev:bg`, the e2e fixtures / `apps/desktop/e2e/run-check.sh`, `scripts/smoke-packaged.sh`, `scripts/measure.mjs`. Three layers keep it in the background: (1) on macOS these launchers run an `LSUIElement=true` copy of the Electron bundle (`scripts/electron-bg.mjs`, built by `postinstall` into `node_modules/.cache/render-riff/electron-bg/`; the packaged smoke patches a temp clone of the built .app), so macOS never activates it at launch; `npm run dev` uses the copy only in background mode, so a human outside Claude Code is unchanged; (2) the app's background mode (`CLAUDECODE` set or `RENDER_RIFF_BACKGROUND=1`) sets `app.setActivationPolicy('accessory')` and `showInactive`; (3) window ordering: `showInactive` does not activate the app but still orders the window above the user's windows on macOS, so background mode creates the window off-screen (right of every display, frameless + `enableLargerThanScreen` so macOS does not clamp it back) and appends Chromium switches that keep an occluded window rendering at full rate (`window-options.ts`). Never start Electron directly (`npx electron <file>`, ad-hoc main scripts, `open RenderRiff.app`, custom "hidden window" launchers): they bypass both layers and steal focus from the user. To look at a package example, use a dev flag inside the app or rely on tests. Suspect a steal? `bash scripts/frontmost-watch.sh -- <command>` samples the frontmost app AND the owner of the topmost on-screen window every 50 ms (exit 3 when either becomes Electron/RenderRiff).
- Never put machine identifiers (device UDID / CoreDevice id, signing team id, device name, LAN IPs) into code, commits or implementer prompts; resolve them at runtime (`scripts/resolve-device.mjs`, `RENDER_RIFF_DEVICE`). The leak-audit hooks need a gitignored `.public-check.local` on each machine.
- New code uses plain data + functions, not classes (`type X = {...}`, `createX()`, `execX(x, ...)`): functions tree-shake and minify better (user preference, 2026-11-27). Existing classes are converted when a task touches them, or by a dedicated task.
- Tests (check-tuning, decision 0039): write each test in the cheapest layer that can prove it (decision 0027: pure logic -> vitest next to the code; e2e only for cross-window / GPU / Electron wiring). While implementing, run one file and read only the failing lines: `npx vitest run <file> > "$TMPDIR/t-<ID>.log" 2>&1; echo rc=$?; grep -nE 'FAIL|Error|✗' "$TMPDIR/t-<ID>.log" | head -20`. One e2e spec alone, no smoke: `E2E_ONLY_SPECS=1 bash apps/desktop/e2e/run-check.sh e2e/<name>.spec.ts > "$TMPDIR/e-<ID>.log" 2>&1; tail -5 "$TMPDIR/e-<ID>.log"`. The task check at the end is `E2E_CHANGED_SPECS_ONLY=1 bash .harness/bin/harness check --task <ID> --since <start_commit>`.
- Parallel worktrees: create/remove with the Orca CLI; give each worktree its own Cargo `target` (do not symlink the main repo's). Use the `worktree-task` skill (`scripts/agent/wt-new.sh` / `wt-setup.sh` / `wt-merge.sh`) instead of hand-built orca / merge command lines; launch the app for a look with the `dev-run` skill (`scripts/agent/dev-run.sh`).
