---
name: worktree-task
description: render-riff の統括が、実装役 1 体ぶんの作業を Orca worktree で回す定型（作成 → 実装役への指示 → マージ → 削除）。スクリプト scripts/agent/wt-new.sh / wt-setup.sh / wt-merge.sh を使い、手で orca / git merge を組み立てない。発火例 - "このタスクを worktree で実装させて", "並列で実装役を起こして", "実装役のブランチをマージして", "worktree を片付けて", "T123 をマージ", "マージが競合した", task-orchestrate の §2 で実装役を起動・取り込むとき。
---

# worktree-task — 1 タスク = 1 worktree を作って、取り込んで、消す

task-orchestrate（管理ファイル）の §2 を、このリポジトリの道具立て（Orca、Electron、WASM、harness）で具体化したもの。
統括は main checkout か、linked worktree（`git worktree list` の 2 つ目以降）のどちらからでも動かせる。スクリプトは実行した worktree（`git rev-parse --show-toplevel`）を「統括の worktree」とみなし、その現在のブランチを base・マージ先にし、その `.harness/state` と `node_modules` を使う。orca の `--repo` は共通 git dir の親（main のリポジトリ）。統括の worktree 自身をタスクとしてマージ・削除することは拒否する。**統括は実装しない**のは task-orchestrate と同じ。

## 1. 起こす前に（並列にするとき）

- 各タスクが触るファイルを並べる。`apps/desktop/src/renderer/src/host/*` や同じ e2e spec を 2 タスクが同時に作り替えるなら並列にしない（docs/learnings.md「Parallel tasks that all edit the render host re-conflict」）。
- 負荷を見る: `uptime` の load average が論理コア数を大きく超えるなら、並列数を減らす（検査が時間切れで落ちる。learnings「Checks flake under machine load」）。

## 2. 作る

```bash
bash scripts/agent/wt-new.sh <name> <TASK_ID> [base-branch]   # base の既定は今のブランチ
# → harness task start <TASK_ID> も叩く。最後の行: path=... branch=... start_commit=...
```

`stages.json` の該当タスクを `in_progress` にし、`start_commit` を書く（task-orchestrate §2.1）。

## 3. 実装役への指示

共通規則は `.harness/state/instructions/<plan>-common.txt`（gitignore。スクラッチパッドは再起動で消えるので、ここが正本。learnings「Implementer instruction files in the scratchpad vanish」）に置き、指示文はそれを読ませる + タスク固有の欄だけにする。雛形: [prompt-template.md](prompt-template.md)。

- 機械識別子（端末 UDID・チーム ID・端末名・LAN IP）と claude.ai のリンクを指示文に書かない。
- 実装役は `subagent_type: implementer`、1 タスク 1 体、毎回新しく起こす。

## 4. 取り込む

戻ってきたら、task-orchestrate §2.3 の完了判定（検査・git・状態を自分で見る）をしてから:

```bash
bash scripts/agent/wt-merge.sh <name> <TASK_ID> "<マージの題: 何が入ったか 1 行>"
```

スクリプトがやること（手で組み立てない理由もここ）:
- 拒否して止まる: 統括の worktree に未コミットの変更がある（main checkout から動かすときは main checkout）（ユーザーや Codex のものかもしれない。**動かす前にユーザーに聞く**。stash / checkout / reset で消さない）、worktree に未コミットの変更がある、取り込むコミットが無い、マージが既に開いている。
- worktree の `.harness/state/task-scope.json`（このタスクの最終スコープ）を `.harness/state/reports/<TASK_ID>-scope.json` へ写し、「declared vs actual」（ブランチの変更のうち `paths` のどれにも合わないファイルと宣言済み `areas`）を表示する（情報のみ。失敗させない。`task-scope.json` が無いタスクでは何も出ない）。統括はマージメッセージ（題の後の本文）に最終スコープを `Test-Scope: areas=[...] paths=[...]` の 1 行で書く。
- 実装役の report を worktree から統括の worktree の `.harness/state/reports/` へ写す（無ければ）。
- `git merge --no-ff`（`Merge <TASK_ID>: <題>` + Co-Authored-By。別のモデル名にするなら `RR_COAUTHOR="..."`）。
- **マージが成功して MERGE_HEAD が無いときだけ**、`package-lock.json` が変わっていれば `npm install`、`crates/` が変わっていれば `bash scripts/build-wasm.sh`（どちらも失敗したら worktree を残して止まるので、直してから `--finish`）、Electron 本体の確認、`orca worktree rm --force --delete-branch`、`harness task done`。マージとワークツリー削除を 1 行に繋がない（learnings「Do not chain merge and remove」）。

終了コード: 0 = 取り込み・片付け済み / 2 = 競合（worktree とブランチは残してある）/ 1 = 取り込む前に拒否（理由を表示）。

0 のあと、取り込み後の検査は**マージで競合を解いたときだけ**回す（`bash .harness/bin/harness check --since <取り込む前の HEAD>`、結果は自分で見る）。競合なしの取り込みは、実装役の `--since` と、後で回す `--full` が同じものを見るので省く。`--full` は最終レビューの前とリリースの前だけ（harness 2.8.0 から push には要らない。レビューの修正の後は `--since` で、次の `--full` にまとめてよい）。ユーザー 2026-12-09: 検査で丸一日かかったため。計画ファイル（`docs/plans/active/<slug>.md`）の進捗にマージを追記してコミットする。

## 5. 競合したら（終了コード 2）

| 競合したファイル | やること |
|---|---|
| `docs/**`（plans / tech-debt / architecture / decisions など） | 統括が解く。両側の追記を残す（片方を捨てない）。削除同士の競合は両方の削除を反映 |
| `package-lock.json` | `git checkout --ours package-lock.json`、`package.json` を解いてから `npm install --no-audit --no-fund` で作り直す |
| コード・テスト | 統括は解かない。`git merge --abort` し、新しい実装役に「worktree `<path>` で `<今のブランチ>` を取り込み、競合を解き、`harness check --since <start_commit>` を通す」を渡す。戻ったら `wt-merge.sh` をやり直す |

解いてコミットしたら:

```bash
grep -rn '^<<<<<<<\|^>>>>>>>' <解いたファイル>   # 印が残っていない
bash scripts/agent/wt-merge.sh --finish <name> <TASK_ID>
```

## 6. 片付けで迷ったら

- worktree で `git stash` を使わせない（stash は全 worktree で共有。learnings「git stash inside a worktree」）。汚れた worktree は作り直す: `orca worktree rm --worktree path:<path> --force --delete-branch` → `wt-new.sh`。
- 残骸の確認: `orca worktree list --repo path:$PWD --json`、`git worktree list`、`git branch --list '*<name>*'`。
