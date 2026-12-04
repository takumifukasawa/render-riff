# handoff — 現在地

<!-- 最終更新は絶対日付で。session-handoff が更新し、session-catchup が最初に読む。 -->

最終更新: 2026-12-04

## いま何をしているか（1〜3 行）

段階4 の試用後の作業（UI 再設計 UI03-UI12、エディターの応答性 RF01-RF04、1 エンジン複数ビューの spike SV01）まで `stage4` に merge 済み（2026-12-01）。decision 0018 は採用だが**実装は保留**（ユーザー 2026-12-01「実装はちょっと待って」）、Q156 が未回答。2026-12-04 に harness を 2.3.1 に更新（0d4796e）。push は未（`origin/stage4` より先のコミットがある）。計画: [plans/active/stage4-render-pipeline.md](plans/active/stage4-render-pipeline.md)、[plans/active/ui-redesign.md](plans/active/ui-redesign.md)。

## 状態

| 項目 | 状態 | 出典 |
|---|---|---|
| 段階1〜3 | 完了・push 済み（main） | plans/completed/ |
| 段階4 | 4a / 4b / 4c、試用後の作業、最終レビュー修正（RV / PF）、UI kit（0017、UI03-UI12）、応答性（RF01-RF04）、SV01 spike が `stage4` に merge 済み。残りは T408 と backlog（T419 / T420）、SV02-SV07（保留） | 計画の Tasks 表と決定ログ、decisions/0011-0018 |
| 未 push のコミット | あり | `git log --oneline origin/stage4..HEAD` |
| harness | 2.3.1。pre-commit の入口をコミット済み。実装後の検査は `harness check --since auto` | `bash .harness/bin/harness status` / `doctor` |
| プロジェクトのスキル | `worktree-task` / `dev-run`（`scripts/agent/`）。汎用版は agent-skills の PR #2（`parallel-worktree-task` / `skill-candidates-from-logs`、レビュー待ち） | `.agents/skills/`、docs/README.md |

## NEXT（依存順）

1. **Q156 の回答待ち**（0018 の追補）: 出力を守る（Q155 の理由 e）ために、B（エディターのレンダラーが落ちると出力も落ちる）をやめて今の別プロセス出力 + エンジンが描くギズモ（SV02 だけ）にするか。回答と「実装してよい」の合図が来るまで SV02 以降に手を付けない。
2. push: `harness check --full` → `push-gate.sh --stamp`（ユーザーが確認）→ ユーザーが `! git push`。エージェント自身の stamp は分類器に拒否される。
3. 既存の worktree（`webgpu-webgl2`、ロック中の `.claude/worktrees/agent-a798…`）は harness 2.0.0 より前の分岐。使い続けるなら `stage4` を取り込んでから各 worktree で `harness install`。要らなければユーザーに確認して片付ける。
4. 残り: T408（LiMixer とのルック比較、人間）、frame-debugger.spec の Q96 判定（相対ルール案）、project.ts resolveOnce の同期 stat、プロジェクターでの配置の確認、Windows のメニューバーの目視。
5. 後で決める: HTML デモ / Web Player（0015 Open、Q72-Q75）、スクリプト（Q55）、拡張の付け外し、タイムライン、Niagara 風 / マテリアルのノードグラフ、native wgpu（0018 Q155）。

## 未確定事項（人間の判断待ち）

- Q156（0018）: 上の NEXT 1。SV02 以降の実装開始もユーザーの合図待ち。
- Q157（相談中、2026-12-01）: ユーザーは「Electron はブラウザベースなので重いのでは」と気にしている。提案は、製品コードを変えない比較 spike（同じシーンを native wgpu と Electron の WebGPU で: 入力→画面の遅れ、描画命令が多いときの CPU、メモリ・起動、長時間のフレームの乱れ。同じ wgpu コードを wasm でブラウザでも動かす手間も）。これまでの測定では重さの原因はエディターの main thread（RF04）で、出力は CPU 約 1 ms / GPU 約 6.5 ms。wgpu は wasm32 + ブラウザの WebGPU にも書き出せる（一般知識、未確認）。回答待ち。

- Q34（2026-11-28 回答: 一旦 ok）: エディターと同じディスプレイでも手動の全画面を許す（戻すのは出力をクリックして Cmd+Shift+F）。decision 0011 #5 に記録。
- 同梱フォント（保留と決定済み。テーマ作成時に選ぶ）。
- フォグ / FXAA の出所は確認済み（2026-11-27）: FXAA は catlikecoding の FXAA チュートリアルに沿った実装（コードは MIT-0、本文は CC BY-NC-SA 4.0）と Simon Rodriguez のブログ記事（ライセンスの記載なし）、NVIDIA の白書が出典。フォグは Kayac のブログ、hiryma/UnitySamples（MIT）、hikita12312 さんのはてなブログ（ユーザーのブログではない、ライセンスの記載なし）が出典。段階4 では、どちらもアルゴリズムから書き直す。
- Naga 改修を上流に送るか。CSS ライブ編集を入れるか。

## 運用メモ

- Electron は Claude Code から起動すると、LSUIElement の複製（`scripts/electron-bg.mjs`）で裏で起動する。前面に出すなら `RENDER_RIFF_BACKGROUND=0`。
- 裏起動（`npm run dev:bg`、e2e など）のウィンドウは画面外に置かれる（T318）。ユーザーに画面を見てもらうときだけ `RENDER_RIFF_BACKGROUND=0 npm run dev` で通常起動する（前面に出るので、頼まれたときだけ）。
- worktree の中で `git stash` を使わない（stash の一覧は共有。learnings 参照）。
- clone 直後の手順はリポジトリ直下の README.md。
- 並行作業の worktree は `worktree-task` スキル（`scripts/agent/wt-new.sh` / `wt-setup.sh` / `wt-merge.sh`）で作成・取り込み・削除する。アプリを起動して確かめるのは `dev-run` スキル（`scripts/agent/dev-run.sh`）。
- コミットのたびに速い検査が約 1 分かかる（typecheck が最長）。遅すぎるなら checks.sh で fast から外すか相談する（未決）。
- 本体の作業ツリーで、ユーザーが Codex で作業していることがある。見覚えのない変更は退避する前に確認する。
