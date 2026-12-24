# 0022: F1 Scripts: scripts are user-defined component types, modules / plugins by import path, no hot reload

- Date: 2026-12-06
- Status: adopted (user grilling rounds 1-10, 2026-12-06). Drafted by Claude, reviewed by Fable before grilling; the scope was re-defined from the user's principles in round 2.
- Related: plans/active/f1-scripts.md (tasks, grilling log), plans/active/stage5-roadmap.md (F1, F2, F5, X1, X2), 0011 #12 (time: TimeSkipper / TimeAccumulator), 0014 (Q31 two layers, ops), 0015 (components, Q55 draft, extensions, P404 Play / Stop; refined here), 0021 (AI API, routing, I: shared vocabulary)

## Context

The user's principles (round 2):
- Scripts are written in an outside editor (VS Code). An in-app editor would be nice but is undecided.
- No hot reload of script code while running (complicated for scripts; VFX may want it). A property edited in the inspector must take effect while running.
- The lifecycle follows actors / components; update and fixedUpdate (physics step) are separate.
- A script reaches other components and VFX (PaleGL's actor + component structure).
- UE6 drops Blueprint for Verse: being AI-friendly (text) matters; how material / Niagara-like graphs fit is F4's question.
- Plugins should be a real module / namespace system, like UE5 modules: which APIs exist depends on which plugins are enabled, and that must be visible.
- Time-dependent behaviour follows the timeline, as in the user's megademo (PaleGL Player + Marionetter: timeline time from the sound position, `timeline.execute(time)` before the actor updates, components get values by `onProcessPropertyBinder(key, value)` and the time by `onPostProcessTimeline(t)`).

Facts that shaped the decision:
- `packages/scene/src/behaviour.ts` has start / fixedUpdate / update keyed by actor or component type, used by nothing in the app; Orbit / Follow / iPhone Camera driving are hand-written in `stage3/camera/scene-cameras.ts`.
- The output's render host already has both time sides (0011 #12): `TimeSkipper` (`HostFrame.time` / `dt`, reset by Restart) and `TimeAccumulator` (`fixedDt` 1/120 s, at most 2 steps a frame; VFX / field / particles step on it). No timeline clock exists.
- Entities hold components as a map by type (`components: {[type]: data}`): one per type.
- MIDI input exists in the output (`renderer/src/midi/`); audio input does not (`audio[8]` uniform is 0). The iPhone extension registers actor types (`extensions/iphone/index.ts`).
- Renderer CSP `script-src 'self'`, one `index.html` for both windows, no custom protocol, `sandbox: true` (Fable review): loading user modules needs a privileged scheme + CORS + specifier rewriting (spike first).
- PaleGL's `getActorComponent<T>` ignores T (generics are erased) and returns the first component.

## Decision

### A. What a script is
- A file `scripts/<name>.ts` default-exports `defineComponent({id, props, onEnable, start, fixedUpdate, update, lateUpdate, onDisable, onDestroy, events})`: a **user-defined component type**. The type id is declared in the file (not the file name, so renaming the file does not break scenes). One component type per file; shared code under e.g. `scripts/lib/`, relative imports.
- Built-in components use the same form: Orbit / Follow are rewritten with `defineComponent` on the same runner and exported from `render-riff` (readable as examples).
- Components become a **flat list per entity** `[{id, type, data}]` with stable ids; several components of one type are allowed. Hierarchy stays on entities only (no component tree like UE's SceneComponent). Scene version bump + migration.

### B. Lifecycle and time
- Entity stages: `onEnable`, `start`, `fixedUpdate`, `update`, `lateUpdate`, `onDisable`, `onDestroy`. No `awake`, no per-entity `beforeUpdate`. onEnable / onDisable run on component enable / disable and on Play / Stop. Each component has an enabled toggle in the inspector (Edit: saved; Play: dropped on Stop); a disabled component keeps the values it last wrote until it is destroyed / removed, so stopping it freezes the pose for inspection (user 2026-12-07).
- An exception in a hook disables only that instance (SA03); a failed instance gets no `onDisable` / `onDestroy`; `onDestroy` runs only if `onEnable` ran; a throwing module system is skipped until Restart / the next Play (user 2026-12-07).
- Module **systems** (once per frame / step, not per entity) name an entity stage + `order: 'before' | 'after'` (a physics engine steps its world at `fixedUpdate` / `after`; input reading at `update` / `before`; a camera rig at `lateUpdate` / `after`, after every update, as UE's PostUpdateWork tick group; user 2026-12-07). No physics engine in F1; plugging in one's own engine or any physics engine is a likely use case and the system hook is for it.
- Clocks: `ctx.time` / `ctx.dt` (HostFrame), `ctx.fixedDt` (TimeAccumulator), `ctx.timeline.time` (F2; until then equal to `ctx.time`). Seeded `ctx.random`, reset by Restart. `Math.random` / timers are discouraged (they break determinism and X1).
- Reserved for F2: `onTimeline(self, t)` (right after the timeline writes values, before fixedUpdate, also while scrubbing in Edit), `onSeek(self, t)`, `events` (timeline event tracks call declared component functions).
- Frame order: update-before systems -> timeline evaluation (only when the scene has a timeline) -> onTimeline -> (fixedUpdate-before systems -> fixedUpdate -> fixedUpdate-after systems) x 0..n -> update -> update-after systems -> lateUpdate-before systems -> lateUpdate -> lateUpdate-after systems -> transforms -> render.

### C. Access and writes
- Superseded in part by 0024 (2026-12-08, V604, scene version 6): there is no `EntityView.actor` and no `actor.data.*` path; the role is the primary component, reached like any other (`ctx.getComponent(e, 'light')`, untyped view), and every override path is `components.<id>.data.<key>...`. Scripts may write `enabled` of a non-script component, not their own (0024 Open 3).
- `getComponent(e, Spin)` / `getComponents(e, Spin)`: the imported definition is the key, so the result type is inferred and a missing file / wrong name / wrong prop type is a plain TS error in VS Code. String type ids only as an untyped escape hatch. `findEntity(name)` (helper), `getChildren(e)`. They live on the script context (`ctx.getComponent(e, Spin)`, ...), not as free functions: `findEntity` needs the runner's scene and a hidden global was avoided (SA05). Entity views write through to the override patch (`self.entity.transform = ...`); component props reached with `getComponent` are writable the same way (`spin.props.speed = 2` goes to the patch, Stop / Restart drop it), as one component driving another is common in Unity / UE (user 2026-12-07, task SA05c). Script-driven props follow 0023 (read-only in Play, API refuses, Keep after Stop bakes the effective value).
- Inspector controls follow the prop definition, as Unity's `[Range]`: `prop.number({min, max})` with both bounds is a slider (one drag = one undo step), a number without both bounds is a number field (drag / type), enums a dropdown, vectors / colours their fields (user 2026-12-08).
- A saved prop value that no longer fits a changed schema (type, range, enum) is reset to the prop's default when the schema loads, with one Console line, as Unity drops a field whose type changed (user 2026-12-08).
- Props `ref(Entity)` / `ref(<component>)`: picked in the inspector (filtered to entities having that component); the script gets the component directly.
- Writes go to an output-local **override patch** (`effective = authored ⊕ patch`, a `packages/scene` function shared by the renderer, the API and X1 players); Stop / Restart drop it. During Play a script-driven value is read-only: inspector "Driven by script" with the effective value, its gizmo handle disabled, no ghost (changed by 0023).
- **Keep this value**: Play edits are dropped on Stop by default; chosen values (props or anything else) can be baked into the scene.
- A param-bound field (`{param}`) written by a script restores the live param to its value before the first write when the writer goes (Stop / Restart / destroy), so Stop gives back the look as for any other written value (0023); P401's rule that the scene never pushes into a param-bound field stays for authored edits (2026-12-08, slice B review).
- Props are read every frame (an inspector edit takes effect while running) and are Animatable (params-bindable; F2 timeline tracks write them by name).
- **Props and state, as in Unity / UE** (user 2026-12-07, task SB00): a component has public fields (`props`: declared with the schema builders, shown in the inspector, saved, Animatable) and private fields (`state: () => ({...})`: any values, created fresh per instance at Play / Restart, not saved, not shown). A component writes both: `self.props.x = v` goes to the override patch like any script write (0023: read-only "Driven by script" in Play, Stop / Restart drop it, Keep after Stop bakes it); `self.state.x = v` is a plain write. Unity: `public` / `[SerializeField]` field = props, `private` field = state; UE: `UPROPERTY(EditAnywhere)` = props, a member without `UPROPERTY` = state. This replaces SA05c's refusal of own props writes.
- Actions that data cannot express are module functions (`burst(vfx, n)`).

### D. Modules and plugins
- `defineModule({name, dependencies, components, systems, exports})`. Namespaces by import path; `render-riff/<name>` is reserved for what ships with the app; outside plugins (F5+) import under their own name (`@someone/foo`).
- Always on: `render-riff` (entities, components, params, time, random), `render-riff/vfx`. Plugins (can be disabled): `render-riff/iphone`, `render-riff/midi`. Reserved: `render-riff/audio-in`, `render-riff/audio-fft` (depends on audio-in). The project's `scripts/` is the `project` module (same shape, so scripts can later be cut out as a plugin).
- A disabled plugin has no type definitions (a VS Code type error) and importing it gives a Play diagnostic with file:line; that script stays off.
- Dependencies between modules are declared and shown.
- F1 converts iPhone (camera driving as an `iphoneCamera` behaviour, `render-riff/iphone`) and MIDI (`render-riff/midi`: CC values, note events; panel and mapping UI unchanged) into plugin modules. Toggle UI and outside plugin loading stay in F5.
- MIDI debug keymap (keyboard -> CC / notes as a virtual device, in the editor and dev builds) so the e2e needs no hardware.

### E. Editing, types, loading
- Outside editor only in F1 (inspector "Open in editor", errors with file:line). An in-app editor can be added later as its own task.
- The app writes `.render-riff/types/` (`.d.ts` of the core and enabled modules; gitignored; rewritten on project open, on plugin changes and by an API call) and creates `tsconfig.json` when absent (never overwrites).
- **No hot reload**: a save during Play changes nothing until Restart / next Play (the inspector shows "changed: Restart to apply"); a save in Edit re-imports the module for its props schema only (top-level code runs in Edit; no lifecycle runs).
- Loading: main strips types (`node:module` `stripTypeScriptTypes`, positions kept), serves modules over a privileged scheme with a generation in the path, rewrites specifiers; relative imports only, no npm; no `enum` / `namespace` / parameter properties (clear diagnostic). Protocol / CSP / CORS spike first.
- Runs in the output window, same JS realm as the engine, Play only. Exceptions disable the instance (Console + `diagnostics.get` stage `Script`); a main-side watchdog notices a hung output and reloads it without scripts; Panic Safe stops scripts. An output reload restarts scripts fresh. One trust prompt the first time a project's scripts run on this machine.
- Trust is per project folder (its real path) and machine, like VS Code's Workspace Trust: a later change of the scripts (a `git pull`) does not ask again; the prompt says to trust where the project came from. A content hash per file was rejected: every save would prompt (2026-12-08, slice B review).
- Trust stays bound to the path only (user, 2026-12-25): another project put at a trusted path runs its scripts without a prompt. Adding a project id to the key was rejected: the id lives in the project's own files, so a copied or crafted project can carry the same id, and folder trust in other editors works the same way.
- API (X2): `scene.get {layer: 'live'}` (effective values), `scripts.status`, diagnostics stage `Script`, `project.writeTypes`.

### F. Scope
- F1 use cases (acceptance): MIDI / params-driven motion; driving another component (`ref(Orbit)`, a VFX burst); reading the iPhone pose.
- Slices: A foundation (no user code), B user scripts, C iPhone + MIDI plugins, D spawn / destroy / prefabs (decided after A-C are tried).
- Out of F1: physics engine, audio plugins, in-app editor, outside plugins and the toggle UI (F5), hot reload of script code, Edit-time scripts that rewrite the authored scene (the AI API covers that), game-like interaction.
- X1: the script API names only scene concepts; no WebGPU, no engine internals.

## Alternatives and why they lost

- **One generic Script component pointing at a file** (Unity MonoBehaviour style; the first draft's `scripts` list): built-in and user components would differ; the user chose "a script is a component type" so the two are the same to people and to an AI.
- **Hot reload with `ctx.state` kept across reloads** (round 1 Q5 / Q6): the user found it complicated for scripts; Restart resets state. Withdrawn with the generation-swap and state-store work.
- **One component per type (keep the map)**: two of one script (e.g. Spin per axis) and UE / Unity habits favour a list; stable ids also serve refs, the API and inspector order.
- **Component hierarchy (UE SceneComponent)**: two hierarchies make "which parent" ambiguous; entities already have one.
- **`getComponent<T>(e)` generics only**: erased at run time (the PaleGL bug); a value argument is needed.
- **Key / value property binder hook** (megademo `onProcessPropertyBinder`): it existed because Unity exported field names without web-side types; typed props written by name cover it. Add a key / value hook only if dynamic keys appear.
- **More stages (`awake`, per-entity `beforeUpdate`, named before/after hooks)**: fewer stages are clearer; systems with `order` cover the module-wide hooks; render-riff's loop does not use PaleGL's engine, so nothing depends on PaleGL's stages.
- **Timeline evaluated after update** (Unity Timeline): the timeline mostly writes inputs (props / params) that scripts read, so it goes first (UE Sequencer, the megademo).
- **`render-riff/ext/<plugin>` paths**: no strong reason (it came from 0015's "Extensions"); moving a plugin between built-in and bundled would change import paths.
- **Committing generated types**: diffs on plugin toggles and app updates, stale types; they depend only on app version + enabled plugins.
- **In-app editor in F1 (CodeMirror or Monaco)**: with generated types VS Code already shows module availability; deferred.
- **A physics engine in F1**: widens the scope; the fixed step and systems leave room for any engine.
- **Own props read-only, working values in module variables / a WeakMap** (SA05c, React's props / state split): in Unity and UE a component writes its own fields; a script that cannot write its own fields is odd (user 2026-12-07). A WeakMap per definition (as Orbit did) is boilerplate and module variables are shared by every instance.
- **One field list with a `.private()` mark** (`fields: {speed: number(1), timer: number(0).private()}`): closer to Unity's single field list, but the mark repeats on every working value and arrays / maps would need a schema builder; a separate `state` initialiser is shorter (user 2026-12-07).
- **Worker isolation**: async, a frame late, every call a message; the watchdog covers hangs (round 1 Q2).

## Consequences / when to revisit

- 0015's component map, "Orbit / Follow may be re-expressed as scripts" and the Q55 draft (Code tab editing, hot reload) are refined by this decision.
- The scene format changes (component list): ops need addressing of list items by id; the editor, the API schema and migration follow.
- F2 inherits: `ctx.timeline`, `onTimeline`, `onSeek`, `events`, timeline tracks writing props by name, and the Marionetter JSON shape as a reference (structure, not its shortened keys).
- F5 inherits: plugin toggle UI, outside plugin loading under their own names.
- Revisit hot reload if the user wants it after using F1; revisit the in-app editor if switching to VS Code proves heavy.
