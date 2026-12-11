# 0028: push does not require `harness check --full`; `--full` runs before a plan's final review and before a release

Status: accepted 2026-12-11 (user: "push はリリースではない。leak などの検査は要るが、e2e が全部回る必要はない").

## 背景

- Since harness 1.8.0 the push gate (`.harness/scripts/push-gate.sh`) refuses a push whose tip has no passing `harness check --full` record, because `.harness/checks.sh` has `on` checks (e2e, packaged smoke, iOS, swift).
- `--full` here is every check: all vitest, cargo test / clippy, WASM build, all e2e (94 specs, 754 s on 2026-12-11), packaged smoke, iOS simulator build, swift tests. Estimated 20-30 min.
- Tasks already pass `--since` (related checks, decisions 0025 / 0027), and a plan's final review is preceded by `--full`. Pushing `stage4` is a backup / sharing step, not a release: nothing ships from it.
- So the gate made each push cost a full run and pushes piled up (50 unpushed commits on 2026-12-11).

## 採用案

- Turn the full-check requirement off for this repository: `git config harness.pushRequiresCheck false` (local git config; set it once per clone, see README.md).
- What still guards every push: the push gate's review stamp and its claude.ai-link block (`push-gate.sh`), and `.githooks/pre-push` (leak-audit over the pushed range). Every commit still passes the fast checks (pre-commit, incl. leak-audit staged), every task its `--since`.
- `--full` runs:
  1. before a plan's final review (as before),
  2. before a release / before merging a stage branch into `main` / before a packaged build is handed out,
  3. when the orchestrator judges a change risky across areas (e.g. e2e infra, build config) and the task's `--since` already selected every spec anyway.
- Push at boundaries (a plan or a slice done), without a full run.

- Interim mechanism, agreed with the agent-harness session (2026-12-11): the git config above is the harness's intended escape hatch, but it is per clone, not committed and not shown by `doctor`. Upstream proposal (pending that user's ok): a declaration in the seed `.harness/checks.sh`, `PUSH_FULL_CHECK=always|default-branch|never`, shown by `doctor`, git config kept as a per-clone override; and the harness block's wording "push の前に --full" becomes "run --full when the push gate asks". When it lands, render-riff sets `PUSH_FULL_CHECK=default-branch` (a push to `main` requires `--full`; stage branches do not), drops the git config line from README.md and the override line from AGENTS.md.

## 落選案と落選理由

- Keep the gate (`--full` before every push): 20-30 min per push for a step that is not a release; it made pushes rare, which widens the range to bisect and keeps work only on this machine.
- Drop `--full` entirely: there is no CI (the e2e needs a Mac with a real GPU and a display), so nothing else would ever run every check together.
- Require `--full` only for a push to the default branch (`main`): the right shape (the reason for the gate, decision 0015 of agent-harness, is "run what checks skipped once before it reaches upstream", and upstream here is `main`), but the harness has no such setting yet; adopted as the target above.
- A lighter gate (e.g. "`--since <upstream>` passed at the tip"): not supported by the harness today, and over 50 commits it selects nearly every spec anyway. Revisit if the harness gains it.

## 影響・やり直す条件

- A pushed tip may carry a combination no full run has seen; the next `--full` (final review / release) catches it, with a wider range to bisect.
- Docs that said "`--full` before push" now say "before the final review and before a release" (AGENTS.md project rules, worktree-task skill, roles/implementer.md, README.md, handoff).
- Revisit if a broken tip reaches `origin` and costs someone else time (e.g. when another machine or person starts pulling `stage4`), or when a CI with a GPU Mac exists.
