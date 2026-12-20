# F1 Scripts

- Started: 2026-12-06
- State: slice A done 2026-12-07 (pushed); slice B tasks done 2026-12-08 (SB00-SB07, SB03b, SB05b); slice B final review done 2026-12-08; scene v6 / v7 done 2026-12-08 (decision 0024, plans/completed/scene-v6.md); check-speed done 2026-12-09; slice C in progress
- Related: decisions/0022 (the design), plans/active/stage5-roadmap.md (F1, F2, F5, X1, X2), decisions 0011 #12 (time), 0014 (layers, ops), 0015 (components, extensions, P404 Play / Stop), 0021 (AI API)

## Goal

Users write behaviour as TypeScript component types in `scripts/` with an outside editor, attach them to entities like built-in components, tune their props in the inspector while running, and reach other components, VFX and plugin inputs (iPhone, MIDI) through typed modules. Built-in Orbit / Follow run on the same runner. Scripts run in Play only, never rewrite the saved scene (except "keep this value"), and code changes apply on Restart.

## Acceptance criteria

- [ ] Existing scenes load (migrated to the component list) and Orbit / Follow behave as before on the new runner (existing e2e unchanged).
- [ ] A user writes `scripts/spin.ts`, adds the Spin component from the inspector, Play moves the entity; a props edit in the inspector takes effect at once; Stop restores the authored pose; "keep this value" bakes a chosen value.
- [ ] VS Code shows type errors for a wrong prop, a missing script import and a disabled plugin import (generated `.render-riff/types/` + `tsconfig.json`); the same errors appear at Play in `diagnostics.get` (stage `Script`, file / line / col) and the Console.
- [ ] Use case 1: MIDI (debug keymap virtual device) / params drive motion.
- [ ] Use case 2: a script drives another component through `ref(Orbit)` and fires a VFX burst.
- [ ] Use case 3: a script reads the iPhone pose (`render-riff/iphone`) and moves another entity (fake sender in e2e).
- [ ] A throwing script disables only its instance; a hung output is recovered by the watchdog without scripts; the trust prompt appears once per project per machine.
- [ ] `scene.get {layer: 'live'}`, `scripts.status`, `project.writeTypes` work through the MCP bridge.
- [ ] `harness check --since auto` passes; `--full` before push. No focus steal (`scripts/frontmost-watch.sh` around the e2e).

## Tasks (in dependency order)

Slice A: foundation, no user code

| # | Task | State | Notes |
|---|---|---|---|
| SA01 | Scene v5: components as a list `[{id, type, data}]`, migration v4 -> v5, validation, ops address list items by id; editor (inspector, hierarchy, Add menu), API schema follow | done (0c78e04) | `ops.ts` `set` replaces array elements only (Fable): add id addressing |
| SA02 | `defineComponent` / `defineModule` + module registry (enabled state, dependencies) in `packages/scene`, replacing `behaviour.ts`; props schema builders (`number()`, `ref()`, ...), `events` reserved | done (e497d29) | pure + unit tests |
| SA03 | Runner: stages, systems with `order`, frame order of 0022 B on `HostFrame` (`time`, `dt`, `steps`, `fixedDt`); `ctx.time / dt / fixedDt / timeline.time`, seeded `ctx.random` reset by Restart; per-instance exception isolation; Play only | timeline stages are no-ops until F2; done (84c1ea9) |
| SA04 | Override patch (`effective = authored ⊕ patch` in `packages/scene`), per-frame effective values for transforms and actor data (mesh / light / SDF, today only cameras), cleared on Stop / Restart; inspector "Driven by script" + ghost; script wins over a Play gizmo drag | done (6309eb1), look check OK (2026-12-07) | |
| SA04b | Decision 0023: in Play no ghost; gizmo / picking / outline on the effective pose; gizmo handles of script-driven fields disabled; inspector shows driven fields read-only with effective values, one "Driven by script" label | done (728b639), look check OK (2026-12-07) | from the SA04 look check |
| SA05 | Access API: `getComponent / getComponents / findEntity / getChildren`, `ref()` resolution, Animatable props read every frame | done (b22de8d) | |
| SA05b | Component enabled toggle in the inspector header (Unity / UE style): Edit saves `data.enabled`, Play edits drop on Stop; the runner already honours it | done (32085bd) | user 2026-12-07 |
| SA06 | Orbit / Follow rewritten with `defineComponent` on the runner; hand-written code leaves `scene-cameras.ts` | done (4240e63) | e2e for Orbit / Follow unchanged except the C403 ghost (0023) |
| SA07 | "Keep this value": choose values during Play, written to the authored scene on Stop (command + inspector action + API) | done (b91a4b2), look check OK (2026-12-07) | |
| SA05c | Scripts write other components' props: the override patch covers `components[id].data[key]`, writes through `getComponent` results, inspector "Driven by script" / read-only for driven props, API refusal, Keep after Stop bakes them | done (5dc80cb) | user 2026-12-07; before SA08 so `live` includes props |
| SA08 | API: `scene.get {layer: 'live'}` | done (df169b2) | |

Slice B: user scripts

| # | Task | State | Notes |
|---|---|---|---|
| SB00 | Component fields as in Unity / UE (0022 C): a component writes its own props (to the override patch, 0023 rules); `state: () => ({...})` private per-instance fields; Orbit / Follow move their WeakMap state to `state` | done (531b541) | user 2026-12-07; `packages/scene` runner + types |
| SB01 | Spike: privileged scheme + CORS, CSP of the shared `index.html`, generation in the path, specifier rewriting, `stripTypeScriptTypes` in main; record the result | done (71cc3ab), go | gate for SB02; docs/references/scripts-loading-spike.md |
| SB02 | Loader: `project` module from `scripts/**` (recursive watch), import at Play / Restart, Edit import for the props schema only, "changed: Restart to apply", load / syntax / disabled-plugin diagnostics | done (aa5088d) | |
| SB03 | Props schema to the editor; inspector controls for props, `ref()` pickers filtered by component; Add Component lists project components; missing file / type shown like Missing; editor registry knows project types (Keep after Stop of user script props, no Missing) | done (adc07bd) | |
| SB03b | Prop controls by definition: `number({min, max})` -> slider (one undo step per drag), else number field; a saved value that no longer fits a changed schema resets to the default with a Console line (0022 C) | done (92b3d1d) | user 2026-12-08, from the SB03 questions |
| SB04 | Types: `.render-riff/types/*.d.ts` (core + enabled modules), `tsconfig.json` when absent, gitignore hint, `project.writeTypes`; rewritten on open / plugin change | done (adda904) | |
| SB05 | Safety: main-side watchdog (reload without scripts), crash-loop breaker, Panic Safe stops scripts, trust prompt (lists the output preload powers), output reload restarts scripts fresh | done (6c9a510) | the trust prompt comes before the first load of a project's scripts, the Edit schema import included (top-level code runs there; SB02) |
| SB06 | Diagnostics stage `Script`, Console lines, `scripts.status`; inspector "Open in editor"; script exceptions carry file / line | done (3e927eb) | |
| SB05b | Panic Safe stops only project scripts; built-in components (Orbit / Follow) keep running so the camera does not jump during a show | done (0b46183) | user 2026-12-08 (SB05 question 1: b) |
| SB07 | Scripts write nested Post Process Volume fields (patch paths below `components.<id>.data.<key>`) | done (50bb0ce) | user 2026-12-07; |

Slice C: plugins

| # | Task | State | Notes |
|---|---|---|---|
| SC01 | iPhone plugin module: `iphoneCamera` driving as a behaviour of the iphone module, `render-riff/iphone` exports (pose, ...), disabled handling | done (merge 7974a4a) | |
| SC02 | MIDI plugin module: `render-riff/midi` (CC values, note events); panel / mapping UI unchanged | done (2761515) | |
| SC03 | MIDI debug keymap: virtual device in the editor and dev builds (Game view focus), keymap JSON in the MIDI plugin settings, on / off in the MIDI panel (off by default) | done (merge 94d8d9a) | |
| SC04 | Module list with dependencies (read-only) and the enabled state in `project.json` (hand-edited until F5's toggle UI) | done (merge a17f65e) | |
| SC04b | VFX script API: `render-riff/vfx` exports actions such as `burst(vfx, n)` (0022 C) and its `.d.ts`, for use case 2 | done (merge ed73134) | slice B review 2026-12-08: no task covered the VFX burst |
| SC05 | Demo scene in `sketches/` + e2e for the three use cases | done (merge d40c16e) | |

Slice D: spawn (decided after A-C are tried)

| # | Task | State | Notes |
|---|---|---|---|
| SD01 | spawn / destroy / prefabs; runtime-layer ownership moves to the output (Fable: snapshots, `seq`, `beginPlay` / `endPlay`, `play.link` carry it today) | todo | maybe its own plan |

## Facts for implementers (verified 2026-12-06, Fable review)

- One `renderer/index.html` with a static CSP `<meta>` serves both windows; no custom protocol exists; windows are `sandbox: true`; origin `http://localhost` (dev) / `file://` (packaged): `import()` of a custom scheme is a cross-origin module fetch (privileged scheme registered before ready: standard, secure, corsEnabled; JS MIME; CORS header).
- Bare `'render-riff'` cannot resolve under this CSP (no import map): main rewrites specifiers (`'render-riff/x'` -> the API module URL, `./util` -> `./util.ts`), shifting columns on that line only. Use a generation in the path, not `?v=`.
- The project watcher is per directory + file and reloads editor text only; `scripts/**` needs a recursive watch.
- The editor owns both scene layers today (snapshots carry `runtime`, one `seq`, `beginPlay` / `endPlay` / `adoptPlaySceneDoc`, `play.link`); only camera poses are output-local; lights / systems repack on `mirror.revision` only.
- Q118 output reload keeps params only.
- `stripTypeScriptTypes` (Node 24 in Electron 45) keeps positions; erasable syntax only.
- Time: `host/time-skipper.ts` (update side), `host/time-accumulator.ts` (fixed side, 1/120 s, max 2 steps), `HostFrame` in `host/render-host.ts`.
- MIDI: `renderer/src/midi/` (output-window singleton -> `midi[16]` uniform, slot -> param bindings, `midi.state`), permission `main/midi-permission.ts`.

## Progress log

- 2026-12-06: design draft, Fable review, grilling rounds 1-10; decision 0022 adopted.
- 2026-12-06: slice A started through task-orchestrate (SA01 first).
- 2026-12-06: SA01 done (0c78e04): scene v5, components `[{id, type, data}]`, migration with deterministic ids `c-<type>` (editor-added components get random `c-` ids), op paths address list items by id, `set ['components', <new id>]` adds and a set without value removes; helpers in `packages/scene/src/components.ts`.
- 2026-12-07: SA02 done (9430050..e497d29): `defineComponent` + props schema builders (type tests via tsc), `defineModule` + module registry in `packages/scene/src/modules.ts` (unknown deps / cycles refused, a module is disabled when a dependency is), built-in `render-riff` / `render-riff/vfx` always on, `behaviour.ts` removed. Ref props store an entity id or null; number props store `Animatable<number>`.
- 2026-12-07: SA03 done (bd9aa31..84c1ea9): runner `packages/scene/src/runner.ts`, wired in the output by `host/script-output.ts` (Play only, restart from engine-service), exceptions disable the instance with a Console `script.error`; e2e `scripts.spec.ts`. Teardown policy and lateUpdate systems wait for the user (asked at the SA04 stop).
- 2026-12-07: SA04 done (3ac4b52..6309eb1): override patch `packages/scene/src/override.ts` (one owner per field, dropped with the instance / entity, Stop / Restart clear it), scripts write with `ctx.write`, the output renders `scripts.view(sceneMirror)` with no per-frame ops, inspector "Driven by script", Scene view ghost of the authored pose. Look check by the user 2026-12-07: inspector label shows, motion and Stop restore OK; the user dropped the ghost (decision 0023) -> SA04b.
- 2026-12-07: SA04b done (bb7fe6c..728b639): no script ghost; the Scene view gets the override patch with each tab frame, the inspector a `script.values` event (at most every 100 ms); driven fields read-only, the tool of a driven field locked. C403 ghosts of Orbit / Follow go when SA06 makes them scripts. 12 pixel / GPU e2e fail on this Mac also at 44ffac4 (tech-debt 2026-12-07).
- 2026-12-07: user answers: SA04b look check OK; teardown policy, lateUpdate systems and disabled-keeps-writes adopted (0022 B); API refuses Play-time sets of driven fields (0023, folded into SA05); component enabled toggle -> SA05b. The pixel e2e failures likely come from today's external 1x display (the off-screen window lands right of it): the user will unplug it for a re-run; if confirmed, a fix task before the final review.
- 2026-12-07: SA05 done (e37bac0..b22de8d): access API on `ctx` (`getComponent` / `getComponents` / `findEntity` / `getChildren`), entity views write the override patch, props frozen; `scene.apply` refuses Play-time sets of driven fields (`data.refusal: script-driven`). Its check passed the full e2e with the external display still attached, so the morning's pixel failures were transient (no unplug needed).
- 2026-12-07: SA05b done (15c155e..32085bd): an Enabled toggle heads every component section (also Missing ones; `ops.ts` allows only `['components', id, 'data', 'enabled']` on a Missing component), undoable in Edit, dropped on Stop in Play.
- 2026-12-07: SA06 done (11265c6..4240e63, see the entry above). SA07 done (ec5bf1b..b91a4b2): Keep after Stop marks in the editor store, baked on Stop / Restart as one undo step (driven fields bake the effective value at Stop), inspector Keep button, command `scene.keepAfterStop`, API `scene.keep`. Look check pending.
- 2026-12-07: SA07 look check OK; Restart baking kept values like Stop is OK (user). The user wants scripts to write other components' props (0022 C changed) -> SA05c before SA08.
- 2026-12-07: SA05c done (415ca7e..5dc80cb): component props in the override patch, writable `ComponentHandle`s, own `self.props` refused, driven props in the inspector / API refusal / Keep. Limits: Keep skips props of USER script components (the editor shows them Missing until slice B registers project types in the editor); a `scene.apply` path that picks a component by integer index is not refused (final review).
- 2026-12-07: SA08 done (df169b2): `scene.get {layer: live}` from the output (`scripts.view(sceneMirror).scene`), `afterSeq` waits as `runtime`, e2e `api-live.spec.ts`. All slice A tasks done; next `--full` and the final review.
- 2026-12-07: final review: `--full` pass=24 fail=0 at 4a76789; 4 reviewers (spec / concurrency / authz / completeness) -> RV01 (ce738e9: reserved ids, registry-checked script writes, no script `data.enabled`, Missing whole-item set limited, reserved hook warning) and RV02 (ecbb3de: index-addressed refusal, Keep flush / prefix keeps / resend on relink, editor caches cleared when Play ends, Post Process Volume on the effective scene, `diagnostics.get` stage `Script`, docs and "type not loaded" wording). Accepted limits: the API refusal can miss a set in the same frame as a script's first write; Keep on user script props and script error file / line wait for slice B. Open: own `self.props` writes (refused now), nested post fields from scripts.
- 2026-12-07: SA06 done: `packages/scene/src/core-components.ts` (`Orbit`, `Follow`, `lateUpdate`, state per instance in a WeakMap, exported by the core module `render-riff`), `pose.ts` (double-precision pose math), `ctx.worldMatrix(e)` (effective world matrix now; runner option `externalWorld` = the iPhone capture pose, fed by the engine service from `Stage3Runtime.capturePose()`). `scene-cameras.ts` keeps only capture driving, the blend and the Game view mouse input (it reads the EFFECTIVE scene, so the script-written pose is the camera pose). The C403 ghost driver is only `capture` now (iPhone Camera, until slice C). Known differences: a disabled Orbit / Follow keeps its last pose (0022 B disabled-keeps-writes; it used to return to the authored pose); a mover whose target is moved by a later mover (scene order) sees it a frame late; poses go through the scene's float32 world matrices (about 1e-7).
- 2026-12-07: props / state as in Unity / UE (user): own props writable, private `state` (0022 C). SB00 done (531b541): own props go to the override patch, `self.state` per instance (fresh at Play / Restart / add), Orbit / Follow state moved from WeakMaps; orchestrator `--since` 20/0 (e2e 269).
- 2026-12-07: SB01 done (5a4be36..71cc3ab): go for SB02. Design: privileged `rr-script://g<gen>/scripts/...` (generation as host), `stripTypeScriptTypes` in main, specifier rewrite to shim modules re-exporting an output-only API global, CSP `script-src rr-script:` (product change in SB02). Packaged not checked yet (SB02 smoke). Orchestrator picks for SB02: API global `__rrScriptApi`, `es-module-lexer` as a declared dependency.
- 2026-12-08: SB02 done (9b92d4a..aa5088d): `rr-script:` scheme in main (strip + es-module-lexer rewrite, generations, paths confined to `scripts/`), output API global `__rrScriptApi` with shim export names taken at run time from the API object (no hand list), Play / Restart reload, Edit schema-only import, diagnostics (stage `Script`, file:line:col), CSP `script-src 'self' rr-script:`, packaged smoke `script=ok`. Check 19/1: e2e 263 passed, 2 known flakes (hud lane toggle, window-split A11) passed alone.
- 2026-12-08: SB03 done (477450b..adc07bd): both windows register project component types from the props schema (owner `project`), inspector controls per prop (range numbers as a clamped NumberField), Add Component "Project scripts" group, "changed: Restart to apply" row (on every project component: the change event has no file names), Keep after Stop on user script props, deleted script -> Missing with data kept. Check 20/0. Asked the user: Slider for range numbers? reset values that no longer fit a changed schema?
- 2026-12-08: SB04 done (fdf6799..adda904): `.d.ts` generated by `scripts/gen-script-types.mjs` from `packages/scene` (committed bundle in `apps/desktop/resources/script-types/`, extraResource; drift test and export-vs-runtime test), written on start / module-set change / `project.writeTypes`; `tsconfig.json` created only when absent; `.gitignore` hint in the Console. Plugin modules (slice C) add their `.d.ts` to `MODULE_TYPES`. Check 19/1: window-split A11 (known, tech-debt) passed on rerun.
- 2026-12-08: SB03b done (3da90ad..92b3d1d): `number({min, max})` is a kit Slider (one undo step per drag; the Slider's typed value no longer commits twice), misfit prop values reset to the default on schema load / scene load / Stop (not during Play), one Console line each, outside the undo history (the inverse would restore an invalid value and is refused; user ok 2026-12-08); the output reads misfits as the default. Check 20/0.
- 2026-12-08: SB05 done (8a54a84..6c9a510): trust prompt (kit Dialog; Trust and Run / Don't Run saved per machine and project; Escape = this session; File > Run Project Scripts... to allow again), heartbeat watchdog reloads a hung output without scripts until the next Play, crash-loop breaker, Panic Safe stops the runner (built-ins too), output reload restarts scripts fresh. E2E trusts every project only in unpackaged builds (`RENDER_RIFF_E2E=1`; `RENDER_RIFF_SCRIPT_TRUST=ask` shows the prompt). Check 19/1: grade A7 (known vsync budget) passed alone. Asked the user about the two choices above.
- 2026-12-08: user answers on SB05: Panic Safe stops only project scripts (SB05b); trust prompt as built (Don't Run remembered per machine, Escape = this session) ok.
- 2026-12-08: SB06 done (2936b26..3e927eb): runner exceptions of project scripts carry file:line:col, API `scripts.status` (trust, gate, generation, components, changed, diagnostic counts), Open in editor from the inspector and Console lines (no line number: `shell.openPath`). Check 19/1: SC04 move gizmo (known) passed alone. Note: 3e927eb also carries the orchestrator's docs of SB05b / the roadmap idea (staged while the implementer committed).
- 2026-12-08: scene data model (user): actor folded into components (entity = transform + components, as UE6 Scene Graph / Unity) is planned after slice B and before slice C, so slice C builds the iPhone Camera as a component; designed as a decision with a Fable review. Rotation stored in degrees goes into the same scene version (user ok; stage5-roadmap open questions).
- 2026-12-08: SB05b done (b740449..0b46183): Panic Safe holds only project (non built-in) modules' instances and systems; built-in Orbit / Follow keep running; held instances' override fields are dropped; `scripts.status` read-only in the rr-mcp bridge. Check 19/1: grade A7 + SC04 (known) passed alone.
- 2026-12-08: SB07 done (b24edf5..50bb0ce, paused and resumed): override fields go below `data.<key>` at any depth for actor and component data alike; a partial object write owns the leaves it gives (other keys keep their values); post volume rows driven / read-only, `scene.apply` refusal and Keep after Stop on nested paths; the post sync reads effective nested values. Check 19/1: grade A7 (known) passed alone. Slice B tasks all done; next: `--full`, final review.
- 2026-12-08: slice B final review: `--full` pass=24 fail=0 at a9e7ae0 (e2e 276); 4 reviewers (spec 2, concurrency 4, authz 2, completeness 6; no high) + refutation of completeness C3 (correct, low risk: packaged window import of `rr-script:` unverified, no packaged-only code path found). Fix tasks RB01 (main: symlinks in the types writer, trust write failure, serialised type writes, ignored script files diagnosed, folder diagnostics open) and RB02 (output: load timeout / gate release on Stop, `loading` flag, param-bound field restore, docs, tech-debt line for the packaged window import). Decided (orchestrator's recommendation, user said continue): trust per project path; param restore on writer gone (0022 C / E). VFX burst API moved to slice C (SC04b).
- 2026-12-08: RB01 done (52a4b3e..f103276): types writer never writes through symlinks (refuses a symlinked `.render-riff` / `types`), one queue for type writes, a failed trust save still settles `scripts:begin`, non-`.ts` script files and files past the limit are named in the Console, Console Open only on `.ts` and open failures shown. RB02 done (577612d..bb31e28): script loads time out (`scripts:begin`, and each import after 15 s: that file becomes a diagnostic, the others load), `loading` stays on while a load is queued, Stop opens the Play gate, a `{param}` field written by a script gives the live param back when the writer goes during Play (Stop restarts the output, so params are at their defaults anyway), docs fixed, tech-debt line for the packaged window import. Slice B done.
- 2026-12-09: slice C started. SC01 (iPhone module) and SC02 (MIDI module) run in parallel worktrees (e2e queue on the machine-wide lock, CS01); then SC04b, SC03, SC04, SC05.
- 2026-12-09: SC01 done: `render-riff/iphone` plugin module (`packages/scene/src/iphone-module.ts`, registered as a built-in plugin, enabled, not always on): `IphoneCamera` (type `iphoneCamera`) writes the capture pose to the override patch in `update`; exports `getPose` / `getTrackingState` / `IphoneCamera` (sampled once per frame by an update-before system from `iphoneInput`, fed by the output's stage-3 runtime); `scene-cameras.ts` no longer drives the capture, a capture camera is usable only while the module is active; runner `externalWorld` and the C403 capture ghost removed (0023). Disabled module: no instance, no types, import = Play diagnostic; the editor does not yet show it as inactive (SC04). e2e `project-scripts.spec.ts` SC01 test (a project script reads the pose while the demo clip plays).
- 2026-12-09: SC02 done: `render-riff/midi` plugin module (`packages/scene/src/midi.ts`; `cc` / `ccRaw` / `notes` over `midiFeed`, latched by its `update` / `before` system; channels 1..16), the output's MIDI input feeds it (`onMidiMessageMidiInput`; `receiveMidiMessage` for SC03's virtual device), Play / Restart reset it, `.d.ts` in `MODULE_TYPES` checked against the runtime types.
- 2026-12-09: SC02 done and merged (08bc104, conflict fix 2761515): `render-riff/midi` (channels 1..16 like the panel, CC / notes latched per frame; onEnable / start see the previous frame, accepted). Orchestrator decisions on SC01 questions: iPhone Camera in Play shows only "Driven by capture", Keep of the capture pose stays; editor display of disabled plugin components and the dead C403 ghost code go to SC04. Check 18/2: grade A7 (in the apply window, load 10-40; 3/3 alone at load 5-7) and a sketch-files vitest timeout (passed alone). Next: SC04b and SC03 in parallel worktrees (prompts from `.claude/skills/worktree-task/prompt-template.md` + `.harness/state/instructions/slice-c-common.txt`), then SC04, SC05.
- 2026-12-09: SC04b (worktree sc04b-vfx-api) and SC03 (worktree sc03-midi-keymap) started in parallel from 3a45be5.
- 2026-12-09: SC03 done and merged (7fb9bd7, merge 94d8d9a): Inspector MIDI section "Keyboard device" (off by default, remembered per machine, available in every build but inert until turned on); Game view keys -> `midi.virtual` command -> output `receiveMidiMessage` (same path as a real device); keymap JSON with a shipped default (`midi/keymap.default.json`), editable in the section, stored in the editor's localStorage (`rr.midiKeymap`), not project.json (SC04 owns project.json plugin state). Text fields and Cmd/Ctrl/Alt chords ignored. Check 19/1: frame-debugger D401 and restart frame timing under load 13-22 with SC04b's e2e, passed alone.
- 2026-12-09: SC04b done and merged (23e3150, merge ed73134; CHANGELOG conflict with SC03 kept both): `render-riff/vfx` exports `burst(vfx, n)` and type `VfxTarget` (entity view / id or `ctx.getComponent(e, 'particles')`); the output hands bursts to the stage-3 VFX lanes the same frame whatever the lane's Throttle (a sleeping lane wakes, sleeps again after 1 s at Throttle 0); outside Play or on a missing / disabled / non-VFX target: no-op + console.warn once per target. Bursts spawn only while a capture (iPhone or clip) is live. Out-of-scope minimal edits accepted: stage3-runtime.ts (burstVfx), gen-script-types.mjs + test, script-loader.test.ts. Warnings go to the output's console.warn (like RV01 warnReserved), not the editor Console -> SC04. Check 19/1 (script-loader test, fixed in 23e3150); e2e 279 passed.
- 2026-12-09: SC04 done and merged (db0f50a, merge a17f65e): `project.json` `settings.modules` (`{"render-riff/midi": {"enabled": false}}`) read at every script load (Play / Restart / schema load), so edits apply at the next Play / Restart; always-on and unknown entries ignored with a project.json diagnostic; dependents follow; `.render-riff/types/` rewritten. Inspector global "Modules" section (read-only list, kind, enabled / why, dependencies); components of a disabled plugin shown inactive (data kept). Output script warnings (vfx burst no-ops, reserved hooks) reach the editor Console as `script.warn`. C403 ghost code removed; iPhone Camera shows only "Driven by capture"; `.capture-result/` ignored by ESLint / Prettier. Check 19/1 (inspector section list, fixed and re-run: inspector / frame-debugger / smoke 26 passed, project-scripts 26 passed; frame-debugger D401 under load passed alone). Merge was clean on top of start; the full re-check is left to the pre-review `--full`.
- 2026-12-09: SC05 done and merged (a292028, merge d40c16e): demo scene `sketches/scenes/f1-demo.scene.json` (force-tracked: `sketches/scenes/` is gitignored) + `sketches/scripts/f1-demo/` (midiMover, orbitConductor, poseFollower, README); e2e `f1-demo.spec.ts` (keymap CC moves a cube; a note changes Orbit yaw and raises the alive particle count; the demo clip's pose moves the other cube; API values), passed under frontmost-watch exit 0. The e2e seed leaves the demo out unless `{withDemo: true}`. No product bugs found. Check 19/1: frame-debugger D401, stage3 T315, window-split A11 at load 17-21, each passed alone. All slice C tasks done; next `--full` and the final review.
- 2026-12-09: slice C final review: `--full` pass=24 fail=0 at 56ef7d1; 4 reviewers (spec 0, concurrency 1 medium + 4 low, authz 5 low, completeness 2 medium + 4 low; no high, every fix cost low, so no refutation). Fix tasks RC01 (output runtime: Restart / Stop order of VFX bursts and MIDI reset, `midi.virtual` validation / not-ready drop, warn sink caps / reset / dispose, burst warning when no capture is live) and RC02 (editor / main: iPhone Camera label with iphone disabled, project.json read failure logged, Modules section after a failed load, keymap tooltip / IME / `__proto__`, role test for `scripts:module-config`, Modules tests).
- 2026-12-09: RC02 done and merged (37251a0, merge eac82d1, clean merge so no merged check): CC1 (a disabled module's actor is not "Driven by"; a Live camera on it warns), CC3 (project.json read failure logged + diagnosed, plugins stay enabled), CC4 (Modules error state), CC5 (tooltip from the keymap, IME composition ignored), CC6 (ModulesList component test), C-AZ-4 (module-config role test), C-AZ-5 (null-prototype keymap). Not done, accepted: multi-line keymap editor (the UI kit has no textarea), e2e for iphone disabled (unit tests only), reload on project.json change in Edit. Check 20/0 (365 s).
- 2026-12-09: RC01 done and merged (5722c94, merge 6978068, clean): Restart / Stop drop pending bursts and reset the VFX output after the runner teardown (C1, C2); MIDI feed reset inside the gated load, a note-off whose note-on predates Play / Restart is dropped (C3, C4); `midi.virtual` payload validated, drops before the output is ready logged (C4, C-AZ-3); script warnings capped / truncated per run, once-keys reset on Play / Restart, sink cleared on `EngineService.dispose()` (C5, C-AZ-1, C-AZ-2); `burst` with no live capture warns once per run (CC2). Check 19/1 (stale script types, regenerated in 5722c94, test re-run alone); full e2e passed. All review findings handled; next `--full` before push.

## Open questions

None blocking slice A. Later: in-app editor, hot reload (revisit after use), audio plugins, F2 / F5 items listed in 0022 "Consequences".

## Decision log

- 2026-12-06 grilling round 1 (user: all ok, as recommended): Q1 two slices (slice 1 = load / run / props / hot reload / overrides of existing entities; slice 2 = spawn / destroy + runtime-layer ownership, MIDI / capture inputs, Animatable props). Q2 same realm + main-side watchdog in slice 1. Q3 script wins over a Play-time gizmo drag (ghost + "Driven by script"). Q4 modules are imported in Edit too to publish the props schema (top-level code runs in Edit). Q5 explicit apply by default (Code tab key, `editor.apply`), auto-reload on save as a setting. Q6 `ctx.state` is plain JSON, kept in the session store across output reload and hot reload. Q7 strip-types (no enum / namespace / parameter properties), `.d.ts` for VS Code, no in-app type check, no npm, relative imports; protocol / CSP / CORS spike first. Q8 one prompt the first time a project's scripts run on this machine. Q9 Orbit / Follow stay built-in.
- 2026-12-06: the user asked to re-define the scope of what scripts can do from the start before going further (round 2). The round-1 answers stand unless the scope changes them.

### 2026-12-06 user's principles for scripts (round 2, brainstorm; not yet decisions)

- Scripts are written in an outside editor (VS Code etc.). Editing inside the app would be nice but is undecided.
- No hot reload of script code while running (scripts get complicated; VFX may want it). But a property edited in the inspector must take effect while running.
- The lifecycle follows actors / components: update and fixedUpdate (physics step) are separate, like the existing `behaviour.ts` (start / fixedUpdate / update).
- A script can reach other components and VFX (the PaleGL actor + component structure).
- Aside: UE6 drops Blueprint for Verse, so being AI-friendly (text) matters a lot; how material / Niagara-like graphs fit is an open swing-back question (F4).

Facts checked: `behaviour.ts` has start / fixedUpdate / update keyed by actor or component type, but the app runs none of it; no physics engine in the app (correction, round 9: a fixed-step loop DOES exist, see round 9); Orbit / Follow are components whose per-frame code is hand-written in `scene-cameras.ts`.

### 2026-12-06 round 2 answers (user)

- Q13 (a): a script defines a component type (id declared in the script, not the file name); built-in Orbit / Follow move onto the same runner. Plugins should use a real module / namespace system (like UE5 modules): which APIs exist depends on which plugins are enabled, and that must be visible. This may make an in-app editor more important (open: how hard it is to give VS Code the same view).
- Q14 ok: one component type per file (default export); shared code under e.g. `scripts/lib/`, relative imports.
- Q15 ok (c): Play edits are dropped on Stop by default; a "keep this value" action bakes chosen values (props or anything else).
- Q16 ok: no physics engine in F1. But plugging in an own engine or any physics engine is a likely use case: that is what the fixed step is for.
- Q17 ok: onEnable / start / fixedUpdate / update / built-in / lateUpdate / onDisable / onDestroy; no awake (UE has none; clearer without).
- Q18 open: the user remembers getActor / getComponent-like methods. Fact: render-riff has none; PaleGL has `getActorComponent` (returns the first component, ignores the type), `findActorByName`, `findActorInSceneByName`; PaleGL lifecycle = start / fixedUpdate / beforeUpdate / update / lastUpdate (+ processPropertyBinder, postProcessTimeline), no awake.
- Q19 open: tied to the module question in Q13.
- Q20: forget Q10-Q12 for now; ask again later.

### 2026-12-06 round 3 answers (user)

- Q21 ok: modules by import path (`render-riff`, `render-riff/vfx`, `render-riff/ext/<plugin>`); a disabled plugin = a type error in VS Code + a diagnostic at Play.
- Q22 asked: is ignoring `.render-riff/types/` safe? (answered in round 4)
- Q23: external editor, but errors must really show there, including references to scripts the user added.
- Q24 ok (getComponent / findEntity / getChildren), but propose a better shape if there is one.
- Q25: changing the actor / component mechanism is allowed. The physics engine only runs in fixedUpdate; actors / components do not depend on which physics engine it is.
- Q26: left to Claude; fewer lifecycle stages are clearer. Fact (PaleGL `core/engine.ts`): beforeUpdate / lastUpdate exist at engine level (global hooks around the actor traversal); lastUpdate also per actor, after every update and before the transform update (camera follow).
- Q27 ok: project `scripts/` is the `project` module, same shape as a plugin; F1 builds `project` + built-in modules; loading outside plugins comes with F5.

### 2026-12-06 round 4 answers (user)

- Q22: answered: ignore is fine (types depend only on app version + enabled plugins; rewritten on open; an API call can write them too).
- Q28: likes `getComponent<T>`-style or `getComponent(self.entity, Spin)` with inference (TS assumed). (round 5: generics are erased at run time, so a value argument is needed.)
- Q29 ok: `ref(Entity)` / `ref(<component>)` props.
- Q30: unsure whether two of the same script are needed, but better to assume yes (UE5 allows several components; there they form a hierarchy).
- Q31: too many before / late stages? but maybe unavoidable; PaleGL may depend on them.
- Q32 ok: Orbit / Follow rewritten with `defineComponent`. Moving iPhone camera driving now (not F5) may be worth it: a clear cut of an existing plugin, and another use case.

### 2026-12-06 round 5 answers (user)

- Q33 ok: `getComponent(e, Spin)` (inferred) is the main form; `getComponents(e, Spin)` returns all.
- Q34 ok: components are a flat list per entity; hierarchy stays on entities (UE's "child actor" idea).
- Q35 ok: module systems name an entity stage + `order: 'before' | 'after'`; lateUpdate stays.
- Q36 ok: iPhone becomes the first plugin module in F1 (camera driving as an `iphoneCamera` behaviour, `render-riff/ext/iphone`, disabled = no types + Play diagnostic); toggle UI and outside plugins stay in F5. Another easy plugin trial is welcome if one exists.
- Q37 ok: inputs as modules; the user reads them as more or less plugins (iPhone especially).

Facts (2026-12-06, for Q37 / Q36): MIDI input exists and runs in the output window (`renderer/src/midi/`: Web MIDI singleton -> `midi[16]` uniform, slot -> param bindings, `midi.state` to the editor's MIDI panel; permission in `main/midi-permission.ts`). Audio input does not exist: the `audio[8]` uniform is always 0 (spec stage 1 note). VFX is `packages/vfx`.

### 2026-12-06 round 6 answers (user)

- Q38: asked why iPhone sat under `ext/` (answered in round 7: no strong reason; decision 0015 calls inputs "Extensions" and the code lives in `renderer/src/extensions/iphone`).
- Q39 ok: MIDI becomes the second plugin module in F1 (`render-riff/midi`, CC values + note events; panel / mapping UI unchanged). FFT / audio analysis will be a plugin of its own later.
- Q40 ok: a save during Play changes nothing until Restart / next Play ("changed: Restart to apply"); a save in Edit re-imports for the props schema only.
- Q41 ok: round-1 Q2 / Q3 / Q7 / Q8 stand; Q5 / Q6 withdrawn (Restart resets state).
- Q42 ok, plus: MIDI wants a debug keymap (keyboard -> MIDI CC / notes, to test without hardware). Fact: none exists in `renderer/src/midi/`.

### 2026-12-06 round 7 answers (user)

- Q43 ok: `render-riff/<name>` is reserved for modules shipped with the app (core, built-in modules, built-in plugins: `render-riff/iphone`, `render-riff/midi`); outside plugins (F5+) import under their own name (`@someone/foo`).
- Q44: the MIDI debug keymap should work in the editor and in dev builds (a development aid, not a performance feature).
- Q45 ok: `render-riff/audio-in` + `render-riff/audio-fft` (depends on audio-in) reserved, built after F1; module definitions carry dependencies from F1, and dependencies between plugins must be easy to see (fft requires audio-in).

(The scope summary drafted here is now decision 0022.)

### 2026-12-06 round 8 (user asked what a slice is; timeline: time-dependent things should follow the timeline, as in the user's megademo)

Facts from the megademo (`SESSIONS2025/SESSIONS2025Dev`, PaleGL `Player/player.ts`, `Marionetter/`):
- Timeline time comes from the sound's current time while it plays (else accumulated deltaTime), snapped to 1/60 and clamped; seek and loop set it directly.
- In the engine's beforeUpdate, `marionetterTimeline.execute({time})` sets actor values from the time (absolute, so seeking works), then the actor updates run.
- Components receive timeline values through `onProcessPropertyBinder(actor, model, key, value)` (e.g. `createTimelineMaterialPropertyBinderController('uPrimaryColor', 'pc')` writes a uniform) and the time through `onPostProcessTimeline(actor, model, timelineTime)`; shaders get `timelineTime` / `timelineDeltaTime` uniforms.
- So time-dependent behaviour is a function of timeline time (seekable); free-running update logic is the exception.

### 2026-12-06 round 8 answers (user)

- Q46 ok: slices A (foundation, no user code) / B (user scripts) / C (iPhone + MIDI plugins) / D (spawn / destroy, decided after A-C).
- Q48: the user remembers time already being split in two.
- Q49 / Q50: features equal to the existing (megademo / PaleGL) timeline mechanisms are needed.
- Q51 ok: `onSeek` is needed.

Facts (round 9): the output's render host already has both Unity-style sides (decision 0011 #12): `TimeSkipper` (update side: `HostFrame.time` = real seconds since the first tick, reset by C403 Restart, `dt`) and `TimeAccumulator` (fixedUpdate side: `fixedDt` 1/120 s, at most 2 steps a frame, vsync snap; VFX lanes / field / free particles step on it). `HostFrame` carries `time, dt, steps, fixedDt, simDt`. No timeline clock exists; the Timeline panel id exists in `shared/panels.ts` as a placeholder.

### 2026-12-06 round 9 answers (user)

- Q52 ok (`ctx.time` / `ctx.dt` = HostFrame, `ctx.fixedDt` = TimeAccumulator, `ctx.timeline.time` named in F1, real in F2); asked how UE5 does it.
- Q53: unsure whether onTimeline should come after fixedUpdate.
- Q54: the megademo exported Unity Timeline to JSON (Marionetter). Facts (`Marionetter/types/index.ts`, `timeline.ts`): tracks = Animation, LightControl, ActivationControl, Marker (signal emitters: name + time), ObjectMoveAndLookAt; animation curves with known names set transform / FOV / base color, any other property name (e.g. `pc`, `foo.r`) is collected and handed to components as key / value (`processActorPropertyBinder`). The key / value binder exists because Unity exports field names without web-side types.

### 2026-12-06 round 10 answers (user)

- Q55 ok: timeline evaluation (writes props / params) and `onTimeline` run before fixedUpdate, like UE5 Sequencer and the megademo; only when the scene has a timeline. Making a timeline-written transform win over scripts is an F2 rule.
- Q56 ok: timeline events call component functions declared in `defineComponent({events: {...}})`; built in F2, the `events` field reserved in F1.
- Q57: no more Unity Timeline exporting. The Marionetter JSON is fairly general, so F2's timeline format should fit its shape where it is general (tracks: animation curves by property name, activation, light, markers / signal emitters; property names map to component props). Note for F2: X2 wants readable long keys, Marionetter shortens them (`NeedsShorten`), so fit the structure, not the short keys.

Scope summary additions (rounds 8-10):
- Clocks: `ctx.time` / `ctx.dt` (render host TimeSkipper), `ctx.fixedDt` (TimeAccumulator, 1/120 s), `ctx.timeline.time` (named in F1; until F2 equal to `ctx.time`).
- Lifecycle stages reserved for F2: `onTimeline(self, t)` (after the timeline writes values, before fixedUpdate, also while scrubbing in Edit), `onSeek(self, t)`, `events`.
- Frame (with a timeline): update-before systems -> timeline evaluation -> onTimeline -> (fixedUpdate systems / entities)x0..n -> update -> built-in -> lateUpdate -> transforms -> render.
- Props are Animatable (params-bindable) in F1, reachable by name from an outside timeline format.

- 2026-12-06 Q58 ok: shared understanding reached; decision 0022 written, plan rewritten as tasks.
- 2026-12-06 slice A breakdown (SA01-SA08) and models agreed (user ok). SA01 detail agreed: in an op path, a string segment into an array addresses the item whose `id` equals it (numeric index still works), so paths survive reordering and an AI can write ids it reads from `scene.get`.
