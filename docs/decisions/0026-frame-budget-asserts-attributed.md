# 0026: frame-budget e2e asserts count only intervals the measured action can cause

Status: accepted 2026-12-09 (user ok: option A, plus a separate task that investigates idle drops of the output, because the goal is an output that does not drop frames at all). Implemented by CS05; idle-drop investigation CS06.

## Context
- window-split A11 and grade A7 fail now and then with ONE host tick interval spanning 3+ vsyncs (25-41 ms at 8.3 ms) in a 10 s / 20 x 300 ms window; restart (2 tests) uses the same assert. Each spec asserts `over 2 vsync == []` over its whole window (scripts/vsync.mjs, F407).
- CS03 measurements (no other e2e running, `ps -axo command | grep user-data-dir=`):
  - A11 alone: 1 failure in 30 runs. Slow intervals (2+ vsync) sat at +217 ms and -178 ms from the nearest editor busy run; no output long task in any.
  - A7 alone: 2 failures in 16 runs. In the full run at faa6675 the two failing intervals (32.1, 41.5 ms) were 260 and 292 ms into the window of an apply that took 10.6 ms (the swap was long over); in another, 25.3 ms at 33 ms.
  - The same full run: A11's BASE window (no editor load, nothing applied) had a 32.7 ms interval. A11 passed only because the assert looks at the busy window.
- So 3-vsync intervals also happen with no action at all: the display / compositor / GPU of a desktop Mac with other apps open. With 1200 to 1440 intervals per test, a rare background hitch fails the test; it says nothing about the action.

## Options
- A (proposed): attribute. Count an over-2-vsync interval as a failure only when it overlaps the action's own time: A11 = an editor busy run plus 50 ms after it (`timing.ticks` and the busy runs are already recorded in wall-clock, CS03); A7 = from the apply to N frames (e.g. 6) after the swap's first frame; restart = from the click to the restart's first frames. Log every other one (as now). Keeps the strictness where the app is at fault; drops failures the app cannot cause.
- B: keep the whole-window assert, and add a control window of the same length with no action; fail only if the action window has more over-intervals than the control. Doubles the measuring time (A11 already does 10 s base).
- C (status quo): keep as is, classify each failure by hand (tech-debt RF01). Costs a rerun per flake in every task check.
- D (rejected): raise the factor (2.5 -> 3.5 vsync) or allow 1 interval. Loosens the budget for the app's own hitches too.

## Revisit when
- A failure under A or B shows an interval inside the action window: that is an app hitch; look at the apply phases / what the editor sent (CS03 logs).
