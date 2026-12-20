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

## Implemented (CS05, 2026-12-09)
- `scripts/vsync.mjs`: `attributeOverVsyncs(intervals, actions, vsync)` splits the 3+ vsync intervals (same > 2.5 x vsync threshold as `classifyVsyncs`) into `failing` (overlapping an action; strict overlap, touching an edge is outside) and `outside` (with the nearest action and the signed distance from it); `tickAfter` finds "N frames after"; `clockOffset` aligns another page's wall clock (min round trip, error bound = half of it). vitest in `scripts/vsync.test.mjs`.
- Action times (the values above): A11 = each editor busy run + 50 ms; A7 = from the apply (output wall clock just before `userPass.apply`) to the 6th tick after `startedAt + totalMs` (the swap's first frame); restart (both host-tick tests) = from the press / key (recorded in the editor) to the 6th tick after the first output frame whose host time went back. An end that cannot be found (no reset seen, ticks run out) is Infinity: the action runs to the end of the window.
- Clocks: the editor's times (A11 busy runs, the restart ask) are shifted to the output's wall clock with `alignClocks` (`apps/desktop/e2e/frame-attribution.ts`, 8 round trips through the test process) and the action is widened by the error bound (measured offset 0.0-0.2 ms, +-0.5-0.6 ms). A7 is on the output clock only.
- Intervals outside the action are logged (`... over 2 vsync: in ... N, outside M [{ms, at, fromAction, action}]`) for CS06 (idle drops of the output).
- First repeats (10 each, alone under the lock, load average 6-7): A11 10/10 passed, no over interval inside or outside. A7 10/10 passed; 2 runs had one over interval outside (32.1, 41.6 ms), both on a grade apply and both starting 9 ms after the action's end (76-81 ms after the apply started): near enough to the apply that it may still be the app's (something after the first frames). restart 9/10 passed: the failing run had a 58.6 ms interval INSIDE the restart (the reset reached the output 70 ms after the click instead of the usual 3-17 ms): an app hitch in the restart path, the case "Revisit when" names. Another run had 3 over intervals 356-409 ms after a restart (outside, logged).

## Investigated (CS06, 2026-12-09)
- The `outside` intervals are not the action's: idle output drops at the same rate (1.7 / min) with the same signatures as the A7 `outside` ones (1.2 / min): the output process descheduled by the OS (thread wall >> CPU in a Chromium trace) or the GPU process waiting for Metal to schedule a command buffer. Details, numbers and the production-like check: tech-debt RF01 "CS06".
- The restart hitch named in "Revisit when" was the app: the 32 MB spawn re-upload in the output's `play.set` handler (C403); now a GPU copy (0 inside / 20 restarts after, 1 / 19 before). The thresholds are unchanged.
- Each A7 / restart run now logs `frame trace (CS06)`: per over-2-vsync interval a verdict (`app-tick`, `main-thread`, `gpu`, `drawable`, `no-frame`; `scripts/frame-trace.mjs`) and, for restart, the port messages after the ask with their handler time.

