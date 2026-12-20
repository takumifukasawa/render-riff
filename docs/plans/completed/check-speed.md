# Faster task checks (check-speed)

Started 2026-12-09. User asked (2026-12-09) to do every speed-up listed after scene v6 took ~6 h,
~40 % of it waiting on checks.

## Goal
Cut the per-task check time and the reruns, without weakening what `--full` checks before review / push.

## Facts (2026-12-09)
- A task's `--since` check: e2e ~760 s; every other check together < 2 min.
- Playwright: 92 spec files, workers 1, the app is shared per worker (fixtures.ts).
- Flaky e2e on the watch list (tech-debt "e2e budgets that fail only while another GPU app renders"):
  window-split A11, grade A7, hud "toggle a lane", restart, stage3-panel, stage3 T421.
- Two e2e runs at once (two worktrees) break the vsync-budget specs (GPU contention).

## Tasks
| id | title | model | depends |
|---|---|---|---|
| CS01 | e2e machine-wide lock: one e2e at a time across worktrees (queue, stale lock) | sonnet | - |
| CS02 | e2e related selection for `--since` (changed specs + area map + smoke set; unmapped app source -> full); `--full` unchanged; decision 0025 | opus | CS01 |
| CS03 | flaky e2e triage: reproduce with repeat runs, fix root causes (no budget loosening without a decision) | opus | CS02 |
| CS04 | pre-commit: skip typecheck when no TS staged (docs-only commit spends ~30 s in typecheck) | sonnet | - |
| CS05 | frame-budget asserts attributed to the action (decision 0026 A) | opus | CS03 |
| CS06 | idle output frame drops: measure, attribute (app vs OS), fix or record | opus | CS05 |

Parallel worktrees: used from F1 slice C on, for tasks whose files_scope do not overlap (CS01 makes
their e2e runs queue instead of contending).

## Decision log
- 2026-12-09 user: "やれるだけやりたい" / "GO" — per-task e2e may run a subset; `--full` before review and push stays the full run.

## Progress
- 2026-12-09 CS01 c0a4622: e2e machine-wide lock (scripts/e2e-lock.sh); check 20/0, e2e 277.
- 2026-12-09 CS02 f74f1f7..ad04d35: e2e related selection (scripts/e2e-select.mjs, areas.json 27 areas, smoke 5 specs), decision 0025; check 24/0 (full, checks.sh changed), docs-only e2e 30 s vs 725 s full.
- 2026-12-09 CS04 f28680c..a94bcbe: typecheck via related (scripts/typecheck-if-ts.sh), skipped with no type-relevant file; sketches/ in e2e on; check 24/0.
- 2026-12-09 CS03 e8a8023..511687c: stage3-panel fixed (layout load waits for queued saves; 3/10 -> 30/30), hud stale tick fix (not reproduced), A11/A7 log slow-interval positions; restart / T421 not reproduced; decision 0026 proposed (attribute frame-budget asserts). Check 19/1 (grade A7 known, 2/16 alone).
- 2026-12-09 user ok on 0026 option A, plus an investigation of idle output drops (goal: the output never drops). Added CS05 (implement A), CS06 (idle drop investigation).
- 2026-12-09 CS05 ..9a0570a: 0026 A implemented (scripts/vsync.mjs attributeOverVsyncs, e2e/frame-attribution.ts clock alignment); A11 10/10, A7 10/10 (2 outside, 9 ms after the window), restart 27/1 (58.6 ms in-action hitch: reset took 70 ms to reach the output). Check 20/0, e2e selected 9 specs, 168 s.
- 2026-12-09 CS06 7f335d4..bc66605: output frame trace (test hooks), idle drops 1.7/min attributed to OS (CPU descheduling at load 6-22, GPU process waits); Restart spawn copied on the GPU (C403 repaid; play.set 4.3 -> 0.6 ms, in-restart drops 1/19 -> 0/20). Check 20/0 (e2e 277). Open for a person: IDLE_FRONT=1 idle spike on the show setup.
- 2026-12-09 final review: --full 23/1 at 43d3315 (frame-debugger D401 watch list, passed alone 20/20); 3 reviewers (spec 2 medium / 2 low, concurrency 1 high / 1 medium / 2 low, completeness 7 low; authz skipped: dev tooling + one render fix) -> CSR01.
- 2026-12-09 CSR01 5f84372..20d4101: e2e lock grace by stat mtime + reap lock for stale takeover (3 concurrent takers tested), root config files in the e2e on-list, typecheck related counts every json / rs / Cargo file, restart reset taken from the ask on (end >= start), docs. Check 24/0.
- Done 2026-12-09. Open for a person: `IDLE_FRONT=1` idle spike on the show setup (tech-debt RF01 "CS06").
