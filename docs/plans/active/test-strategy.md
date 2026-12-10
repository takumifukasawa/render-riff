# Test strategy review (draft, 2026-12-09)

## Why

User 2026-12-09: F1 slice C (6 tasks + review) spent most of a day in checks, and the app keeps growing. Re-think how we test so the per-task cost stays flat as the app grows.

## Facts (measured 2026-12-09)

- Every task check of slice C ran the WHOLE e2e suite (92-94 specs, 11-14 min of a 12-15 min check), because `--since` (decision 0025) widened to all specs: changed files missing from `apps/desktop/e2e/areas.json` (`host/engine-service.ts`, `host/protocol.ts`, `resources/script-types/**/*.d.ts`) or classified as e2e fixtures (`sketches/**`). Six full e2e runs that day (SC03, SC04b, merged check, SC04, SC05, `--full`), plus re-runs.
- Last full e2e (`e2e/.results/last-report.json`, 2026-12-09 18:18): 94 specs, 284 tests, 874 s wall, `workers: 1` (one app per worker, decision 0025 / CS01 machine-wide lock), median test 1.0 s, p90 6.3 s.
- Cost is concentrated: `stage3.spec.ts` 206 s (24 %; 11 tests, max 100 s), top 10 specs 53 %. 29 of 94 specs read pixels / screenshots.
- The e2e lock serialises worktrees: two parallel implementers wait for each other's e2e (SC04b 28 min).
- Timing-sensitive specs (frame budgets, vsync: frame-debugger D401, window-split A11, stage3 T315, grade A7, restart) fail under load 13-26 and are re-run alone by hand in almost every task.
- Unit tests (vitest, ~140 files / ~1500 tests) take about 1 min; typecheck is the longest fast check.

## Directions to weigh (not decided)

1. Selection precision: close the `areas.json` gaps; treat hub files (engine-service) by import graph instead of "unmapped = all"; a cap so an unmapped file costs smoke + its importers, not 94 specs.
2. Move logic out of e2e: e2e that assert API values only (no pixels, no timing) could run against the output / editor logic in vitest (jsdom or a headless engine-service harness) — e2e keeps the cross-window, IPC, GPU and focus paths.
3. Split the heavy specs: `stage3.spec.ts` and the pixel specs into a "gpu" tier run by `--full` / nightly, not by task checks.
4. Timing specs: separate tier with their own retry / quiet-machine rule, or relative thresholds (Q96 idea), so load does not turn them into manual re-runs.
5. Process: no merged check after a clean merge; `--full` only before the final review and before push (adopted 2026-12-09, worktree-task skill).
7. Module-scoped testing (user 2026-12-09): split the implementation into modules so a change's impact is defined per module; test inside a module with unit tests; integration only where needed, between two modules (e.g. editor <-> output protocol over a fake transport, scene <-> vfx); e2e only for what needs real Electron / GPU / focus / vsync. Selection then follows the module dependency graph. Candidate first target: the hubs every task touches (`host/engine-service.ts`, `host/protocol.ts`).
6. Parallelism: more than one worker (several apps) for specs that do not need the GPU / vsync, instead of one machine-wide lane.

## Tasks

| # | Task | State |
|---|---|---|
| TS01 | `areas.json`: map `.d.ts` bundle, `protocol.ts`, `sketches/scripts/f1-demo/**` + `f1-demo.scene.json`; decide engine-service | done (merge 27c8256) |
| TS02 | Design the rest (directions 1-4, 6, 7) with data; Fable review, then the user | in discussion (draft rev. 1 + Fable review in .harness/state/reports/TS02-*.md; Q1 open) |

## Decision log

- 2026-12-09: user adopted directions 5 (process) and TS01; asked for a wider test-method review as the app grows. User added direction 7 (unit tests first, modules define the impact scope, integration between module pairs). User: separate code-level tests from build-level load / performance tests too; the test classification is to be settled concretely with the user in TS02 (a discussion, not decided by the orchestrator).
- 2026-12-09: TS01 done (4ef13a9..55ba176, merge 27c8256): `allExcept` in areas.json; `resources/script-types/**` -> scripts runner area (7 specs); F1 demo seed -> `f1-demo.spec.ts`. Replay of the four slice C task ranges: 94 -> 94 specs each (no gain). Still "all": `host/engine-service.ts` (every spec boots the engine through fixtures.ts), `host/protocol.ts` (imported by 54 app files), `stage3/stage3-runtime.ts`, `shared/channels.ts`, `e2e/sketch-root.ts` (imported by fixtures.ts). Without engine-service / protocol, SC03's range would select 28. So table edits cannot help; the gain needs TS02 (module boundaries / import graph, unit and module-pair tests instead of e2e for hub changes).
- 2026-12-10: FN01 done (8f80a4b..23cbc1f, merge 2c77ca0): the last four `class ... extends Error` (SceneOpError, UsbmuxError, SharedResourceMismatchError, FrameFormatError) became type + `create*` / `is*` (name-based guards); no `class` declarations remain in apps / packages (user 2026-12-10). Check 20/1: D401, A7, RF02 timing under load, each passed alone.
- 2026-12-10: TS02 draft (rev. 1, gitignored `.harness/state/reports/TS02-draft.md`) after a Fable review (high 5 / medium 9 / low 6, all applied): 94 specs classified U / P1 / P2 / L / E / G / T (estimates: last-report.json had been overwritten by a partial run), hub split options, tiers, 10 open questions. Q1 (test categories) in discussion: orchestrator proposed adding S (soak / long run) and B (build / environment: packaged, Windows) to the six, with contract tests and fuzz / property-based as techniques inside U / P, not categories. Not decided.
- 2026-12-10: Fable double-check of the TS02 briefing (`.harness/state/reports/TS02-briefing-check.md`, 10 corrections): replaying the current selector over 206 tasks since 2026-11-25, 169 (82 %) select all 94 specs, and 166 still do without the four hubs; the main cause is decision 0025's "unmapped app code -> all" (e.g. `main/index.ts`, `App.tsx`, stage3-view, preload), not the hubs alone. Hubs do have vitest (engine-service 3 files / 2158 lines; channels imported by 14 tests); `stage3-runtime` is the one mocked whole. Draft estimates (50-70 s) are after stage 5, unmeasured; before F2 (after stage 3) 180-320 s typical. Rev. 1 of the draft was not re-reviewed. The draft needs a premise fix before the Q&A continues.
- 2026-12-10: TS02 reframed with the user (proposal, not decided): the core is the test scope per change (test impact analysis), not the category names. Order: (1) scope unit (modules, hubs), (2) how scope is derived (declared per task + derived from the actual diff; default for unmapped code smoke + nearby instead of all), (3) task definition carries the scope (`stages.json` next to `acceptance` / `files_scope`); the implementer updates it when requirements change, the check runs declared ∪ diff-derived tests and flags out-of-scope changes, the orchestrator reviews the drift at merge; `--full` before push stays the safety net; (4) categories and when they run. Generic parts (task schema, `harness check --since` selection hook, task-orchestrate / roles wording) go to agent-harness upstream via `harness upstream`; module map / e2e mapping / e2e tiers stay here. Claude Code `/goal` exists (session-scoped completion condition judged each turn, cleared by /clear, not readable by hooks / scripts per the docs, subagents unspecified): usable as a convenience on top, but the scope of record lives in the repo (task definition).
- 2026-12-10: the generic part (task `test_scope`, declared ∪ diff-derived selection, out-of-scope report, project hook) proposed upstream as agent-harness issue #17 (user asked for an issue rather than a PR).
- 2026-12-10: TS02 draft rev. 3 (`.harness/state/reports/TS02-draft-r3.md`, after the Fable review of rev. 2: high 3 / medium 6 / low 5, applied): replay of 216 tasks, total e2e −16 % with the proposed selection rules (−27 % with all stages), all-spec tasks 82 % -> 32 %, p75 unchanged at 874 s; measured misses 10 tasks / 17 specs. Selection alone does not keep per-task time flat: the main lever is moving assertions out of e2e (stages 4-5). Q1 (scope unit) asked: recommendation (a) areas stay the e2e unit, directories for the graph / vitest. Follow-up comment on agent-harness #17 (worktree hand-off via task-scope.json, merge record, attribution after --full, must-keep hook rules, measured effect); a draft PR for a first increment is being prepared in a separate agent-harness worktree.
