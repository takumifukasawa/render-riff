# 0027: e2e scope by feature areas; unmapped app code selects smoke + neighbourhood + core sets, not every spec

Status: adopted (2026-12-10, user: TS02 Q1 (a), Q2 (c)). Replaces the "unmapped app code -> every spec" rule of [0025](0025-e2e-related-selection.md); the rest of 0025 (related selection, smoke, `--full` before the final review and before push) stays.

## Context
- Replaying the selector over the 216 tasks since 2026-11-25: 178 (82 %) selected all 94 specs (874 s each, estimate from the last full run). The main cause was 0025's rule for app code that no area in `apps/desktop/e2e/areas.json` maps (composition points such as `main/index.ts`, `App.tsx`, `engine-service.ts`), not a few hubs alone (plan [test-strategy](../plans/completed/test-strategy.md), TS02 draft rev. 3, reviewed by Fable twice).
- harness 2.6.0 lets a task declare its `test_scope`; `harness check --since` passes it to checks as `HARNESS_TASK_SCOPE` and reports out-of-scope changes (agent-harness #17 / #18).

## Decision
1. **Scope unit (Q1 (a))**: the e2e unit stays the feature area of `areas.json` (vertical: main + shared + preload + renderer). Directories (52 modules under `apps/desktop/src` and `packages`) are used by the machine only: import-graph neighbourhood and `vitest related`. A task declares its scope by area names (`test_scope.areas`), with at least one real glob in `test_scope.paths` until the harness writes the scope file without `paths` (agent-harness plan stage 7).
2. **Unmapped app code (Q2 (c))**: instead of every spec, select
   - the core set of the composition point if the file is one (main, editor, output; listed next to the areas),
   - the areas of the production files that import the changed file by value, one level up (neighbourhood; two levels until the 2026-12-20 addendum),
   - the look core set when a renderer `*.tsx` / `*.css` changed,
   - otherwise smoke only, with a warning that names the file ("add it to an area or to test_scope").
3. Rules kept or added in every case: a file a spec imports by value selects that spec (type-only imports do not count); a deleted or renamed file selects every spec (harness behaviour); `shared/build-flags.ts` and other files the build config reads select every spec; type-only / constant-only files do not widen e2e (`shared/channels.ts` included since 2026-12-20, guarded by `shared/channels.contract.test.ts`); the declared `test_scope.areas` are added to what the diff selects (never used to drop it).

## Consequences
- Estimated (replay, not measured): total e2e time −16 % against today, all-spec tasks 82 % -> 32 %. The p75 task check stays at 874 s: selection alone does not keep per-task time flat; moving assertions out of e2e (TS02 stages 4-5) does.
- Accepted cost: a regression outside the selection first fails at `--full` (before the final review / before push), possibly after several merged tasks. Of three real regressions in the replay, the rules catch two (SV02g, P403); U06 (a moved UI entry point) relies on the declared scope and `--full`.

## Rejected
- Q1 (b) directories as the e2e unit: a feature spreads over layers; flat `main/` (57 files) would select every main spec for one file; the only gain (naming) is not needed.
- Q1 (c) a `modules.json` of every file: duplicates the import graph.
- Q2 (a) every spec (today): the cost that motivated TS02.
- Q2 (b) neighbourhood only: same cost as (c), misses more (no core sets, no look rule).
- Q2 (d) unmapped code fails the check: certain, but every new file needs a map edit and stops implementers.

## Implementation notes (TS04, 2026-12-10)
- `scripts/e2e-select.mjs` reads the new `areas.json` keys `coreSets`, `compositionPoints` (unmapped file -> set), `coreSetTriggers` (any changed file -> set) and `typeOnlyExcept`.
- The look rule is a trigger on every renderer `*.tsx` / `*.css`, mapped or not (as in the TS02 replay, which is what catches SV02g); unmapped `*.css` elsewhere is a composition point of the look set.
- `all` also holds `main/last-good-name.ts`: `e2e/fixtures.ts` imports it by value, and the test "every src file an `all` file imports by value is in `all`" covers e2e infra as well as the build config.
- Warnings (smoke-only files, unknown declared areas) go to stderr, so `run-check.sh` keeps reading stdout unchanged (line 1 `ALL` / `SUBSET`, line 2 summary, then specs).
- Not in this task: the `sketches/**` sub-folder areas (TS02 draft §2.2 rule 3) and the estimated-seconds notice (rule 9).

## Addendum 2026-12-20 (TS07, user decision)
- The neighbourhood follows one importer level instead of two (`NEIGHBOURHOOD_DEPTH = 1` in `scripts/e2e-select.mjs`).
- Replay over 328 tasks since 2026-11-25 (`.harness/state/reports/TS07-replay/`, gitignored): total e2e −6 % (204634 -> 191954 s), median task 607 -> 483 s; misses 18 -> 21 tasks. Two of the three new misses are real UI-entry breaks (UI12 header chips -> capture / show-deck; UI02 kit migration -> output-placement), the third kind as U06: left to the declared `test_scope.areas` and `--full`.
- Rejected: keep two levels (the cost of every shared-kit change: `kit/TreePicker.tsx` alone 93 specs vs 13); one level except two for `kit/**` (−3 % only, still misses UI12).

## Addendum 2026-12-20 (TS08, user decision)
- `shared/channels.ts` falls under the type-only / constant-only rule (`typeOnlyExcept` is empty): a change selects smoke only, and `vitest related` runs `shared/channels.contract.test.ts` (every channel has a main handler / listener and a preload user, no raw channel strings, no double registration).
- The name contract does not see behaviour changes (P403: live params kept in main broke failure.spec). Covered by the map instead: the `play / restart` area (which holds `main/session-values-ipc.ts`, `shared/session-values.ts`) now lists `failure.spec.ts`, and `main/audio-ipc.ts` (smoke-only before) is in the `timeline` area. Replay at depth 1 after the change: P403 is no longer a miss; no new miss from channels.

