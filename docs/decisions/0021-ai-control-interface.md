# 0021: AI / external control interface (F7 minimal slice) and AI-friendly data formats

- Date: 2026-12-06
- Status: adopted (2026-12-06). Drafted by Claude, revised after a Fable review; G / E / H answered by the user; A, B, C, D, F, I adopted as Claude's recommendation (the user was told and did not object).
- Related: plans/active/stage5-roadmap.md (F7, X1, X2), 0011 #2 / #3 (window split, protocol), 0013 (command registry), 0014 (scene document, ops, transactions), 0015 (Q55 scripts on the output side, runtime layer; P404 Play / Stop), 0016 (project folders; switching relaunches), AGENTS.md (Electron focus rule)

## Context

The user wants render-riff to be easy for an AI to drive (X2). Agreed order: a minimal F7 slice first, so that the agent can also verify the app directly while building F1 onwards.

Today:
- Three processes: main, OUTPUT renderer (GPU device, engine, scene mirror, runtime poses), EDITOR renderer (scene document + undo, code sessions). Editor <-> output talk over a MessagePort protocol (`host/protocol.ts`); main links them.
- Command registry (`renderer/src/commands/registry.ts`): one per WINDOW (editor and output each have one; `output.toggleFullscreen`, `play.*`, `scene.restart` live on the output side too). Many commands are registered by React hooks while their component is mounted (`useCommand`); `run(args?: unknown): void` (no result, no arg schema; `project.*` start async flows); `enabled` / `disabledReason` (focus checks read `document.activeElement`); `CommandArg` (`values` / `toArgs` / `free`) serves only the palette's one-word argument.
- Console (`console/console-log.ts`): `{level, source, message}` + monotonic `id`, bounded to 500 lines; no structured file / line. Structured GLSL diagnostics live in the function sessions.
- Refused scene edits: `SceneOpError` / `SceneRefusalKind` (`busy | sdf-map-cap | invalid`); drag transactions refuse other edits (R412 `editorSceneBusy`, one Console line per drag).
- Play / Stop (P404): edits during Play are discarded on Stop.
- Switching project relaunches the app (0016).
- The only PNG path is `main/dev-screenshot.ts` (`capturePage`, dev only, includes the UI).
- The agent drives the app only through e2e test hooks (`__renderRiffTest`, Playwright) and `scripts/agent/dev-run.sh`. Nothing talks to a running app from outside.
- Data on disk is text: scene files (`kind` + `version`, stable entity ids, 2-space JSON), GLSL slot files, `project.json`.

## Decision

### A. Entry point and routing
- **A1 (recommended)**: MAIN hosts a local endpoint (Unix domain socket on macOS / Linux at a short path such as `$TMPDIR/rr-<pid>.sock` (the ~104-byte limit), a named pipe on Windows; Node `net`; no TCP port). Main keeps a **routing table: each method has a target (`editor` | `output` | `main`)**. In the slice most methods go to the editor (document, commands), but the wire does not fix one authority: runtime-layer reads, engine status, diagnostics from the output and frame captures go to the output (and F1 scripts run there).
- A2: localhost HTTP / WebSocket. A TCP port is reachable by any local process and by browsers (DNS rebinding); needs origin care.
- A3: reuse Chrome DevTools Protocol / Playwright attach and the test hooks. Dev only, exposes everything, fragile.

### B. Protocol
- **B1 (recommended)**: JSON-RPC 2.0, newline-delimited. Methods carry a JSON Schema for params / result. `rr.hello {token}` returns app version, API version and the method list as `name + schema hash`, so later features add methods without a version bump. Notifications (events) can be added later on the same wire.
- **Errors**: stable codes in `error.data.code`: `busy`, `invalid` (+ `data.path`), `disabled` (+ reason), `unknownMethod`, `unknownCommand`, `noEditor` / `noOutput` (window reloading / crashed), `timeout`, `relaunching` (reserved, not emitted: a `{relaunch: true}` answer is given only once the switch is going ahead, after which further calls end in `noEditor` / `noOutput` or a closed socket; R704). Added in AI01 (orchestrator, 2026-12-06): `unauthorized` (no / wrong token), `parse`, `invalidRequest`, `internal` (JSON-RPC framing / unexpected failures).
- `data.path` is an array of segments rooted at params (numbers for indexes).
- **Ordering**: a write returns a revision (`seq`); reads and captures accept `afterSeq` and wait until the output has rendered at least one frame with that revision. This gives the agent's loop "edit -> applied -> drawn -> capture" without sleeps.
- B2 (rejected in the draft): expose `host/protocol.ts` messages directly. Internal, change often, bypass the document / undo.

### C. Minimal method set
- `rr.hello`, `rr.status` (app / project / scene, engine status, `playing`, error count, panic state, read-only). `rr.status` never fails because one window is down: that window's fields are null and `windows.<role>` is `down` (AI01).
- `commands.list` (id, title, window, enabled, disabledReason, effects, arg schema), `commands.run {id, args}` -> result (may be async; a relaunching command answers `{relaunch: true}` before the socket closes).
- `scene.get {layer: authored | runtime}`: authored from the editor document, runtime from the output's mirror.
- `scene.apply {ops, label}`: one transaction = one undo step, the same validation as the inspector; result `{seq}`; refused with `busy` during a drag (returned, not only logged); during Play the result says `discardedOnStop: true`.
- `selection.get`.
- `console.read {after?: id, level?}` -> lines + `dropped` when the cursor fell out of the 500-line window. `level` is a minimum severity. `console.read` itself is not logged to the Console (a polling reader would fill the window with its own lines; AI03).
- Cap refusals use code `invalid` with `data.refusal` (e.g. `sdf-map-cap`) and `data.detail` (AI03).
- `diagnostics.get`: structured errors per function (function id, file, line, col, message, stage).
- `capture {target: game | scene | editorWindow, width?, height?, afterSeq?}`: `game` / `scene` read back the engine's frame on the output side; `editorWindow` uses `capturePage` (UI checks). PNG written to `<temp>/render-riff/captures/` (outside the project: no watcher / git noise; capped count), path returned; optional `inline: true` (base64). With the Scene view closed, `scene` is refused with `disabled` + `data.reason` (`sceneViewClosed` / `stage3Closed`) instead of opening UI (AI04).
- Not in the slice: `selection.set`, a dedicated function-apply method (the AI edits files; the watcher reloads the editor text but applying stays explicit, as for a human editing outside the app: the AI runs `commands.run {id: 'editor.apply'}`, then `diagnostics.get` reports; AI05), Frame Debugger data, MIDI, subscriptions.

### D. Commands seen from outside
- Every command is listed (no opt-in flag that leaks as commands grow). Each command declares **effects**: `relaunch`, `dialog`, `output` (affects the live output: panic, placement, fullscreen), `destructive`. A policy refuses some effects from the API (G).
- **Arg schema replaces `CommandArg`**: JSON Schema is the source; the palette's completion derives from it (enum). Applied to new commands and document commands in the slice, the rest later.
- Document commands (scene / play / project) move to window-level registration so the API does not depend on which panels are open; UI-state commands (palette, tools) stay mounted.

### E. Fronts
- **E1 (recommended)**: an MCP server as a small Node stdio process in the repo, connecting to the socket; tools map 1:1 to the methods; `capture` returns an MCP image. Claude Code / Codex configs point at it. The same bridge takes `--call <method> <json>` for shells (a full CLI later).
- E3 (later): a terminal-like panel in the editor over the same API.
- The bridge never launches Electron; with no app running it says so and suggests `npm run dev:bg` (focus rule).

### F. Which running app
- Discovery files in a fixed per-user directory independent of userData (`~/.render-riff/instances/<pid>.json`; `%LOCALAPPDATA%\render-riff\instances` on Windows): socket path, token, project root, worktree root, app version, dev / packaged. Removed on quit, stale ones dropped by pid check. Env `RENDER_RIFF_API` overrides (e2e / tests).
- The bridge picks the instance whose worktree / project root contains its cwd, else the only one, else asks (`--instance`).
- Added (2027-01-01): the browser dev version (`npm run dev:web`) opens the endpoint too and writes its start time in seconds, so an app of the same worktree is picked first. Rejected: newest first (opening a tab would move an agent from the app to a throwaway copy) and off by default (the usual case is the browser version alone).
- e2e runs do not open the endpoint unless a test asks.

### G. Safety
- Token required (the main defence: Windows named pipes have no 0600); the discovery file is readable only by the user.
- Default: on in dev runs, off in the packaged app (a flag / env to turn it on; Preferences UI later).
- Refused from the API by default: effects `output` (panic changes, output placement, fullscreen) and `relaunch` unless the request says `allowRelaunch`; their state is readable through `rr.status`.
- Every external call is logged to the Console (source `api`). (A header chip "API connected": later.)
- External edits are normal undo steps the user can undo.
- Methods too (F5-8, 2026-12-22): adopted: a method declares effects (`writesProject` = rewrites project.json; `modules.set`), and main's router refuses the effects its policy lists with `disabled` before the handler runs (env `RENDER_RIFF_API_REFUSE=writesProject`; default: nothing refused, so `modules.set` runs as before). Rejected: refusing `modules.set` by default (the AI is meant to switch plugins, A10) and a per-handler check (each new writing method would have to remember it; the router sees every call). Why: the same "effects, not names" rule as commands (D), in one place.
- Amended (S1a, 2026-12-24, plan shared-ai-access): every method declares required `traits` instead of optional effects: `access` read / write, `undo` app / own / none, effects `writesProject` / `live` / `file` / `external`, and `dynamic` (depends on the arguments: declared as the worst case, so refused as a whole). The default still refuses nothing.
- Amended (S1c, 2026-12-24): the params that do what an `output` command does (`panic.mode`, `play.standalone`; one list, `renderer/src/api/output-params.ts`, always checked on the declared id) are out of the API's reach by every way in, not only `params.set`.
- Amended (S2c, 2026-12-24, decision 0047): the endpoint, discovery files, router, window bridge, traits and the MCP server come from the npm package `app-mcp-bridge`; the wire, the files on disk, the names and the tools are unchanged. `writesProject` is render-riff's own effect beside the package's `live` / `file` / `external`.
  - Adopted, presets: `remote.preset` leaves them out, names them in `warnings` and writes the rest; a preset with nothing else to write is refused (`disabled`). The Remote panel and the phone write them.
  - Adopted, timelines: `timeline.apply`, and any command the API runs (undo / redo too), is refused as a whole when the resulting document adds, removes or changes a param track on them. The two documents are compared, not the op names: the tracks in order, plus the custom easings they use (a shared easing is part of the track's values). Other edits of the same timeline pass. The timeline's duration, frame rate and tick resolution are not part of a track, so they stay editable although they can move when its keys play.
  - Adopted, commands: one check in the editor's timeline documents (`timeline/docs.ts`), active while a command runs for the API (`api/origin.ts`). API undo / redo is refused when the step changes such a track, also a step a person made; it stays in the history for them.
  - What a track can reach (run in the app, 2026-12-24): a track on `panic.*` is never evaluated, whoever made it (RA2, `packages/timeline/src/bind.ts`), so for `panic.mode` the timeline rule only keeps the file clean. A track on `play.standalone` does fire, while the Stage 3 view is open and at the next trigger poll (a MIDI, remote or `params.set` write); that is the way in the rule closes.
  - Allowed: playing a timeline a person made with a `play.standalone` track (`timeline.play` / `seek` / `preview`, Play, a director added with `scene.apply`). The person put it there, and refusing would make that timeline unplayable from the API.
  - Rejected: refusing a preset as a whole (the rest of it is harmless, and presets already report what they skip); dropping only the offending ops of a `timeline.apply` (it is one all-or-nothing undo step); a check per command (each new one would have to remember it); refusing by op path (a `set` of `tracks` or of an easing gets around it); refusing the write when the timeline plays (it cannot tell who made the track).
  - Not covered: files written directly on disk (`remote.json`, `timelines/*.timeline.json`, scripts).

### H. X2 layer 1: AI-friendly data formats (standing rule)
- Every file format: text, `kind` + `version` at the top, stable ids (never array positions as identity), deterministic key order and formatting, no inline binary, errors name the file and the JSON path.
- One schema per format, generated from the TypeScript types in `packages/scene` (not hand-written twice); validated by tests. In the slice: the scene file only.
- The format an export player reads (X1) and the format an AI reads are the same.
- Compact numeric arrays on one line (transforms): if adopted, now (few scene files), with a version bump in one go.

### I. Shared vocabulary with F1 scripts and X1
- `SceneOp` + entity ids are the only edit vocabulary. The core API writes the authored layer (undo); F1 scripts write the runtime layer (inside the output, synchronous). Op and query types live in `packages/scene`; renderer / host types never leak into API schemas (also what X1's middle layer needs).

## Rejected (draft)
- A2, A3, B2 above. An opt-in "safe without focus" flag per command (focus is not the risky property; effects are).

## User answers (2026-12-06)
- G: on in dev runs, off in the packaged app (env / flag turns it on; Preferences UI later).
- G: effects `output` (panic / blackout, output placement, fullscreen) refused from the API by default; their state is readable.
- E: MCP first (with `--call` for shells); the in-editor terminal panel later.
- H: compact numeric arrays on one line in scene files, adopted now with a version bump in one go.

Implementation plan: plans/completed/f7-ai-control.md.
