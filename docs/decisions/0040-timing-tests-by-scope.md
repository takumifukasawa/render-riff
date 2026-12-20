# 0040: Timing (T) e2e tests run only for perf scopes in task checks, and as a separate phase of `--full`

- Date: 2026-12-19
- Status: adopted (TS10; TS02 draft rev. 3 stage 5, test-strategy plan)
- Related: 0026 (frame budgets attributed to the action), 0027 (scope areas), 0039 (implementer check, rerun of failed specs)

## Context

- Timing tests (frame budget, vsync intervals, latency p95) fail under machine load: parallel worktrees' e2e, a busy GPU (tech-debt RF01). Each such failure costs a manual rerun in a task check.
- The replay in the TS02 draft (rev. 3, §5 stage 5) estimated −24 % of the e2e time of task checks from running them only where they matter.
- Risk named in the draft (§6): dropping T from task checks during F2 delays a frame-budget regression to `--full`. F2 adds per-frame work.

## Decision

1. Tags at the end of the test title (apps/desktop/e2e/perf.ts), per test, not per file, so the other tests of a spec still run. A title suffix, not a `{ tag }` argument: the argument makes Prettier re-indent the whole test body (about 1800 changed lines over 9 specs, conflicts with parallel tasks):
   - `@perf`: the whole test is a timing test. A7 (grade), post chain timing (post), RF02, RF04, A11 (window-split).
   - Not tagged: T315 (stage3). The TS02 replay counted it as T, but it asserts the orientation of every frame (no budget), and stage3.spec.ts is serial: T316 continues from the clip T315 plays, so dropping T315 failed T316 (seen in the TS10 task check).
   - `@timing`: a functional test with a timing block. The block (sampling + budget assert) runs only when `timingOn()` (env `RENDER_RIFF_E2E_TIMING` is not `0`). D401 (frame-debugger), both restart tests, SC08 (scene-tab).
2. `apps/desktop/e2e/run-check.sh` has a T mode (`E2E_PERF`): `all` / `off` (drop `@perf`, timing blocks off) / `none` (drop `@perf` and `@timing`) / `only`.
   - Task checks (`--since`, `--task`, `E2E_CHANGED_SPECS_ONLY`): `all` when the task is a perf scope, else `off`. Perf scope = `test_scope.perf: true` in task-scope.json (`readScopePerf`), or a changed file in an areas.json area marked `"perf": true`, or matching `perfPaths` (`perfScope` in scripts/e2e-select.mjs). A test or spec file alone never turns it on: a task that edits a T test declares `test_scope.perf: true`.
   - `--full` / a plain check (no arguments): phase 1 = mode `none`, phase 2 = `scripts/perf-check.sh`. The last line says which phase failed.
   - `scripts/rerun-failed-e2e.sh` reruns in the first run's mode (it reads the `e2e: T のモード:` line).
3. `scripts/perf-check.sh`: runs only `@perf` / `@timing` tests. A failed test is run again once alone (`file:line`); it fails only if the second run fails too. Tests that passed only the second time are printed (`2 回目で通った`).
4. Perf areas (F2-era safety: the per-frame path keeps T in task checks): `scene view / gizmo` (scene tab streaming, RF02 / RF04), `post / grade`, `sdf / lighting / shadow renderer`, `render graph debug tap` (render resolution), `frame-debugger`, `hud / stage-3 vfx lanes` (stage-3 runtime lanes), `stage-3 panel / readouts` (Stage3Output, per-frame readouts), `play / restart` (restart path; C403 was a hitch there). `perfPaths`: the output composition point (engine-service, output-boot, render-host, stage3-runtime, engine, OutputApp), the other host frame-loop files, the stage-3 pipeline / view / scene, packages/render-graph, main/window-options.ts (background-mode rendering switches), and the timing helpers (scripts/vsync.mjs, scripts/frame-trace.mjs, e2e/frame-attribution.ts, e2e/perf.ts, scripts/perf-check.sh).
   - Not perf: `window split / layout` (editor layout; A11's subject, the output staying smooth while the editor is busy, is in the output paths above).

## Rejected

- Move T tests into their own spec files: the restart / D401 / SC08 timing blocks share setup with functional asserts; moving would duplicate the setup or drop the functional part from task checks.
- Tag the mixed tests `@perf` whole: task checks without perf would lose the restart / D401 / SC08 functional asserts.
- Run the mixed tests twice in `--full` (functional in phase 1, timing in phase 2): costs a full restart / D401 / SC08 run per `--full`. They run once, in phase 2, with the rerun-once rule (a functional failure there is also rerun once: accepted).
- Treat `ALL` selections (e2e infra, config, lock files) as perf: the acceptance names scope and areas only; T stays in `--full` for those.

## Redo when

- A frame-budget regression is first seen in `--full` and the merged task touched a per-frame file outside the perf areas / `perfPaths`: add the path.
- The same test shows up in `2 回目で通った` repeatedly: write it in docs/tech-debt.md (an intermittent regression can hide behind the rerun).
