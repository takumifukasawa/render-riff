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
Entry points: <functions / files:lines to start from (task-orchestrate 「触る入口:」); the implementer reads these first instead of searching>
Acceptance:
  - <...>
Files in scope: <globs>
Method: TDD where testable. Commit per step; messages contain <TASK_ID> and end with "Co-Authored-By: Claude <your model> <noreply@anthropic.com>". Explicit `git add <paths>`; never `git add -f` under .harness/state/; never `git stash`.
Check: `E2E_CHANGED_SPECS_ONLY=1 bash .harness/bin/harness check --task <TASK_ID> --since <start_commit>` once, in the FOREGROUND (harness 2.11.0: log in .harness/state/reports/<TASK_ID>-check.log, at most 5 summary lines, failed checks rerun once alone and classified). Paste the summary lines into the report; open the log only for checks classified このタスクのせい. Do not use --full.
Token budget: do not poll background runs in a loop; long commands run in the foreground with output to a file, read with tail / grep. Do not read large logs, images or files you do not need.
Return ONLY: status(done|blocked|failed), commit, questions[], report_path (<main checkout>/.harness/state/reports/<TASK_ID>.md, not committed), note_for_next, and at most 3 short summary lines. Tables, measurements and file lists go only into the report file.
Do not ask questions mid-task: put them in questions[]. When you return, stop every process you started.
```

Notes for the orchestrator:
- Task size (harness 2.11.0, docs/roles/orchestrator.md): about 60 implementer turns per task; split UI from pure logic. Measured 2026-12-19: CA5 125 turns, context 46k -> 307k; cost ~ turns x context, 57-61 % of turns were reading / searching, so always fill Entry points.
- Token economy (user, 2026-12-09: checks used 10-20 % of a weekly budget): models per task (design room -> opus, typed additions / tests / fixes -> sonnet, reviewers sonnet); run your own commands with output to a file and print only summary / FAIL lines, commits with `>/dev/null 2>&1`; do not view images yourself (delegate captures); at a boundary with nothing running in the background, write the handoff and tell the user it is a good moment to `/clear`.
- Never paste machine identifiers (device UDID / CoreDevice id, team id, device name, LAN IP) or claude.ai links here; tell the implementer to resolve them at runtime (`scripts/resolve-device.mjs`, `RENDER_RIFF_DEVICE`).
- Review-fix tasks: use `review-fix-common.txt` / `ui-review-fix-common.txt` instead and list the finding ids in "Read".
- Code-conflict tasks (worktree-task §5): Acceptance = "merge `<current branch>` into `<branch>`, resolve the conflicts keeping both sides' behaviour, check passes".
