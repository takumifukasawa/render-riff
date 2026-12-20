# 0039: Implementer checks through `harness check --task`, e2e rerun of the failed specs only

- Date: 2026-12-19
- Status: adopted (user asked to cut the tokens of parallel implementers, 2026-12-19; harness 2.11.0 / 2.12.0, agent-harness decisions 0024 / 0025)
- Related: 0025 (related e2e selection), 0026 (frame budgets), 0027 (test strategy); the user rule of 2026-12-15 (implementers do not run the related e2e batch)

## Context

Measured on the slice C implementers (2026-12-19): CA5 125 turns, context 46k -> 307k tokens; CA8a 111 turns, 46k -> 211k. Cost is about turns x context size (cache reads 72-73 % of the input-equivalent cost). Turns: reading / searching 57-61 %, tests run by hand while implementing 16-28 %, the task check 10-15 % (grep, rerun, classify by hand). The time a check runs costs no tokens.

## Decision

1. Implementers run one command at the end: `E2E_CHANGED_SPECS_ONLY=1 bash .harness/bin/harness check --task <ID> --since <start_commit>`. harness writes the log to a file, prints at most 5 lines, reruns each failed check once alone and classifies it (task's fault / passed alone / known failure).
2. `E2E_CHANGED_SPECS_ONLY=1` (apps/desktop/e2e/run-check.sh) keeps the e2e part to the spec files the task changed (no areas.json neighbourhood, no smoke); with none it passes. This keeps the 2026-12-15 rule: the orchestrator runs the related e2e batch once after merging.
3. The e2e check has `rerun "bash scripts/rerun-failed-e2e.sh"`: it reads the failed specs from the first run's output and reruns only those, alone (`E2E_ONLY_SPECS=1`). If no failed spec can be read (build failure, 0 tests, lock timeout) it fails without a rerun.
4. No e2e entry is marked "既知の失敗" in docs/tech-debt.md: the known-failure match is per check display name, and the e2e check is one entry, so marking it would hide every e2e failure. Flaky specs are told apart by the single-spec rerun instead.
5. Orchestrator side: tasks sized to about 60 implementer turns, UI split from pure logic, and "Entry points" (functions, file:line) in every implementer prompt (docs/roles/orchestrator.md, worktree-task prompt-template.md). Tests run by hand go to a file and are read with grep (docs/roles/implementer.md, f2-common.txt).

## check-tuning pass (harness 2.12.0, 2026-12-19)

- Measured: `--full` 1272 s, of which e2e 1052 s, vitest 92 s, iOS sim build 31 s, typecheck 27 s, packaged smoke 21 s. Related vitest output when passing: 13 lines; with 3 failing tests: 73 lines (default reporter) vs 69 (`--reporter=dot`), so the reporter is left as is. The full vitest check already prints only the failures (JSON reporter). The e2e check prints only the names of failed tests.
- Written: the root AGENTS.md project rules now say which layer a test goes in and give the one-file vitest / one-spec e2e commands, so implementers stop searching for runners and streaming whole runs.
- Lower bound: nothing was removed or moved. `--full` runs before each final review (task-orchestrate) and before release; push does not require it (user, harness 2.8.0), unchanged.
- Not done: `CHECK_JOBS=auto` (would only shorten wall time of the non-serial checks, not tokens; not measured).

## Rejected

- Rerun every spec when the failed ones cannot be read: a full e2e run (~20 min) for a build error; harness passes no file arguments to the rerun command.
- Let `--task` run the related e2e batch in each implementer: against the 2026-12-15 rule; parallel batches fight over the machine-wide e2e lock and the frame budgets.
- A test-runner wrapper that shortens every runner's output: harness chose a role rule instead (agent-harness 0024); revisit if implementers still stream test output.

## Redo when

- The share of check turns in implementer transcripts does not drop (measure the next slice the same way), or the rerun hides a real failure (a spec that fails in the batch and always passes alone).
