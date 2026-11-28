# 0013: Editor UI shell (layouts, panels, inspector, commands)

- Date: 2026-11-28
- Status: adopted (design provisional: revisit after the user tries the shell, before 4b)
- Related: 0003, 0011, plans/active/ui-redesign.md, spec 段階5

## Context
Every stage added its controls to one operator row under the editor (`layout/OperatorPanel.tsx`). After 4a the row ran off screen. The user also widened the scope (2026-11-28): besides live coding the app is for everyday video production and interactive demos, and needs a hierarchy, a scene view with gizmos and an inspector (Unity / UE5 direction). 4b adds lights / shadows, 4c SDF params.

## Decision
- **Two layouts, one key apart**: "Production" and "Show". Panels are dockable; the two layouts are saved docking states. Layouts are saved app-wide by default; a project may override.
- **Production** (hybrid of the first two drafts):
  - left: Project / Hierarchy tabs
  - centre: Code / Scene view / Game view tabs (Code by default with a projector; the game view is on the projector)
  - right: one Inspector, searchable, made of collapsible sections; it shows the selection's components, then global sections (Post, Grade, Full pass, Output, Render, MIDI, Editor look), with reserved Lights 4b / SDF 4c
  - bottom: Console / Assets / Timeline (later) / Developer
  - narrow window (single screen, editor beside the output): a labelled rail and a resizable drawer; an error strip and one console line stay visible
- **Show**:
  - code over the image (today's overlay)
  - an error strip that is always visible, saying the last good pipeline is still running
  - latching panics: Bypass (plain scene) and Black
  - set list with Go, editor look (Cmd+1..9), MIDI banks A/B + Learn
  - BPM / tap, audio level, elapsed time, output state
  - no developer readouts
- **Bones that do not change with the look**:
  1. Panel registry + docking state (serialisable, versioned).
  2. One selection shared by hierarchy, scene view and inspector.
  3. Inspector sections, MIDI binding and show faders generated from the `params` declarations (no hand-built slider lists).
  4. Every action is a named command in one registry; keys, buttons and MIDI only invoke commands; keys live in one keymap table.
- "Presets" keeps its current meaning and is renamed "Editor look". Image looks belong to set-list scenes.
- Visual style: the dark tokens of 0003, dense (Unity / UE5 / TouchDesigner direction).
  - Control borders and other non-text contrast must reach at least 3:1; text at least 4.5:1, never under 11 px.
  - Show targets are at least 32 px.
  - Text drawn over the image gets a backing.

## Rejected
- **A: fixed code-centred layout with a fixed right column.** It is already full at 4a, and lights, shadows and SDF have no room.
- **B: viewport-centred layout.** The big game view duplicates the projector and code is squeezed. Its hierarchy + inspector structure was kept.
- **Keep one operator row and only wrap it.** That was the stopgap. It does not scale and mixes show controls with developer readouts.
- **Fully free docking only.** Kept as a later addition; the two named layouts come first so a show never starts from a broken arrangement.

## Revisit when
- The user has tried the shell: adjust the placement and the look before 4b.
- The proposed keys clash with CodeMirror or macOS. Proposed: F5 layout, Option+1..9 set list, Enter go, Ctrl+Tab function, Cmd+. bypass, Cmd+Shift+. black.

## Addendum (U02, 2026-11-28): docking library
- **Chosen: dockview** (`dockview-react` 8.x, MIT, zero runtime dependencies, React 16-19 peer range, latest release 2026-11-25). Tabs, splits, drag-and-drop, `toJSON` / `fromJSON` layouts; its CSS has no backdrop filter (checked by `styles/no-backdrop-filter.test.ts`). Our state wraps its JSON in a versioned envelope (`shared/ui-layout.ts`).
- **Rejected: flexlayout-react** (MIT, React 18/19, also fits). Its JSON model with relative weights is nicer for hand-written defaults, but dockview has the larger user base, a React panel API with no model class to drive, and room for popout / floating groups later.
- **Rejected: own split/tab layout.** Both libraries fit the requirements; drag-and-drop docking is the expensive part to write.
- Panels are rendered once into kept-alive portals and moved between dock panels, so switching layouts (which rebuilds the dock) never remounts the code editor or the controls.
- Tabs cannot be closed and floating groups / the tab context menu are off until a panel menu exists to bring a panel back.
- Default layout at first start: Show (closest to the pre-U02 window). Revisit with the user.
