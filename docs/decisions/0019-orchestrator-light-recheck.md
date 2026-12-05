# 0019: The orchestrator does not re-run the implementer's full task check

- Date: 2026-12-05
- Status: adopted (user)
- Related: AGENTS.md "検証と報告", task-orchestrate §2.3, docs/roles/

## Context
In task-orchestrate the orchestrator judges "done" from its own check run, not from the implementer's word. In practice that meant running `harness check --since <start_commit>` twice per task on the same commit: once by the implementer, once by the orchestrator, ~12-14 min each (the e2e suite is ~11-13 of them). On 2026-12-05 a task took 33-78 min, a quarter of it this duplicate run.

## Decision
- When the worktree HEAD is the commit the implementer reports and the tree is clean, the orchestrator runs only `harness check --fast` (the pre-commit set: typecheck, unit tests, syntax, kit checks; `--fast` cannot be combined with `--since`. The diff-scoped lint / format already ran on each implementer commit through the pre-commit hook) and takes the e2e result from the implementer's report (pass counts and the failures, each failure classified: known pre-existing in tech-debt, a vsync flake re-run alone, or the task's own).
- The orchestrator still runs the full task check itself when: the implementer's report has no check output, HEAD moved after its check, an e2e failure is not classified, or the task changed e2e infrastructure (fixtures, run-check.sh, checks.sh).
- `harness check --full` before every push and before the final review stays as it is: that is where every e2e runs on the merged tree.

## Rejected
- Keep the full re-run (twice the e2e time for no new information on an unchanged commit).
- Skip checks entirely (the e2e caught real regressions the same day: SV02d icon overlap, HDR01 Show targets < 32 px, the header chips).

## Revisit when
An implementer's reported e2e result turns out wrong (a failure the orchestrator would have caught): then go back to the full re-run.

Upstreamed to agent-harness as its decision 0018 (PR #13, merged 2026-12-05); render-riff runs it via `harness update` (c621b7f).
