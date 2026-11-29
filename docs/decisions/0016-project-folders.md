# 0016: Project folders (projects live outside the app)

- Date: 2026-11-29
- Status: adopted (user grilling Q101-Q105); PJ01 (data + root resolution + IPC rooting), PJ02 (File menu, picker, header name) and PJ03 (Project panel tree, Assets merged) implemented; PJ04 open
- Related: 0013 (Project / Assets panels), 0014 (scene files), 0015 (Q76-Q85 start state; settings vs saved work)

## Context
The app and the work are not separated. Dev runs keep the work in the repo's `sketches/` (shaders, scenes, SDF maps, LUTs); a packaged app uses one `sketches/` folder in userData. A push was blocked because a dev run had written `sketches/sdf/sphere.glsl` (untracked) into the repo; `sketches/scenes/` and now `sketches/sdf/` are gitignored as a stopgap (Q101). The user wants project-dependent data clearly separated from the app, like a Unity / UE project.

## Decision
- **A project is a folder anywhere (Q102)**, e.g. `~/Documents/render-riff/<name>/`: `project.json` (name, format version, project settings), `shaders/`, `scenes/`, `sdf/`, `luts/`, recordings referenced by the project. The repo's `sketches/` becomes the **sample project** (tracked; also the e2e seed, F404); the user's own work is not kept there.
- **App data stays in userData**: layout, MIDI bindings (they belong to the machine / controller), recent projects, last-good, settings (0015 Q77 / Q84 classification).
- **Opening (Q103)**: File > New Project… (copies the sample project to a chosen place), Open Project…, Open Recent. At start the last project opens; on the very first start a small project picker (a minimal Unity Hub / UE Project Browser). Switching projects relaunches the app (no in-place switch, so a show never changes project by accident).
- **Project panel (Q104)**: shows the whole project folder (Unity Project window / UE Content Browser); the LUTs and recordings of today's Assets panel move into it.
- **Existing work (Q105)**: nothing is moved automatically; creating the first project offers "import the current `sketches/` contents" (the try-out `scenes/main.scene.json`, `sdf/sphere.glsl`, ...).

## Implemented (PJ01)
- `project.json` = versioned envelope `{"kind": "render-riff.project", "version": 1, "project": {"name", "settings": {}}}` (`apps/desktop/src/shared/project.ts`). A folder without it is accepted and gets one on first open (name = folder name); an unusable one is never overwritten (may be a newer build's).
- Project layout: **today's folder names stay at the project root** (`default/`, `field/`, `vfx-*/`, `sdf/`, `scenes/`, LUTs as `<folder>/<name>.cube`, conventionally `luts/`). Rejected for now: a `shaders/` folder holding the sketch folders (every sketch name / lane file / e2e path would change for no behaviour change); revisit with PJ03 if the Project panel wants it.
- Root resolution (`main/project-root.ts`, once per run via `main/project.ts` `projectRoot()`): unpackaged `RENDER_RIFF_SKETCH_ROOT` override, else `<userData>/projects.json` `last` (if still a folder), else dev = repo `sketches/` (the sample project, tracked `project.json` "Sample") / packaged = `<userData>/sketches` until PJ02's picker.
- Dev keeps writing into the repo's `sketches/` when no project is recorded (rejected: making the sample read-only in PJ01; it would break today's dev flow before PJ02 offers New Project). The repo already ignores `sketches/scenes/`, `sketches/sdf/`, `sketches/vfx-*/`.
- Every project-file IPC is rooted at `projectRoot()`; `projectPath()` refuses anything outside the root (`main/project-ipc-root.test.ts`).
- `setProjectRoot(folder)` (main only, no UI): records `last` / `recent`, drops the env override, relaunches.
- Recordings stay in `<userData>/recordings` for now (app data); moving / referencing them from the project is PJ03's (Project panel merges the Assets panel's recordings).

## Implemented (PJ03)
- The Project panel is the project folder as a tree (Unity Project window / UE Content Browser, compact); the Assets panel is removed. Read-only IPC `project:list-tree` (editor only): entries relative to the root, depth <= 6, <= 2000 entries (`truncated` flag, shown as a note), dot-files, `node_modules` and symlinks left out, every path through `projectPath`; refreshed on mount, on the Refresh button, on sketch watcher events and when the function set / open scene changes (no polling).
- Rows: shader (`.glsl`; editable functions as before: click = Code tab, unsaved / compile-error marks), SDF map (`sdf/*.glsl`; a file no scene uses has no function: listed greyed), scene (`.scene.json`: the open one is marked; **opening another scene is out of scope**, the editor loads `main`), LUT (`<folder>/<name>.cube` one level under the root loads as before; deeper `.cube` files are greyed because `grade.lut` accepts only that shape), `project.json` (shows the name, opens nothing), other files greyed. Folder collapse state is kept in the renderer's localStorage (a per-viewer convenience; keyed globally, not per project).
- **Recordings stay in userData** (the "Recordings (app data)" section lists the Source panel's shared list; rows have no actions: the Assets panel had none either). Moving them into the project is left open.
- Saved docks: a dock that still names `assets` is not loaded (unregistered panel -> `savedDockUsable` false -> the default layout, once); a `closed` list naming it is harmless. The ui-layout version is not bumped.
- The old `assets:list-luts` IPC / `listLutsSketchFiles` stay unused by the renderer (still tested); remove in a later cleanup.

## Implemented (PJ02)
- **File menu** (`main/menu.ts`): New Project..., Open Project..., Open Recent (projects.json `recent`; a missing folder is greyed with "- missing"; "Remove Missing Projects", "Clear Recent"; both keep `last`). A click does not act in main: it sends `menu:project` and the EDITOR runs the command (`project.new` / `project.open` / `project.openRecent <folder>`, also in the palette; keys Mod+Shift+N / Mod+O, free in the keymap, CodeMirror and the stage-3 view, shown in the menu with `registerAccelerator: false`). Reason: the editor must flush the scene and stop Play before main switches.
- **Order of a switch** (`renderer/src/projects/switch-flow.ts`): native dialog (cancel = nothing happens, Play keeps running) -> stop Play (P404: Play-time edits are a throw-away override) -> flush the scene autosave (`flushSceneAutosave`; still `pending` afterwards = the write failed) -> main `project:switch` -> `setProjectRoot` -> relaunch. A `window.confirm` appears only for what cannot be saved for the user: a failed scene write, or shader text edited but not saved with Cmd/Ctrl+S (shaders are never auto-saved). Rejected: asking before every switch (a flush loses nothing); auto-saving dirty shader text (it would write files the user chose to keep as drafts).
- **New Project** = one native save dialog (parent folder + project name in one), then `createProjectFromSample` copies `SAMPLE_PROJECT_ENTRIES` (`project.json`, `default`, `field`, `vfx-pointcloud`: the tracked part of `sketches/`; a dev run's local scenes / sdf / vfx-* are not copied) into the new (or existing empty) folder and writes `project.json` named after the folder; a non-empty folder is refused. Dev copies from the repo's `sketches/`; the packaged app ships the same files as `Resources/sample-project` (`electron-builder.yml` extraResources; `project-switch.test.ts` checks the filter list against the entries).
- **First start**: `projectInfo().showPicker` = packaged with no recorded (still existing) project, or unpackaged with `RENDER_RIFF_FIRST_START_PICKER=1` (dev without a recorded project keeps today's behaviour, sample = repo `sketches/`, no picker). The picker is an overlay in the editor (`ProjectPicker.tsx`): Recent (missing greyed, removable), New, Open, "Open the sample project" (dev: the repo's `sketches/`; packaged: a copy in `<userData>/sample-project`, made once, so the user edits their copy and never the bundle). It has no dismiss: every exit is one of those choices (the packaged fallback `<userData>/sketches` stays only as the folder behind the picker).
- **Header**: `header-project` (Production) shows `project.json`'s name (`project:info`), no longer `sketches/<sketch>`.
- **Test hooks** (main, e2e builds only: unpackaged + `RENDER_RIFF_E2E=1`, like `__renderRiffCompilerHost`; not renderer globals, so not in `TEST_HOOK_GLOBALS`): `globalThis.__renderRiffProjectDialogs = { new?, open? }` answers the native dialogs, and the relaunch is replaced by pushing the folder to `globalThis.__renderRiffProjectSwitches` (the app keeps running, so a spec can read the state the editor left behind). `RENDER_RIFF_SAMPLE_PROJECT` points the sample dir at the repo (the e2e build's app path is `out-e2e/main`). `e2e/project-open.spec.ts`.
- Editor-only IPC `project:info|recent|choose|switch|clear-recent|remove-recent` (`main/project-ipc.ts`, role-checked in `project-ipc.test.ts`); `project:switch` takes only `{kind: 'new'|'open', path}` or `{kind: 'sample'}`.
- Not done (PJ04): offering to import the current `sketches/` contents when the first project is created.

## Rejected
- Keep one global `sketches/` folder (in the repo for dev, in userData when packaged): mixes the tool and the work, and dev runs dirty the repo.
- Switch projects in place: a show could change project by one click; a relaunch is cheap.
- MIDI bindings per project: they follow the controller on the machine; per-project overrides can come later.

## Revisit when
- A Web Player export (0015 Open, Q72) needs a project-level build setting.
- Per-project MIDI maps or layouts are requested.
