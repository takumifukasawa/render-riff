# learnings — 踏んだ罠と対処

<!-- 書くのは「コードや git log から導出できないこと」だけ。
     形式は「症状 → 原因 → 対処（再発したらまず X を見る）」。日付は絶対日付。
     プロジェクト非依存のものには [harness候補] を付ける。harness-maintain が昇格を検討する。
     昇格先の優先順位: 検査スクリプト（check.sh）> スキル > AGENTS.core.md の文章 -->

## YYYY-MM-DD 例: タイトル
- 症状:
- 原因:
- 対処 / 再発したら:

## 2026-11-25 Sandboxed preload silently fails with "Unexpected token 'export'"
- Symptom: renderer console shows `SyntaxError: Unexpected token 'export'` with empty source; `window.api` missing. Main-process log looks clean.
- Cause: root/app `package.json` has `"type": "module"`, so electron-vite emitted the preload as ESM (`index.mjs`). A `sandbox: true` preload runs as a classic script.
- Fix / if it recurs: preload is built as CJS (`out/preload/index.cjs`), guarded by `apps/desktop/src/main/preload-build.test.ts`. Renderer console is only visible with `ELECTRON_ENABLE_LOGGING=1 npm run dev`.

## 2026-11-25 Electron binary missing after npm install
- Symptom: `electron` package installed but the binary is not downloaded.
- Fix: run `node node_modules/electron/install.js` once after a fresh clone/install.

## 2026-11-25 Parallel implementers in git worktrees need setup
- Symptom: in a fresh `.claude/worktrees/*` worktree, `harness check` fails `doctor` (harness distribution files are gitignored) and the WASM build is missing.
- Fix: in the worktree run `npm ci`, `node node_modules/electron/install.js`, symlink `.tools` and `target` to the main repo, and copy `.harness/bin` + `.harness/scripts` (or run `harness install`). Judge `doctor` in the main tree after merging.

## 2026-11-25 Agents/tests must launch Electron in background mode
- Symptom: every `npm run dev` by agents/self-tests/E2E activates the app and steals the user's focus.
- Fix: launch with `RENDER_RIFF_BACKGROUND=1` (`npm run dev:bg`); see the flags table in docs/architecture.md. Plain `npm run dev` is also background when `CLAUDECODE` is set (inherited from Claude Code agent shells); a human who wants the window in front from such a terminal sets `RENDER_RIFF_BACKGROUND=0`.

## 2026-11-25 Vite env flags only tree-shake with dot access
- Symptom: test hooks (`window.__renderRiffTest`) were present in production bundles, disabled only at runtime (found by the packaged smoke assertion, F3).
- Cause: `import.meta.env['VITE_X']` (bracket access) is not statically replaced, so the guarded dynamic import stayed in the bundle.
- Fix / if it recurs: use `import.meta.env.VITE_X` (dot access) for build-time flags guarding dev/test code; `scripts/smoke-packaged.sh` fails if `__renderRiffTest` appears in the package.

## 2026-11-25 Final review caught a bug the e2e missed
- A superseded valid revision could still go live when a newer revision failed at compile; e2e 5b asserted only the visible diagnostics, not `computeRevision`.
- If it recurs: assert the engine's active revision, not just the UI, in ordering tests.
