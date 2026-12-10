# 0025: e2e related selection for per-task checks (`harness check --since`)

Status: adopted (2026-12-09; the unmapped-app-code rule is replaced by [0027](0027-e2e-scope-areas-and-unmapped-default.md), 2026-12-10; the user agreed the same day that per-task checks may run a subset of the e2e, and that `--full` before the final review and before push stays the full run).

## Context
- A task's `harness check --since` took about 760 s, nearly all of it e2e: 92 spec files, about 277 tests, `workers: 1` (plan `docs/plans/active/check-speed.md`). In scene v6 about 40 % of the wall time went into waiting on checks.
- The e2e specs drive the BUILT app (`out-e2e/`, Electron + real WebGPU) through the UI and test hooks. A spec imports only helpers and a few types from the app source, so what a spec exercises does not follow from its imports.
- The harness's `related "<command>"` (`.harness/scripts/check.sh`) passes the changed files (that still exist) to a command under `--since`; with a deleted file, or under `--full` / a plain check, it runs the normal command.

## Decision
- `.harness/checks.sh` gives the e2e check `related "bash apps/desktop/e2e/run-check.sh"`. With arguments, `run-check.sh` asks `scripts/e2e-select.mjs` which specs to run, and passes only those to Playwright. Without arguments it runs every spec, as before.
- The selection is the union of:
  - (a) the changed spec files, and a spec whose screenshot baselines (`<spec>-snapshots/`) changed;
  - (b) the specs of each area in `apps/desktop/e2e/areas.json` whose `paths` (globs) a changed file matches, plus the specs that import a changed file (e2e helpers, followed through helper-to-helper imports; files outside the e2e folder such as `scripts/vsync.mjs`);
  - (c) the smoke set (`smoke` in `areas.json`), always.
- Safe side: every spec runs when a changed file is in `all` (e2e fixture, Playwright config, `run-check.sh`, the e2e build: `electron.vite.config.ts`, app `package.json` / tsconfig / HTML, root `package.json` / lock, the e2e launch / lock / select scripts, the WASM build, `sketches/`, Cargo files), or is app code (`appCode`: `apps/desktop/**`, `packages/**`, `crates/**`, `tools/**`) that is not a test and no area covers. Core code (render host, engine, stage-3 pipeline, the kit, styles, main's `index.ts`, preload) is deliberately left out of the areas, so a change there runs everything. Tests (`*.test.*`) and docs (`*.md`) alone give smoke + (a). TS01 (2026-12-09): `allExcept` carves files out of `all` so they go through the areas: the F1 demo seed (`sketches/scenes/f1-demo.scene.json`, `sketches/scripts/f1-demo/**`, left out of the e2e sketch root unless `{withDemo: true}`) selects `f1-demo.spec.ts`; `resources/script-types/**` is in the scripts runner area. `host/protocol.ts` and `host/engine-service.ts` stay "all" (every spec boots the engine; precise sets need an import graph).
- `run-check.sh` prints `e2e: 選んだ spec N 本（理由: ...）/ 全 92 本` (or `全 92 本を回す（理由: ...）`), fails when the files Playwright ran differ from the selected ones, and keeps 0-tests-is-a-failure, the `sketches/` guard and the machine-wide lock (CS01).
- `scripts/e2e-select.test.mjs` (vitest, no Electron) tests the rules and the real map: every spec appears in an area or in smoke (a new spec must be added to the map; the failure says how), every spec the map names exists, every area path matches a tracked file.
- `harness check --full` (before the final review and before push) is unchanged: every spec.

## Rejected
- Run every spec on every task check (status quo): about 12.5 min per task and per retry; most of it re-checks areas the task did not touch. The full run still happens before review and push, which is where cross-area breakage is caught.
- Playwright `--only-changed`: it selects specs by their import graph. The specs drive the built app over Electron, so their imports do not reach the app code they exercise; a change to the inspector would select nothing.
- More Playwright workers: the vsync-budget specs fail when two Electron apps render at once (GPU contention, tech-debt RF01); parallel workers in one run would do the same.
- Derive the map automatically (e.g. coverage of the renderer per spec): needs instrumentation of the built app and a stored coverage map that goes stale; a hand-kept map with a completeness test is cheaper and reviewable.

## Consequences / revisit when
- A regression in an area whose specs were not selected is found only by the `--full` run before review / push (the cost the user accepted). If that happens often, widen the area (or leave the code unmapped).
- New spec -> add it to `areas.json` (the test fails otherwise). New source folder -> unmapped means "run all" until an area covers it.
- The smoke set (stage1, stage1-ux, scene-render, hierarchy, scene-doc: start, live-coding apply, draw, UI edit reaching the output, save / autosave; about 24 s of test time in the 2026-12-09 full run) was chosen from the per-spec times of a full run (`apps/desktop/e2e/.results/last-report.json`, kept by `run-check.sh`); re-check it when those specs grow.

## Addendum (CS04)

- The `typecheck` check uses `related "bash scripts/typecheck-if-ts.sh"`: with `--fast` / `--since` it runs the whole-project `npm run typecheck` only when a listed file can change types (`.ts/.tsx/.mts/.cts/.d.ts`, `tsconfig*.json`, `package*.json`, vite/vitest config); otherwise it is skipped. `--full` and a plain run always typecheck.
- The e2e `on` paths include `sketches/` (the fixtures build a temp sketch root from the tracked `sketches/`).
