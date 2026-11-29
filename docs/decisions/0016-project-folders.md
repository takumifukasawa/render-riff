# 0016: Project folders (projects live outside the app)

- Date: 2026-11-29
- Status: adopted (user grilling Q101-Q105); not implemented yet (plan rows PJ01-PJ04)
- Related: 0013 (Project / Assets panels), 0014 (scene files), 0015 (Q76-Q85 start state; settings vs saved work)

## Context
The app and the work are not separated. Dev runs keep the work in the repo's `sketches/` (shaders, scenes, SDF maps, LUTs); a packaged app uses one `sketches/` folder in userData. A push was blocked because a dev run had written `sketches/sdf/sphere.glsl` (untracked) into the repo; `sketches/scenes/` and now `sketches/sdf/` are gitignored as a stopgap (Q101). The user wants project-dependent data clearly separated from the app, like a Unity / UE project.

## Decision
- **A project is a folder anywhere (Q102)**, e.g. `~/Documents/render-riff/<name>/`: `project.json` (name, format version, project settings), `shaders/`, `scenes/`, `sdf/`, `luts/`, recordings referenced by the project. The repo's `sketches/` becomes the **sample project** (tracked; also the e2e seed, F404); the user's own work is not kept there.
- **App data stays in userData**: layout, MIDI bindings (they belong to the machine / controller), recent projects, last-good, settings (0015 Q77 / Q84 classification).
- **Opening (Q103)**: File > New Project… (copies the sample project to a chosen place), Open Project…, Open Recent. At start the last project opens; on the very first start a small project picker (a minimal Unity Hub / UE Project Browser). Switching projects relaunches the app (no in-place switch, so a show never changes project by accident).
- **Project panel (Q104)**: shows the whole project folder (Unity Project window / UE Content Browser); the LUTs and recordings of today's Assets panel move into it.
- **Existing work (Q105)**: nothing is moved automatically; creating the first project offers "import the current `sketches/` contents" (the try-out `scenes/main.scene.json`, `sdf/sphere.glsl`, ...).

## Rejected
- Keep one global `sketches/` folder (in the repo for dev, in userData when packaged): mixes the tool and the work, and dev runs dirty the repo.
- Switch projects in place: a show could change project by one click; a relaunch is cheap.
- MIDI bindings per project: they follow the controller on the machine; per-project overrides can come later.

## Revisit when
- A Web Player export (0015 Open, Q72) needs a project-level build setting.
- Per-project MIDI maps or layouts are requested.
