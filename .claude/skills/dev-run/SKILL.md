---
name: dev-run
description: render-riff のアプリ（Electron）を背景モードで起動し、ログに目的の行が出るまで待って、その行とエラーだけを見て、起動したプロセスだけを止める。フォーカスを奪っていないかも同時に見る。scripts/agent/dev-run.sh を使い、npm run dev & / pkill を手で組まない。発火例 - "アプリを起動して確かめて", "dev で動かしてログを見て", "セルフテストを回して", "実アプリで動作確認", "コンソールにエラーが出てないか", "run the app", "VITE_XXX=1 で起動して"。e2e で確かめられることは e2e（apps/desktop/e2e/run-check.sh）を優先する。
---

# dev-run — アプリを裏で起動してログで確かめる

AGENTS.md のプロジェクト規則のとおり、Electron は**アプリの入口からだけ**起動する（`npx electron`、自作ランチャ、`open RenderRiff.app` は禁止）。このスキルは入口 `npm run dev:bg` を包むだけ。

## 使い方

```bash
S=<session scratchpad>   # ログはスクラッチパッドに置く
bash scripts/agent/dev-run.sh --until '<終わりの印の正規表現>' [--grep '<見たい行の正規表現>'] \
  [--timeout 60] [--log $S/dev.log] [VITE_FLAG=1 ...]
```

- `--until` の行が出たら終了。`--grep` を省くと `--until` と同じ行を表示する。`Error` / `error:` を含む行はいつも表示する（先頭 40 行）。
- 渡した `VAR=value` は起動環境に入る（`RENDER_RIFF_BACKGROUND=1` と `ELECTRON_ENABLE_LOGGING=1` は常に付く）。
- 止めるのは自分が起こしたプロセス木だけ。ユーザーの dev や他の worktree の e2e を `pkill -f` で巻き込まない。

終了コード: 0 = 印が出た / 3 = Electron / RenderRiff が前面に来た（フォーカス奪取。`bash scripts/frontmost-watch.sh -- <command>` で 50 ms 単位に確かめ、`window-options.ts` と `scripts/electron-bg.mjs` を見る）/ 4 = 時間切れまたはアプリが先に終了（`tail -50 <log>` で原因を見る）。

## よく使う印

| 目的 | フラグ | `--until` / `--grep` |
|---|---|---|
| 一通りのセルフテスト（描画・ライブ編集・粒子） | `VITE_RENDER_RIFF_SELFTEST=1` | `'selftest\] done'` / `'selftest\]'` |
| シェーダーコンパイラが読めるか（起動直後のエラー確認にも） | `VITE_COMPILER_SMOKE=1` | `'wgslLen'` |

ほかのフラグは `grep -rhoE "VITE_[A-Z0-9_]+" apps/desktop/src | sort -u`。

## 注意

- 負荷が高い（`uptime` の load average がコア数を大きく超える）と fps が落ちて印まで届かないことがある。時間切れを不具合と決めつけず、`--timeout` を延ばすか負荷が下がってからやり直す。
- 新しい worktree では先に `bash scripts/agent/wt-setup.sh`（WASM が無いとコンパイラのホストが落ちる）。
- 画面を見る必要があるときもこのスクリプトで起動する。手動起動やスクリーンショットでは既定の userData を使わない（`--user-data-dir` を分ける）。
