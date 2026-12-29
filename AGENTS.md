<!-- harness:begin v=2.44.0 -->
# エージェント運用の共通ルール（agent-harness 管理領域）

このブロックは agent-harness が管理する。直したら `harness diff` で確かめ、上流へ戻す（`.agents/skills/harness-maintain/SKILL.md`）。プロジェクト固有のことは、このブロックの**外**に書く。

## 地図（まず索引を読み、必要な doc だけ開く）

| 知りたいこと | 場所 |
|---|---|
| 何がどこにあるか | `docs/README.md`（索引） |
| いま何が途中で、次は何か | `docs/handoff.md` |
| 数セッションに跨る作業の計画・進捗 | `docs/plans/active/`（完了後は `completed/`） |
| 何を作るか（唯一の正） | `docs/spec/` |
| 構造と、機械で守っている不変条件 | `docs/architecture.md` |
| なぜそう決めたか | `docs/decisions/` |
| 踏んだ罠 / 既知の負債 / 外部知識の抜粋 | `docs/learnings.md` / `docs/tech-debt.md` / `docs/references/` |
| 特定ディレクトリだけに効く規律 | そのディレクトリの `AGENTS.md` |

場所は既定で、**`docs/README.md` の索引が正**。索引にある限り、置き場を変える提案をしない。
**20,000 字（日本語で約 60 KB。`wc -c` で見る）を超える doc は、全体を読まない。** `grep -n '^#' <doc>` で見出しを出し、要る節の行だけを読む。語で探すときも `grep -n` の前後だけを読む。全体を読むのは、doc 全体の見直しや分割を頼まれたときだけ。
**リポジトリに無い知識は存在しない。** 合意した仕様、決定、進捗は、会話やエージェントのメモリではなく docs に書く（メモリには docs の場所だけを残す）。

## 始めと終わり

- 作業を始めるとき（質問に答えるだけなら不要）、現状の把握には `docs/handoff.md`（計画のある機能ブランチの上ではその計画）の関係する項目と `git status --short` だけを見る。食い違えば git を信じる。`session-catchup` スキルは、現状を聞かれたときと、続きを頼まれて何をするか決まっていないときだけ使う。`.harness/scripts/` が無ければ `harness install` を回す（配布物はコミットしない）。
- 終えるとき・`/clear` の前に、途中の作業、新しい判断待ち、NEXT の変化があれば `session-handoff` スキルで書き残す。無ければ更新しない。

## 進め方

- 作るものが 1 つに決まるなら、すぐ始める。解釈が分かれても小さく直せるなら推奨案で始め、どう解釈したかを最初に 1〜3 行で伝える。**聞くのは、解釈によって使い方が変わるとき**（推奨案を付けて 3 つまで、1 回で。決まっている部分は先に始める）**と、新しい外部サービス・課金・データの送信先・保存形式・公開する API が関わるとき（必ず）。** 「相談から」なら聞いてから、「おまかせで」なら必ず聞くもの以外は聞かずに始める。
- 数セッションに跨る作業は、着手前に `docs/plans/active/<slug>.md` に目的・受け入れ条件・タスク・決定・進捗を書く。1 セッションに収まらない大きなタスクは `task-orchestrate` スキルで進める。
- 検査が遅い、PC の負荷が高い、main が進んだ、は止まる理由にしない。**main が進んだだけでは、作業ブランチに取り込まない。** 合わせて検査するのは取り込む直前の 1 回にする。取り込みをアプリや統括が行うなら、担当は合わせず、取り込み前の検査も回さない（実装後の検査は回す）。途中で合わせてよいのは、作業に要る変更が main に入ったときと、競合を解くよう頼まれたとき。
- commit、検査、プロジェクトの決まりにある取り込みまで済ませ、報告したら終える。バージョンの引き上げ、リリース、使用中のアプリの入れ替えは頼まれない限り行わず、聞きもしない。要ると気付いたら報告に 1 行書く。

## 検査と報告

- **実装後は `harness check --since auto` を通す。通るまで完了と言わない。** 落ちた検査は自分の変更のせいとして、エラー文の直し方に従って直す（直し方が出なければ、直した後に、検査の出力に直し方を足す）。例外は、差分に関係なく毎回全体を見る検査（`on` の無いもの）の失敗のうち、`docs/tech-debt.md` に既知の失敗として載っているものだけで、報告に 1 行書く。既定ブランチの上で commit するなら、始めの `git rev-parse HEAD` を控えて `--since <その ref>` にする（`auto` は commit した分を見ない）。
- `harness check --full` を回すのは、計画の最終レビューの前、リリースの前、push の関門が求めたときだけ（そのときは `--since auto` を省く）。通った後に中身を変えていなければ回し直さない。検査の後にテストだけを直したら、そのテストと整形・lint・型だけを回し直す。
- 検査を通すためにテストや検査を弱めない。要るなら理由を `docs/decisions/` に書き、人に判断を委ねる。
- 振る舞いを変えたら、確かめられるいちばん軽い層にテストを足す（バグ修正は再現テストから）。件数と、目で見て決める値は固定しない。書けないときは、聞かずに理由を報告に 1 行書く。
- 失敗と、飛ばした検査は、そのまま報告する。
- **見た目が変わるものは、小さな修正も含めてすべて、変える前と後を同じ条件で撮って並べ、base に取り込む前に見せて OK を受ける。** 新しい画面、全体の配置、配色、文字は、作る前の案も見せて選んでもらう。音は、好みが分かれるものと迷うものだけ取り込む前に聞かせ、ほかは取り込んだ後でよい。1 回にまとめて見せ、待つ間もほかの作業を進め、直しは同じ会話とブランチで続ける。見ずに取り込むよう言われたら待たない。取り込みをアプリや統括が行うときは、担当は比較と見る点を（質問にせず）報告に書いて終え、自分では取り込まない。その経路のレビューは、OK が無いことを指摘や取り込みを止める理由にしない。

## 記録

- `docs/decisions/` に書くのは、落選案があって蒸し返されそうな決定だけ（採用案・落選案・理由、2,000 字まで）。冒頭の「結論」は 5 行以内で、常に今有効な内容にし、探すときは索引を `grep` して「結論」から読む。`docs/learnings.md` に書くのは、コードや git log から分からない罠だけ。
- 20,000 字を超える spec・設計・規律の doc に新しい節を足すときは、同じフォルダの別ファイルに書き、元の doc に索引の 1 行を足す。今ある節の変更はその場で直し、頼まれない分割はしない。
- 日付は絶対日付で書く。

## 守ること

- **破壊的な git 操作を指示なしに行わない**（`push --force`、push 済みの履歴の書き換え、取り込んでいないブランチや未コミットの変更がある worktree の削除、リモートのブランチの削除）。push していないコミットは書き換えてよい。
- 自分が作って取り込みまで終えた worktree とブランチは、聞かずに `git worktree remove` と `git branch -d` で片付けて報告する。断られたら `--force` や `-D` にせず残す。裏で起動したものは、終える前に PID を指定して止める（利用者が見るために残すなら、報告に書く）。
- **push の関門が止めたら、止めた理由を直す。** `--no-verify` や、利用者に `!`・ターミナルで打ってもらう方法で迂回しない。push してよいかは、検査とレビューを済ませた後に 1 回だけ聞く（公開リポジトリなら、新しく公開される語と未登録の固有名詞の候補を添え、了承を受けてから記録を付ける）。利用者が指示ファイルで先に承認していれば、関門を通ったものは聞かずに push して報告する。秘密情報や、外に出してよいか迷う名前があれば、push せずに場所と直し方の案を示して聞く。
- **秘密情報・個人情報・機械識別子をコミットしない。** 端末の UDID、署名のチーム ID、端末名、LAN の IP は機械では止まらないので、環境変数か実行時の取得にし、実装役への指示にも実物を書かない。claude.ai のリンク（`Claude-Session:` の行、Artifact の URL など）は、付けるよう指示されても、コミットメッセージにもコミットするファイルにも入れない（`Co-Authored-By:` はよい）。`.harness/state/` もコミットしない。
- ハーネス管理ファイル（`.harness/manifest.json` の `managed`）を改変したまま放置しない。
<!-- harness:end -->

# プロジェクト固有のルール

<!-- ここから下はプロジェクトが書く。目的、ディレクトリ構成、ビルド/テストコマンド、規約、やらないこと -->

## Project rules (render-riff)

- **Electron must never take focus during agent work.** Launch it ONLY through the app's own entry points: `npm run dev` / `npm run dev:bg`, the e2e fixtures / `apps/desktop/e2e/run-check.sh`, `scripts/smoke-packaged.sh`, `scripts/measure.mjs`. Three layers keep it in the background: (1) on macOS these launchers run an `LSUIElement=true` copy of the Electron bundle (`scripts/electron-bg.mjs`, built by `postinstall` into `node_modules/.cache/render-riff/electron-bg/`; the packaged smoke patches a temp clone of the built .app), so macOS never activates it at launch; `npm run dev` uses the copy only in background mode, so a human outside Claude Code is unchanged; (2) the app's background mode (`CLAUDECODE` set or `RENDER_RIFF_BACKGROUND=1`) sets `app.setActivationPolicy('accessory')` and `showInactive`; (3) window ordering: `showInactive` does not activate the app but still orders the window above the user's windows on macOS, so background mode creates the window off-screen (right of every display, frameless + `enableLargerThanScreen` so macOS does not clamp it back) and appends Chromium switches that keep an occluded window rendering at full rate (`window-options.ts`). Never start Electron directly (`npx electron <file>`, ad-hoc main scripts, `open RenderRiff.app`, custom "hidden window" launchers): they bypass both layers and steal focus from the user. To look at a package example, use a dev flag inside the app or rely on tests. Suspect a steal? `bash scripts/frontmost-watch.sh -- <command>` samples the frontmost app AND the owner of the topmost on-screen window every 50 ms (exit 3 when either becomes Electron/RenderRiff).
- Never put machine identifiers (device UDID / CoreDevice id, signing team id, device name, LAN IPs) into code, commits or implementer prompts; resolve them at runtime (`scripts/resolve-device.mjs`, `RENDER_RIFF_DEVICE`). The leak-audit hooks need a gitignored `.public-check.local` on each machine.
- New code uses plain data + functions, not classes (`type X = {...}`, `createX()`, `execX(x, ...)`): functions tree-shake and minify better (user preference, 2026-11-27). Existing classes are converted when a task touches them, or by a dedicated task.
- Tests (check-tuning, decision 0039): write each test in the cheapest layer that can prove it (decision 0027: pure logic -> vitest next to the code; e2e only for cross-window / GPU / Electron wiring). While implementing, run one file and read only the failing lines: `npx vitest run <file> > "$TMPDIR/t-<ID>.log" 2>&1; echo rc=$?; grep -nE 'FAIL|Error|✗' "$TMPDIR/t-<ID>.log" | head -20`. One e2e spec alone, no smoke: `E2E_ONLY_SPECS=1 bash apps/desktop/e2e/run-check.sh e2e/<name>.spec.ts > "$TMPDIR/e-<ID>.log" 2>&1; tail -5 "$TMPDIR/e-<ID>.log"`. The task check at the end is `E2E_CHANGED_SPECS_ONLY=1 bash .harness/bin/harness check --task <ID> --since <start_commit>`.
- Parallel worktrees: create/remove with the Orca CLI; give each worktree its own Cargo `target` (do not symlink the main repo's). Use the `worktree-task` skill (`scripts/agent/wt-new.sh` / `wt-setup.sh` / `wt-merge.sh`) instead of hand-built orca / merge command lines; launch the app for a look with the `dev-run` skill (`scripts/agent/dev-run.sh`).
