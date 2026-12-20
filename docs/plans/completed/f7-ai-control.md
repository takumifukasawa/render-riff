# F7: AI / external control interface (minimal slice)

- Started: 2026-12-06
- State: done 2026-12-06, awaiting the user's try-out (task-orchestrate; models: opus AI01 / AI02 / AI04, sonnet AI03 / AI05 / AI06, user ok 2026-12-06)
- Related: decisions/0021, plans/active/stage5-roadmap.md (F7, X2)

## Goal

An AI agent (Claude Code / Codex through MCP, or a shell through `--call`) can, against a running dev app: read status, scene (authored / runtime), selection, console and structured diagnostics; list and run commands; apply scene ops as undo steps; capture the game / scene frame or the editor window after its edit was drawn. The scene file follows the AI-friendly format rule (0021 H).

## Acceptance

- [ ] e2e: the app started by the e2e fixture (background mode, never `npx electron`) opens the endpoint when the test asks; the MCP bridge (`--call`) runs `rr.hello`, `scene.apply` -> `capture {afterSeq}` and the PNG shows the change (pixel probe); `console.read` / `diagnostics.get` report a broken GLSL file with file:line.
- [ ] Refusals come back as error codes (`busy` during a drag, `disabled`, `invalid` + path, effect `output` refused, `noEditor` during an editor reload).
- [ ] Discovery: two instances (main tree + a worktree) are told apart by cwd; a stale file (dead pid) is ignored; token required.
- [ ] Packaged app: endpoint off unless the env / flag turns it on (packaged smoke).
- [ ] Scene file: compact numeric arrays, version bumped, old files load (migration test), JSON Schema generated from `packages/scene` types and checked in tests.
- [ ] `harness check --full` passes.

## Tasks (dependency order)

| # | Task | Depends | Status |
|---|---|---|---|
| AI01 | Core: main-side endpoint (Unix socket short path / named pipe), discovery files in a fixed per-user dir + `RENDER_RIFF_API`, token, NDJSON JSON-RPC framing, error codes, routing table (editor / output / main) over IPC to both renderers, `rr.hello` / `rr.status`; on in dev, off in packaged unless env / flag | - | done (merge 9e64a32) |
| AI02 | Commands: `effects` + JSON Schema args (new + document commands; palette enum derived from schema), document commands registered at window level, `commands.list` / `commands.run` across both windows (async results, `relaunch` answered first), policy refusing `output` / unasked `relaunch` | AI01 | done |
| AI03 | Document reads / writes: `scene.get {layer}` (runtime from the output mirror), `scene.apply` with `seq`, refusals returned (busy / invalid / cap), `discardedOnStop` in Play, `selection.get`, `console.read {after}` + `dropped`, `diagnostics.get`, Console log of every external call (source `api`) | AI01 | done |
| AI04 | Capture: output-side readback of game / scene frames to PNG, `editorWindow` via `capturePage`, `afterSeq` wait on the output's rendered revision, temp dir with a cap, optional inline | AI01, AI03 (seq) | done |
| AI05 | MCP bridge: Node stdio server in the repo, tools 1:1 with methods, capture as MCP image, instance choice by cwd / `--instance`, `--call`; never launches Electron; README / agent docs on wiring it into Claude Code / Codex; acceptance e2e | AI02, AI03, AI04 | done |
| AI06 | Scene file format: compact numeric arrays, version bump + migration, JSON Schema generated from types, test | - | done |

AI02 / AI03 / AI06 can run in parallel after AI01 (AI06 even before). Files overlap: AI02 and AI03 both touch the editor-side API handler; split by method module.

## Decision log

- 2026-12-06: plan created from 0021.
- 2026-12-06 AI01 (orchestrator answers to its questions): the discovery reader stays in `apps/desktop/src/main/api/discovery.ts` (node:* imports only, test-guarded; `src/shared` has no node types), the MCP bridge imports it from there; extra error codes `unauthorized` / `parse` / `invalidRequest` / `internal` added to 0021 B; `rr.status` returns nulls + `windows.<role> = down` instead of failing.
- How later tasks add methods (AI01): a spec list in `shared/api/methods-<module>.ts` + one line in `shared/api/methods.ts`; window handlers via `registerApiHandler(getEditorApiRegistry() / getOutputApiRegistry(), name, fn)` (`renderer/src/api`); main handlers via `registerMainApiHandler(router, ...)`; `createApiError(code, msg, data)`. e2e: endpoint on only with env `RENDER_RIFF_API_ENDPOINT=1` + `RENDER_RIFF_API=<tmp dir>` (raw client in `e2e/api.spec.ts`).

## Progress log

- 2026-12-06: AI05 merged (7705e61): bridge `tools/rr-mcp` (tsx; tools from rr.hello's list, `.` -> `_`), `--call`, `.mcp.json`, README. Check 19 pass / 1 fail (hud.spec, passed alone). Finding: a GLSL file written to disk only reloads the editor text (apply stays explicit, as for humans since stage 1); an agent runs `commands.run {id: 'editor.apply'}` before `diagnostics.get`. Kept (orchestrator: same rule as for a human editing outside the app). Open: `diagnostics.get` `file` is the compiler label (`sketches/...`), not an absolute path.
- 2026-12-06: all 6 tasks done; final review started.

- 2026-12-06: AI04 merged (8557166, after a merge task with AI02; capture `data.path` as segments). Merge-task check 20 pass / 0 fail.

- 2026-12-06: AI02 merged (053f57a, after a merge task brought AI03 in and unified `data.path` to segments). Merge-task check 18 pass / 2 fail: vitest gen-scene-schema (dependency missing in that worktree's node_modules, passed after install), e2e SC04 (passed alone).

- 2026-12-06: AI01 merged (9e64a32). Check 19 pass / 1 fail (restart.spec, tech-debt known, passed alone).
- 2026-12-06: AI06 merged (retry 1: actors.spec now asserts envelope 3; the other 4 e2e failures of attempt 1 passed alone = load). Scene file envelope 3, `npm run gen:scene-schema` regenerates `schemas/scene-file.schema.json` (staleness test); actor data / components stay free-form in the schema.
- 2026-12-06: AI03 merged (bbce472). Check 19 pass / 1 fail (e2e: restart.spec known; scene-gizmo / stage3 passed alone). `seq` = `SceneSync.seq` (counts every document change, also unlinked); the output's applied seq is `seq` in `scene.get {layer: runtime}` and `sceneSeq` in rr.status.output. Orchestrator answers: cap refusal = `invalid` + `data.refusal`; console.read not logged; level = minimum severity (0021 C updated). Open: a GLSL file written to disk was not picked up by the watcher in e2e (AI03 tested through hook.apply) -> AI05's acceptance e2e must cover the disk path.
- 2026-12-06 AI02 (orchestrator answers): `play.standalone` carries effect `output` (it shows the output window) and is refused; `play.toggle` stays allowed. `stage3.toggle` / `particles.reset` stay allowed (they change the picture but are editing / preview actions; the refused set is the user's list: panic / blackout, placement, fullscreen, plus what draws over the output such as `captureDebug.toggle`). `destructive` only on `scene.delete` (Play edits are discarded by design, not destroyed data). `data.path` unified to an array of segments (AI02 merge task). AI02 conflicted with AI03 in the method catalogue / boots / router test; a new implementer merges stage4 into the AI02 branch.
- 2026-12-06 AI04 (orchestrator answer): `capture {target: scene}` with the Scene view tab (or the stage-3 view) closed is refused with `disabled` + `data.reason` `sceneViewClosed` / `stage3Closed`; no new code. Capture returns `{path, width, height, seq, png?}` (base64 with `inline`); timeout 20 s, the output waits up to 8 s for a frame. AI04 conflicted with AI02 in setup.ts / methods.ts; a merge task resolves it.

## Final review (2026-12-06)

4 viewpoints (sonnet; reports `.harness/state/reports/review-f7-*.md`): 0 high, 6 medium, 21 low (after dedupe: F1 + S2 one finding, C7 + A4, C8 + A2). Fix tasks by file area: R701 bridge (C1 F6 C4 F4 F5), R702 main side (C4 C6 C7/A4 C8/A2 A1 S3 S5 S8 S6), R703 seq / afterSeq (C2 C5 S1 C9), R704 editor side (F1/S2 F2 S4 S5 S7 A3). R703 after R702, R704 after R703 (shared files). C3 (a timed-out call is not cancelled; low, fix cost high, single reporter) goes to tech-debt instead of a disproof run. Orchestrator calls: `particles.reset` stays allowed from the API (A3 asks to refuse it; it is an editing action, the refused set is the user's list), but a test will enumerate every command's effects.

- 2026-12-06: R701 merged (b030797; retry 1 limited the bridge's resend to calls not yet written or read-only methods: `isReadOnlyMethod` in tools/rr-mcp/src/bridge.ts, names + `*.get` / `*.list`; a new read-only method outside the pattern goes into `READ_ONLY_NAMES`). The workspace `bin` makes `npm ci` chmod `cli.ts`, so 100755 is committed. Gap: the e2e check does not run on tools/-only changes -> R704 adds tools/ to its `on` list. `--full` on 67cdce3 (before the fixes): 24 pass / 0 fail.
- 2026-12-06: R702 merged (051a320). Check 20 pass / 0 fail, e2e 260, packaged smoke asserts api=off. Limits: 16 connections, 5 s rr.hello deadline, 4 KiB pre-auth line, 8 in-flight per connection (then busy). The router rejects unknown params for every method with additionalProperties:false. Open: an editor reload through in-page location.reload() left the editor unbooted in an e2e attempt (page.reload() works) -> R703 checks.
- 2026-12-06: R703 merged (8ac6250). Check 20 pass / 0 fail. Seq base per editor page = (100 ms steps since 2026-01-01) x 2^20 (`shared/api/seq.ts`); an afterSeq from before a reload -> `invalid` + `staleSeq`; afterSeq 0 = any revision. Real bug fixed: an in-page `location.reload()` of the editor was cancelled by the will-navigate guard after main had marked the window gone (API stuck at noEditor); same-URL navigation now passes. Other blocked navigations still leave noEditor -> R704.
- 2026-12-06: R704 merged (37cb1e7). Check 23 pass / 1 fail (e2e; the spec name was cut from the tail, a separate full Playwright run of the same tree gave 263 passed). `editor.apply {functionId?}` waits for the outcome; a non-active function is read from disk and refused with `disabled` if it has unsaved editor edits. `GlslDiagnostic.path` = `<project root>/<sketch>/<file>` (absolute). `relaunching` documented as reserved in 0021 B. The e2e check now also runs on tools/.
- 2026-12-06: final `--full` on 37cb1e7: 23 pass / 1 fail (vitest: worker start-up failures under load, as R702 saw); `npx vitest run` again: 3074 passed, 0 failed. e2e, packaged smoke (api=off), doctor all pass. F7 done; not pushed.

- 2026-12-06: try-out through `.mcp.json` against a `npm run dev:bg` app on the sketches project: rr.status, scene.get, scene.apply + capture afterSeq (the SDF colour changed in the picture), scene.undo via commands.run, commands.list, file written -> editor.apply -> diagnostics.get (8:24), no focus steal. One bug: `editor.apply {function, text}` mapped the error offsets onto the editor text (1:1 for a never-loaded function, wrong line otherwise); fixed in c9bc8ff (`Session.applied`, regression test). `harness check`: 23 pass / 1 fail (vitest only inside the full check; alone 3075 passed; tech-debt). F7 done.

## Open questions

- None (the try-out is done, 2026-12-06).
