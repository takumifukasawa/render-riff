# handoff — 現在地

<!-- 最終更新は絶対日付で。session-handoff が更新し、session-catchup が最初に読む。
     今の状態・NEXT・判断待ちだけを書く。人の試用・目視・実機の項目は checks-by-people.md に 1 件ずつ書く。
     2026-12 までの詳しい経緯（縮める前の全文）: git show 76b3150c:docs/handoff.md -->

最終更新: 2027-01-01

## いま何をしているか

`stage4` の上に途中のタスクは無い。未取り込みのブランチが 1 つある: `takumifukasawa/stage3-default-open`（2027-01-01、3 commit。Stage 3 の view を既定で開く、新しいシーンの Particles を Throttle 1 で始める）。担当の session と、見た目の OK を受けたかは未確認。

backlog sweep（[計画](plans/active/backlog-sweep.md)の表が正）は、VFX の `Value` と値の表、自作のポストパス（G5）、マテリアル（F4 の M1a〜M4）、隠れた Stage 1 の描画の停止（S1H）、外部 API の仕組みの npm パッケージ化（S2c）まで `stage4` に取り込み済み。次はユーザーの試用（[checks-by-people.md](checks-by-people.md)）と push の了承。

残りのタスクは 2027-01-01 に タスク管理アプリの render-riff プロジェクトへ 29 件起票した。経緯と仕様は今までどおり docs に書く。

マテリアルと外部 API（`app-mcp-bridge`、silverbox との共通化）の統括は 2026-12-26 から `render-riff-main` のセッション。

## 状態

| 項目 | 状態 |
|---|---|
| push | `origin/stage4` は 788753b1（2026-12-25）。以後は未 push（`git log --oneline origin/stage4..HEAD`）: 不具合の修正 12 件分、アイコン、M4、ビルド版の設定の保存先（0d2410b4）、ブラウザ版（WEB1 / WEB2）、vernia-ui 0.5.1 |
| `harness check --full` | ed78ca10 で pass=25 fail=0（2026-12-26）。その後の変更（0d2410b4、ブラウザ版、vernia-ui 0.5.1 など）では回していない。push の前に関門が求めれば回す |
| 段階4 | T408（人の比較）と backlog（T419 / T420）が残り（[計画](plans/active/stage4-render-pipeline.md)） |
| F1 | slice A〜C 済み。slice D（spawn）は試用の後に決める（[計画](plans/active/f1-scripts.md)） |
| F2 Timeline | slice C まで済み（[計画](plans/active/f2-timeline.md)） |
| F5 iPhone からの操作 | 実機の計測だけが残り。済めば計画を completed/ へ（[計画](plans/active/f5-iphone-control.md)） |
| ブラウザ版 `npm run dev:web` | 外部 API まで取り込み済み（ecd653bf）。残りはユーザーの試用（[計画](plans/active/web-dev-coverage.md)、仕組みは [web-dev.md](web-dev.md)） |
| harness | 2.45.0。`docs/roles/orchestrator.md` は雛形と差がある（tech-debt の 2026-12-24）。スレッドで並行に進める前に差を写す。push の関門は `.githooks/pre-push` から呼ぶ |
| アイコン | 元は `apps/desktop/resources/icon/render-riff.svg`。直したら `npm run gen:icons`。`npm run dev` の Dock は Electron のアイコンのまま |
| agent-skills の PR #2 | `parallel-worktree-task` / `skill-candidates-from-logs`。2026-12 の時点でレビュー待ち（今の状態は未確認） |

## NEXT

互いに依存しない。

1. **ユーザーの試用**（[checks-by-people.md](checks-by-people.md)）。未 push の M4 とブラウザ版が先。指摘が出たら直す。
2. **`stage4` の push**。準備の了承済み（2027-01-01）。セキュリティのレビューは dc962221 まで済み、指摘 2 件は修正済み（ecd653bf）。非公開の名前 1 つは未 push の commit を書き換えて消した（書き換え前の先端は手元の `refs/original-20270101/`。push が済んだら消す）。残り: `pre-push.sh` が示す公開済みの名前の扱い → `push-gate.sh --stamp` と `pre-push.sh --reviewed` → push の了承。
3. **ブラウザ版の試用**: iPhone の実機接続と録画、MIDI、音声、Copy path、Finder 表示、Open in editor は未確認。
4. **試用の後に要否を決めるもの**: VX2（文字を打たずに計算）、VX4（共通関数）、G6（グラフのキャンバス）、ポストパスの P5 / P6 / P8b / 値のパネル、F1 の slice D。
5. **Timeline の後回し**（0029 / 0032 / 0033 / 0035、計画の "D (later)"）: Normalize、clip の入れ子、重み付き tangent、clip の blending、entity なしで param の key を打つ、Project パネルの rename と参照の書き換え。次の slice の実装役は 60 turn 前後に分け、指示に「Entry points」を書く（決定 0039）。`python3 scripts/agent/transcript-tokens.py <transcript>` で CA5〜CA8b（93〜125 turn、2.1〜3.5M）と比べる。
6. **負債**: tech-debt の 2026-12-22（メニューからの書き出しの短い隙間、VFX のドラッグ中に別クライアントが同じ param を変えたとき、G2c の 1M 粒子 +5% の未証明）と 2026-12-23（free-particles を 2 つ置いたときの負荷、sdf.spec A5 が全検査で 1 回だけ基準を下回った）。

保留: silverbox との連携（ユーザー、2026-12-28）。言われるまで再開せず、待ち受けも掛けない（[記録](plans/active/shared-ai-access.md)の「現在地と次の一手」）。

## 人間の判断待ち

動作（詳細は tech-debt の 2026-12-25 の項目）:

- 切り替えをキャンセルしても Play が止まる（H9）
- エディタを閉じた macOS の File メニューが効かない（H10）
- マウスで選ぶ Edit > Undo がシーンに効かない（H11）
- フォルダ一覧で行を選んで Open すると親フォルダが開く（H3 の残り）
- Timeline が動かす値の Keep（S6）
- 動かした親の下へドロップすると位置が飛ぶ

ほか:

- エディタを閉じても出力ウィンドウが描画を続ける（2026-12-28。約 20 時間で 1 プロセスの CPU 時間が約 6.3 時間、上位 3 プロセスで約 87%）。抑えるか知らせるか。本番で出力だけを使うことがあるので、自動で止めない。
- ビルド版の外部 API は既定で閉じていて、開くには起動の引数 `--render-riff-api` が要る（ビルド版では未確認）。設定画面にオン・オフを付けるかを提案し、返事待ち（2026-12-28）。
- タスク管理を GitHub issue と `.harness/state/stages.json` のどちらを正にするか（ユーザー検討中、2026-12-05）。決めたら decision に書く。
- 同梱のサンプルに `scripts/`（F1 デモ）を入れるか。今は入っておらず、packaged の smoke は自前のスクリプト 2 つを足している。
- 同梱フォント（テーマ作成時に選ぶ。それまで保留）。見た目の調整、拡張の付け外しの設計。
- Naga の改修を上流に送るか。CSS ライブ編集を入れるか。
- commit のたびの検査が約 1 分かかる。遅すぎるなら checks.sh で fast から外す（未決）。

## 決めて実装したこと（変えられる）

- 複製した範囲の中への参照は複製先を指す（SC1）。Apply した VFX モジュールは保存か外部の変更まで使い続ける（VS1）。適用できない undo は捨てて Console に出す（DA2）。値の変わらない `set` は undo に入れない（AF1）。
- macOS 以外は、エディタを閉じて見えるウィンドウが無くなったら終了する（SH1、Windows では未確認）。
- free-particles の既定は Throttle 0 のまま（ユーザー 2026-12-22、spec lidar-livecoding.md「既定オフ」）。未取り込みの `stage3-default-open` は新しいシーンでこれを変えるので、取り込むときに spec とこの行を直す。
- エディターと同じディスプレイでも手動の全画面を許す（Q34、decision 0011 #5）。
- `project.ts` の `resolveOnce` の同期 stat は直さない（2026-12-19）。直すと `projectRoot()` の呼び出し元をすべて非同期にする必要がある。起動が遅いと計測で出たら見直す。
- フォグと FXAA は、参照した記事やコード（出所は 2026-11-27 に確認）を写さず、アルゴリズムから書き直す。FXAA: catlikecoding（コード MIT-0、本文 CC BY-NC-SA 4.0）、Simon Rodriguez のブログ（ライセンスの記載なし）、NVIDIA の白書。フォグ: Kayac のブログ、hiryma/UnitySamples（MIT）、hikita12312 さんのブログ（ライセンスの記載なし）。
- native wgpu（Q155 / Q157）は別セッションで扱い、ここでは追わない。

## 消さない・触らないもの

- `refs/backup/stage4-before-redact`: 2026-12-25 の履歴の書き換え（公開しない情報を除いた）の前の先頭。**push しない。** 古い hash は `.harness/state/private/map.txt`（git 管理外）で引く。
- `~/Applications/RenderRiff.app`: ユーザーの作業用のビルド版（0d2410b4）。更新は `npm run smoke:packaged` の後に `apps/desktop/dist/package/mac-arm64/RenderRiff.app` を複製する。使用中なら入れ替える前に聞く。設定は `~/Library/Application Support/RenderRiff` で、開発版（`@render-riff/desktop`）と分けた（実際に分かれたかは未確認）。
- `sketches/timelines/timeline.timeline.json` / `timeline-2.timeline.json`: ユーザーのファイル。commit しない（`.git/info/exclude` で無視。アプリが書式を戻すと `--full` の format が落ちる）。ルートの `tasks.json` も同じく無視。
- 破棄した `sketches/default/acceleration.glsl` の差分は `.harness/state/reports/user-acceleration-glsl.patch`、不具合の調査の報告は `.harness/state/reports/HUNT-*.md`（どちらも git 管理外）。

## 運用メモ

- Electron は Claude Code から起動すると裏で、画面外のウィンドウで動く。ユーザーに見てもらうときだけ `RENDER_RIFF_BACKGROUND=0 npm run dev`（前面に出るので、頼まれたときだけ）。ユーザーのために起動した開発版は、区切りで止めるかを聞く。
- 実装役の検査は `E2E_CHANGED_SPECS_ONLY=1 harness check --task <ID> --since <start>`（決定 0039）。`--full` は最終レビューとリリースの前。e2e は機械全体で 1 本ずつ動く（`scripts/e2e-lock.sh`）。全体の秒は `node scripts/e2e-report.mjs`。
- A7（grade）の揺れが再発したら、次の e2e が上書きする前に `apps/desktop/e2e/.reports/last-report.json` を退避する（tech-debt の A7 の項）。
- `.harness/state/` の `progress.json`（F2 の X1 のまま）と `stages.json`（済みでも `todo` が残る）は、作業の位置に使わない。計画の表と git log で見る。F7 と段階4 の state は `archive-f7/`、`archive-stage4/`。
- worktree は `worktree-task` スキル、起動の確認は `dev-run` スキルを使う。worktree の中で `git stash` を使わない。
- 本体の作業ツリーで、ユーザー（Codex）やほかのセッションが作業していることがある。見覚えのない変更は退避する前に確認し、commit は `git commit -- <自分のパス>` で行う。
- `git branch -D` と `git reset --hard` は、実行のたびに確認のダイアログが出る。公開文の検査（leak-audit の `gh` 投稿 hook）は必須で、 `~/.claude-personal/settings.json` に接続済み。
- Task Board のタスクはリポジトリの外（`~/.task-board/tasks/`）。
