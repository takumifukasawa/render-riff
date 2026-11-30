# Implementer prompt template (render-riff)

Fill the `<...>` fields; keep the rest as is. The shared rules live in `.harness/state/instructions/<plan>-common.txt`
(main checkout, gitignored). If that file does not exist for the plan yet, copy the closest one there
(e.g. `common.txt` for stage 4, `ui-common.txt` for the UI shell) and edit its "Read first" line.

```
Task <TASK_ID> (render-riff): <title>
Worktree (work ONLY here; prefix every shell command with `cd <path> &&`, confirm `git rev-parse --show-toplevel` before editing or committing): <path>
Branch: <branch>   start_commit: <start_commit>
Shared rules: read <main checkout>/.harness/state/instructions/<plan>-common.txt first and follow it.
Setup (once): `cd <path> && bash scripts/agent/wt-setup.sh` (harness files, npm ci, Electron binary, .tools link, own Cargo target, WASM). If it fails, report the output; do not work around it.
Read: <spec section / decision / plan row — only these>
Acceptance:
  - <...>
Files in scope: <globs>
Method: TDD where testable. Commit per step; messages contain <TASK_ID> and end with "Co-Authored-By: Claude <your model> <noreply@anthropic.com>". Explicit `git add <paths>`; never `git add -f` under .harness/state/; never `git stash`.
Check: `bash .harness/bin/harness check --since <start_commit>` in the FOREGROUND; paste the output into the report. Do not use --full.
Return ONLY: status(done|blocked|failed), commit, questions[], report_path (<main checkout>/.harness/state/reports/<TASK_ID>.md, not committed), note_for_next.
Do not ask questions mid-task: put them in questions[]. When you return, stop every process you started.
```

Notes for the orchestrator:
- Never paste machine identifiers (device UDID / CoreDevice id, team id, device name, LAN IP) or claude.ai links here; tell the implementer to resolve them at runtime (`scripts/resolve-device.mjs`, `RENDER_RIFF_DEVICE`).
- Review-fix tasks: use `review-fix-common.txt` / `ui-review-fix-common.txt` instead and list the finding ids in "Read".
- Code-conflict tasks (worktree-task §5): Acceptance = "merge `<current branch>` into `<branch>`, resolve the conflicts keeping both sides' behaviour, check passes".
