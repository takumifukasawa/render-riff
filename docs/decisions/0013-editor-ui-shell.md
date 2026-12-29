# 0013: Editor UI shell (layouts, panels, inspector, commands)

- Date: 2026-11-28
- Status: adopted (design provisional: revisit after the user tries the shell, before 4b)
- Related: 0003, 0011, plans/completed/ui-redesign.md, spec 段階5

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
- Tabs cannot be closed and floating groups / the tab context menu are off until a panel menu exists to bring a panel back. (U07: tabs can be closed, see below.)
- Default layout at first start: Show (closest to the pre-U02 window). Revisit with the user. (U07: Production.)

## Addendum (U07, 2026-11-28): narrow window, panel menu, default layout
- **Narrow breakpoint: below 1000 px** window width (`shell/narrow.ts`). Production's side columns take 220 + 360 px; below 1000 px the code would get under ~420 px. The design width of the narrow window is 760 px (half a laptop screen, editor beside the output).
  - Production below it: the dock holds only the centre group (Code / Scene view / Game view); a labelled rail (Project, Hierarchy, Inspector, Assets, Console, Developer, full words, 12 px) opens one side panel in a resizable drawer (pushes the dock, which keeps >= 280 px); one console line (newest line + error count) stays under the dock; the error strip stays above the code. The narrow dock is derived and never saved (the wide Production dock is kept).
  - Show is a stack (code over the deck) at every width: no rail.
  - Crossing the breakpoint rebuilds the dock like a layout switch; panels stay in their kept-alive hosts (the drawer shows the same host), so nothing remounts.
  - Rejected: an overlay drawer over the code (hides the code being edited); a horizontal rail (six full words do not fit next to the function tabs at 760 px); collapsing the dock groups in place (dockview has no collapsed group, and the inspector would still squeeze the code).
- **Header and capture bar wrap** onto a second row when they do not fit (chips keep their full text; the title repeats it). Rejected: shortening the chips (state words would need abbreviations).
- **Window > Panels** (app menu) lists every panel (`shared/panels.ts`, also the renderer registry's ids / titles / order). Choosing one runs command `panel.show`: in the layout whose default places the panel (switching layout when the current one does not, e.g. Inspector from Show), its tab is activated, or a closed panel is added back to its default group (else its default side, `reAddPosition`); a rail panel of the narrow window opens in the drawer.
- **Tabs can be closed** now. The layout file records, per layout, the default panels missing from the saved dock (`closed`, optional field, same version 1), so a dock with a closed panel is still loaded, while a dock that lacks a panel without listing it (saved before the panel existed) still falls back to the default. Floating groups and the tab context menu stay off.
- **Default layout at first start: Production** (its panels are real since U03-U05).

## Addendum (final review, 2026-11-28): scope of "every action is a command"
- Required now: every action that has a key or a MIDI binding is a command, and its buttons invoke that command (so a button, a key and MIDI can never disagree).
- Not required yet: buttons with no key and no MIDI binding may call their handler directly; they become commands when a key or binding is added.
- Latching actions (panics, layout switch) send the requested absolute state, not a toggle, and ignore key auto-repeat.
- Rejected: converting every button now. High cost, no behaviour gain until the action gets a key or binding.

## Addendum (V01, 2026-11-28): always-visible error strip, fixed panels, closed panels when narrow
- **The error strip sits under the header, outside the dock** (both layouts, every width), so no tab state hides it: a sibling tab in front of Code, a narrow window, a closed tab. It names the shown function's error and also the other functions whose last apply failed ("N other functions failing: ...", with a button that shows the first one). Rejected: keeping it in the Code panel and only making Code non-closable (a Scene view / Game view tab in front still hid it).
- **Code and Deck tabs cannot be closed** (no close button, no middle-click; `layouts.ts isClosablePanel`). A saved `closed` naming them is ignored, so a dock saved without them falls back to the default once.
- **Timeline's place is reserved** in Production's bottom group (Console / Assets / Timeline / Developer) and in the narrow rail, as a placeholder until the timeline exists. Saved Production docks fall back to the default once (they lack the new panel).
- **Closed panels and the narrow window**: the narrow dock is derived (every default panel of Production's centre group) and never saved; nothing done at a narrow width changes the saved wide dock. A centre tab closed while narrow comes back on the next rebuild; a side panel closed in the wide dock is still offered by the rail (and Window > Panels opens it in the drawer) but stays closed in the wide dock after widening. Rejected: carrying narrow closes / drawer opens into the wide dock (the narrow dock holds a subset, so its state cannot say what the wide one should hold).
- Show targets: dock tabs and the strip's buttons are 32 px in Show.
- A reparented panel host keeps its focus and scroll offsets (`shell/view-keeper.ts`): F5, crossing the breakpoint, a tab switch.
- The layout save (250 ms debounce) is flushed on pagehide (quit, reload). A guaranteed flush on quit from main is not done (main would have to ask the editor before quitting).

## Addendum (user try-out, 2026-11-28): error line, Source panel, panic names, extensions
- **Error line has a fixed one-line slot** under the header (both layouts, every width): it shows a quiet "OK" when nothing fails and turns red with the error, so nothing below moves when an error appears or clears. Rejected: a strip that appears only on error (the user found the layout shift unusable); an overlay over the code (hides the first lines being edited); only a mark in the header (too easy to miss in a show).
- **Clip playback moves into a Source panel**: the header transport goes; the panel picks the input (iPhone live / recorded clip / none) and holds play / pause, seek and the recording list. The header keeps a small chip ("Source: Live", "Source: Clip ▶ 0:12"). Reason: playback is part of the input, not a global transport, and the header button was not understood.
- **Panics renamed**: Bypass -> "Safe" (user code + post off, plain scene) and Black -> "Blackout", each with a tooltip saying what it does. Still one mode (off / safe / blackout); command ids may stay.
- **Implemented (U08)**:
  - Error line: always one line (Production 28 px, Show 36 px for its 32 px buttons); the details (every diagnostic, generated WGSL) open on demand OVER the dock, closed by default; "Restart compiler" sits on the line. Notices and the file conflict share the line.
  - Source panel placement: Production's left group, Project | Hierarchy | Source. Reason: the input is what makes the picture, like the project files and the scene tree (4b's hierarchy will list the capture source), and the vertical 220 px column fits a list of clips; the bottom group already holds four tabs and its Console is the tab most often in front. Rejected: the bottom group (a seek bar would be wider, but it would hide the console while scrubbing); the header (the try-out finding). Show: Window > Panels > Source opens it in Show, beside the deck, without a layout switch (`EVERY_LAYOUT_PANELS`); closable, saved with the Show dock. Narrow: a rail entry.
  - The Source panel's input switch: Live = stop a clip, connect the default USB link when unlinked (never Wi-Fi by itself, 0006); Clip = play the chosen clip (default: the newest; a new recording becomes the default); None = stop a clip and drop the link. Recording stays in the capture bar under the code. One shared status + recording list per window (`capture/source-store.ts`) for the panel, the header chip, the capture bar and the Assets panel.
  - Panic names: mode values, command ids, keys and the MIDI slot stay `bypass` / `blackout`; only text changes (buttons, titles + accessible descriptions, command titles, console lines, the deck's panic fader value "Off / Safe / Blackout").
- **U09 (2026-11-28)**: Q29 the Show deck's default group height is 250 px (was 230; the deck content ~208 px + the tab bar scrolled at 1440x900). Q30 the header Source chip is a button that opens the Source panel (command `panel.show`; Show: beside the deck as Window > Panels does; Show target >= 32 px).
- **Extensions (later design, after 4b)**: inputs (iPhone, clips), MIDI, faders are to become extension-like units. Promise now: each extension owns its panel(s) and connects to the core only through the panel registry and the command registry. Draggable deck faders and their place are decided with that design.

## Addendum (SC03, 2026-11-28): scene undo key scope
- Mod+Z / Mod+Shift+Z run the scene undo / redo (`scene.undo` / `scene.redo`) only while the focus is outside the code editor and outside text fields; there the key is left to CodeMirror's own history / the field's native undo (one keymap row, the command is disabled by focus). Delete / Backspace, Mod+D and F2 act on scene entities only while the focus is in the Hierarchy panel. Rejected: one shared history for code and scene (CodeMirror's per-function history would have to move into the scene transactions); scene undo only from a menu (the user expects Unity's Cmd+Z).

## Addendum (K401, 2026-11-29): command palette
- **Cmd/Ctrl+K** (`palette.toggle`, one keymap row, editor window only) opens a one-line palette over the window in both layouts and at narrow widths; Escape (or the key again) closes it and gives the focus back to the element that had it. Free in CodeMirror (the dispatcher binds in the capture phase) and in the Electron menu.
- It is a view over the command registry and the declared params (decision 0015 Q66), no second registry. Typing fuzzy-matches commands (title + id) and params (id + label); after the first space the rest is the argument: `panic.set safe` (a command declares `arg: { values, toArgs, required }` in the registry), `bloom.intensity 1.5` (param value parsed per type, then the declaration's own `coerce`: clamped to the range, snapped, an int rounded, the same as `param.set` from the inspector / MIDI; the status line says "adjusted"). enum / bool params and command arguments list their values; Tab completes, Enter runs, arrows move; a click runs a row. The current value of a param shows while typing. Empty query: recent entries first (localStorage `rr.palette.recent`, 8), then commands, then params.
- **Disabled commands are listed greyed with the reason** (`Command.disabledReason`, else a prefix table in `palette-host.ts`, else a generic text) and do not run; stage-3 params (`lighting.` / `shadow.` / `sdf.`) are greyed while the stage-3 view is closed. `enabled` is judged from the focus as it was BEFORE the palette opened (`withFocusAt`), so `scene.delete` is "disabled" because of where the user was, not because the palette's input has the focus; a command runs after the focus is given back.
- Show: rows >= 32 px; tokens only (`--vj-control-on` / white for the selected row, `--vj-panel-fg-muted` for greyed text).
- Commands with an argument so far: `panic.set off|safe|blackout` (new, absolute like the latching keys), `look.preset <id>` (removed in UI09, decision 0017), `panel.show <panel id>`. Others stay argument-less until they need one (`scene.add` kinds are a follow-up; hierarchy/ was not touched).
- Rejected: Cmd+Shift+P (the panic key), Cmd+P (the Electron print / quick-open habit, no use here); a second command list for the palette (it would drift from the keys); listing params of entity components (they are scene data with undo, not params; later with the Post Process actor, P401).


## Addendum (P401, 2026-11-29): Post / Grade leave the global sections
- The global sections are now: **Post Process** (shortcut), Full pass (FP1, 2026-12-25: in the Post Process Volume's section instead), Output, Render, MIDI, Editor look, then Lighting, Shadow, SDF. Post and Grade are the **Post Process Volume** actor's section (decision 0015 "Implemented (P401)"): scene data, scene undo, saved per scene.
- **Adopted: a shortcut section, not a mirror.** The global "Post Process" section (`post-volume`) has one row: the winning volume's name + **Select** (selects it, so its section opens at the top), or "None (neutral post: bloom off)" + **Add** (adds a Post Process Volume and selects it). Its search keywords are the moved fields' labels and ids, so searching "bloom" / "vignette" still leads there.
- Rejected: keeping Post / Grade as global sections that edit the winning volume (two places editing one value; a global section would silently edit whichever volume wins, and with none it has nothing to edit); removing the global entry altogether (the look's settings would be hard to find for someone who does not know they moved).

## Addendum (U10, 2026-11-29): the stage-3 readouts leave the code
- **Adopted**: a panel **Stage 3** (`shared/panels.ts` `stage3`; Production's bottom group after Frame Debugger; rail entry when narrow; Window > Panels; closable; in Show only through Window > Panels, which switches to Production like the Inspector) holds the stage-3 status line, the orientation + mode control, the key hint, the field line and the VFX lane HUD, with their existing test ids (decision 0015 addendum Q88: debug readouts never over the code). Production draws nothing of them over the Code tab at any width; the stage-3 input pad (drag / wheel) stays in the stage's visual slot.
- **Show keeps them over the image** (code over image): collapsed to one status line plus a `+ stage 3` toggle by default; expanding shows the status block and the VFX HUD. The expanded state is an editor setting (localStorage `rr.stage3Readouts`) and survives a reload. Targets >= 32 px; text over the image sits on a `bg-black/85` backing.
- Rejected: hiding the readouts in Production behind a key only (no place to see them while tuning); keeping them over the image in both layouts with a collapse (still covers the code in Production, the reported problem); moving them into the Developer panel (the VFX HUD is an operator control and the Developer panel is not in Show).
- Note: a saved Production dock made before this panel lacks it, so it loads from the default once (the existing missing-panel rule), like after the Frame Debugger was added.

## Addendum (C403, 2026-11-29): Restart in the header, palette, keys and MIDI
- **Header**: a **⟲ Restart** button (`header-restart`) between the layout switch and the panics, in both layouts; Show target >= 32 px (`min-h-8`, measured in e2e `restart.spec.ts`), Production 24 px. It runs the command `scene.restart` (decision 0015 Q97: the output restarts from the app-start state; settings and saved work stay; no undo step), like the panics run theirs.
- **Command / palette**: `scene.restart` is registered in both windows (`ui/restart-commands.ts`), so the palette lists it ("Restart (...)") and the key works wherever the focus is. No argument.
- **Key: Mod+Alt+R** in both windows. Chosen because Mod+R / Mod+Shift+R are the Electron menu's reload / force reload (a slip must not reload a window mid-show), plain R is free for the stage-3 view, and Mod+Alt+R is in no menu, no CodeMirror keymap and no stage-3 key (`keymap.test.ts` clash check + a dispatch test with macOS's Option+R character). Caveat: on Windows layouts where AltGr = Ctrl+Alt, AltGr+R types a character on some layouts and would restart; revisit if a Windows user hits it. Rejected: no key at all (as for `particles.reset`, R416: there the stray-chord risk outweighed the use; decision 0015 Q97 asks for a key for Restart), F-keys (F5 is the layout switch; F-keys need fn on Mac keyboards).
- **MIDI**: `scene.restart` is a bindable trigger target (`midi/targets.config.json` `bindable`; off -> on restarts once, a held button does nothing more), bound by the engine service like `panic.mode` / `particles.reset` so it works with the stage-3 view closed.

## Addendum (P404, 2026-11-30): Play / Standalone / Stop in the header, keys, tint
- **Header** (left of Restart): **▶ Play** (`header-play`: Play in the Game view tab; while playing it stops), **Standalone** (`header-standalone`: Play Standalone, the output window), **■ Stop** (`header-stop`, disabled in Edit), then **⟲ Restart** (now Restart = Stop + Play). Play / Standalone are `aria-pressed` while that target plays (white on sky-700, >= 4.5:1); a chip `chip-play` says `Edit` / `Playing (Game view)` / `Playing (Standalone)` (text, not colour only). Show targets >= 32 px (e2e `play.spec.ts`).
- **Commands / keys** (`play/play-commands.ts`, both windows): `play.toggle` **Mod+P** (Unity's Cmd/Ctrl+P; in no menu, no CodeMirror keymap, no stage-3 key; Mod+Shift+P stays the Safe panic), `play.standalone` **Mod+Alt+P** (macOS Option+P arrives as π: matched on the physical key, dispatch test), `play.stop` (no key of its own: Mod+P while playing), `scene.restart` Mod+Alt+R (unchanged). The output window's commands pass the request to the editor (`play.request`). MIDI: `play.toggle` / `play.standalone` / `play.stop` bindable triggers (`midi/targets.config.json`), like `scene.restart`.
- **Play tint** (decision 0015 Q112): while playing `<main data-playing="true">`: the header fill `--vj-play-tint` (#10233a) and a 2 px `--vj-play-frame` (#3b82f6) frame inside every panel group (`shell/dock.css`). Contrast (`styles/contrast.test.ts`): panel / muted / control text on the tint >= 4.5:1, the control border on it >= 3:1, the frame on the panel, the tab strip and the tint >= 3:1.
- **Inspector > Output**: `Output window` (Shown / Hidden toggle; it keeps rendering hidden) and `Start in Play Standalone` (checkbox `play-start-standalone`, persisted by main).

## Addendum (U11, 2026-11-29): the editor title bar merges into the header (decision 0015 Q114)
- **Frame** (`editorFrameOptions`, `window-options.ts`): macOS foreground `titleBarStyle: 'hidden'` with `trafficLightPosition {x: 14, y: 14}` (centred in the 40 px header row); Windows foreground `hidden` + `titleBarOverlay {color #111318, symbolColor #d4d4d8, height 40}` (the `--vj-panel` / `--vj-panel-fg` tokens; the overlay does not follow runtime presets); Linux keeps the native frame. **Background mode (agents / e2e) is unchanged**: frameless off-screen, no inset, no drag region.
- **Header**: one row is 40 px in both layouts (Show was already 40, Production grew from 36) so the buttons sit centred in it. Main passes `?titlebar=mac|win|none`; `main.tsx` mirrors it on `<html data-titlebar>`. macOS: a 78 px spacer at the left of the first row (a wrapped second row starts at the edge again). Windows: 140 px padding on the right of every row. The header is `-webkit-app-region: drag` (double-click zoom / minimise is Electron's, per the macOS setting); buttons, links and inputs are `no-drag`. Show targets stay >= 32 px.
- **Title**: "render-riff" in both layouts, then the sketch path in Production (the scene has no name of its own; decision 0016's project name replaces it).
- Checked: unit (window options per platform / mode, query parsing), e2e `titlebar.spec.ts` in background mode with `data-titlebar` set by the test (inset width, drag / no-drag, wrapped narrow header, click through). **Not checked** (foreground cannot be launched by agents): the real traffic-light position, double-click zoom, the Windows overlay colours and width (140 px assumed from 3 x 46). To check by eye.

## Addendum (PJ03, 2026-11-30): the Assets panel merged into the Project panel (decision 0016 Q104)
- The Assets panel is gone from the panel registry, Production's bottom group (now Console / Timeline / Developer / Frame Debugger / Stage 3), the narrow rail and Window > Panels. Its LUTs and recordings live in the Project panel (LUT rows inside the project tree, a "Recordings (app data)" section); the same behaviours are asserted in `e2e/project.spec.ts`.
- A saved Production dock naming `assets` falls back to the default layout once (unregistered panel); the narrow rail stays reachable for the Project panel as before.

## Addendum (PJ02, 2026-11-30): File menu
- The app menu gains File: New Project..., Open Project..., Open Recent (0016). They are commands (`project.new`, `project.open`, `project.openRecent <folder>`, plus `project.sample`, in the palette), so "every action is a command" holds: the menu item only asks the editor to run the command. Keys: Mod+Shift+N (new) and Mod+O (open); checked free against the keymap (`keymap.test.ts`), CodeMirror's default keymaps and the stage-3 keys, and shown in the menu without registering an Electron accelerator (the stage-3 pattern), so key and menu never both fire.
- Contrast / targets: the first-start picker's controls use the panel tokens; its greyed (missing) rows use `text-neutral-400` + a "- missing" text + strike-through (not colour alone; `raw-class-contrast.test.ts`). Switching a project is a relaunch, so a show cannot change project by one stray click without the dialog or a recent-list choice.


## Addendum (user, 2026-12-05): Blender-style layout tabs in the header
- **Adopted:** the layouts are tabs in the header ("Production | Show"), always visible, one click switches (Blender's workspace tabs). The active layout is highlighted. F5 / the command `layout.toggleShowProduction` / the menu keep working. A future layout is one more tab.
- **Why:** the user could not tell which layout was active nor reach Production's Scene view: F5 needs fn on Mac keyboards, and Window > Panels > Scene view did not bring the tab forward on their machine (PNL01 fixed two saved-dock shapes, the report persists with a healthy-looking saved file, under investigation in the same task).
- **Rejected:** keep F5 + menu only (invisible state, fn key); a dropdown (one more click, the state is still hidden).
- **Outcome (WS01, 6083e36):** tabs built from the kit `Tabs` in the header, command `layout.set {name}`. The Scene view report's cause was not the layout: a Scene / Game view tab shown again at the same size stayed "Waiting for output…" (the scene tab client did not notify on show / hide); fixed in the same task.

## Addendum (user, 2026-12-05): header at 1280 px (HDR01)
> The order "names before chips" is replaced by the 2026-12-25 addendum (UD1).

- **Adopted (tentative, "一旦ok"):** at narrow header widths the Play / Standalone / Stop buttons show icons only (names in tooltips), and the project / scene name slots give way before the status chips (reverses UI12's "names truncate last"). Reason: full chips need 641 px at 1280 px; the row had 514 (Show) / 410 (Production) after P404's play buttons and the layout tabs.
- **Rejected for now:** move the play buttons out of the header or merge them into one toggle; one-letter layout tabs; accept shortened chips.

## Amendment (user, 2026-12-20): one 18 px control height (K1 of DG6)
- **Adopted:** every control (buttons, fields, selects, toggles, list rows that use the control height) is 18 px tall in every layout, Show included, with 11 px body text in the bundled Geist ([guidelines/tokens.md](https://github.com/takumifukasawa/vernia-ui/blob/main/guidelines/tokens.md) `controlHeight` / `font`). The tokens are `--vj-size-control` (18 px) and `--vj-control-h` (points at it). This replaces the size floors above: the 24 / 28 / 32 px control sizes (`data-size` sm / md / lg), the `data-density` levels (compact / default / comfortable), "Show targets are at least 32 px" and the Show dock tabs / close buttons at 32 px. A kit `size` prop is kept for the call sites but no longer changes the height. Plan: [dg6-vernia-kit.md](../plans/completed/dg6-vernia-kit.md).
- **Rejected:** keep 28 px as the desktop floor and only shrink inside panels (two heights side by side, and vernia-ui parts are drawn for 18 px); keep Show at 32 px as a touch target (the user chose one height for all layouts, 2026-12-20).
- **Not changed here:** heights that are not controls (dock tab strip `--vj-size-tab`, the 40 px header row, the title bar, the error line) keep their values; a later task may align them.

## Amendment (user, 2026-12-20): the 3:1 control-border rule (V03, line 32) follows the design guideline (K4F of DG6)
- **Adopted:** "control borders must reach 3:1" no longer applies. Field and control fills against the panel are about 1.2:1; controls are told apart by fill and value text. The rule is now the one in [guidelines/tokens.md](https://github.com/takumifukasawa/vernia-ui/blob/main/guidelines/tokens.md): value text against the control's own fill >= 4.5:1, and the keyboard focus ring >= 3:1 against the background ([guidelines/states.md](https://github.com/takumifukasawa/vernia-ui/blob/main/guidelines/states.md), focus row). Disabled controls are a 1 px `greys.border` line with `text.inert` text and are exempt from the text rule. Text >= 4.5:1 and the 11 px floor above are unchanged. `e2e/capture-bar.spec.ts` asserts the new rule.
- **Rejected:** keep the 3:1 border on kit Buttons (vernia-ui Buttons are filled without a border; the user ruled the guideline wins over older decisions, 2026-12-20).

## Amendment (user, 2026-12-21): nothing selected means an empty Inspector; the settings are in a Settings panel
- **Adopted:** with nothing selected the Inspector is empty and shows one guide line ("Select an item in the Hierarchy. Settings are in Window > Panels > Settings."). The global sections (Post Process, Full pass, Output, Render, MIDI, Modules, Editor look, Lighting, Shadow, SDF) are in a new Settings panel, a tab of the right-hand group next to the Inspector (`settings/SettingsPanel.tsx`; the rows, search and remembered open sections are the Inspector's `SectionPanel`). A dock saved before the panel existed is loaded and gets the Settings tab beside the Inspector, which stays active (`layouts.ts` `panelsToMigrate`); a dock that closed Settings keeps it closed.
- **Rejected:** a "Scene" row in the Hierarchy that opens these settings in the Inspector (fullpass / lighting / shadow / sdf are live values that are not saved with the scene, and under Scene they read as saved); keeping the sections in the empty Inspector (what the Inspector shows would not follow the selection).
- **Design reference:** `screen-details-empty` is the guide line; the new `screen-settings` frame shows the ten sections folded (open, they are taller than a frame).

## Amendment (user, 2026-12-21): plugin UI in the plugin's panel (decision 0042)
- **Adopted:** [0042](0042-plugin-ui-in-own-panel.md) replaces U08's header Source chip and V02's Record in the Show capture bar. The capture bar under the code is gone; the Source panel is titled iPhone and holds the link state, Record / Stop rec, the input, playback and recordings. The header shows `iPhone:` only when the link has an error or is reconnecting (a button that opens the panel). While a plugin is off (project.json `settings.modules`) its panel, Window > Panels item and header chip are gone.
- **Rejected:** see 0042.

## Amendment (user, 2026-12-21): MIDI has its own panel, out of Settings
- **Adopted:** the MIDI section moves from the Settings panel to a MIDI panel, a tab of the right-hand group after Settings (`midi/MidiPanel.tsx`; `inspector-model.ts` `SECTION_PLACE.midi = 'midi'`, `midiSections()`). MIDI is a plugin module (`render-riff/midi`, decision 0022), not an app or project setting. A saved dock without the MIDI tab gets it like Settings (`MIGRATED_PANELS`); the narrow rail lists it after Settings. What happens to the panel while the module is disabled follows decision 0042 (a plugin's UI lives in its own panel, offered only while the module is enabled).
- **Rejected:** keep MIDI as a Settings section (it is a module's UI; Settings is the app and the project).

## Addendum (user, 2026-12-25): density of the header, the Inspector and the dock (UD1)
Two denser proposals per place were captured next to the current look (header, Inspector, dock / header height); the user chose header B, Inspector A, dock A.
- **Header, adopted (B):** "render-riff" is not in the header at any width. Project and scene read as one path, `Sample / main`, each at the width of its text up to a cap (12rem in windows from 1440 px, 6rem from 1000 px, 4.5rem below: `--vj-size-header-name*`), then an ellipsis with the full name in the tooltip. In a narrow window the status chips shorten first, then go into More; only when that is not enough (760 px, two long names and a latched panic) do the names get narrower, so no button is pushed out. **This replaces HDR01's order** (names before chips); HDR01's icon-only Play / Standalone / Stop stays. Show has no project name and keeps the word (`Scene: main`). For screen readers the words "Project:" and "Scene:" are always there. The selected layout tab's line is drawn inside the tab, so its text is on the header's text line.
- **Accepted cost:** the names are no longer fixed slots (0017 Q134), so opening another project or scene moves the chips after them. The layout tabs, the transport and the panics do not move (`design-ref/stability-screens.tsx` `PROJECT_NAME_ITEMS`).
- **Header, rejected:** HDR01 as it was (at 1000 px each name had 7 px, at 760 px none); A (as B, but "render-riff" stays from 1000 px up and "Scene:" is written out: at 760 px two of the three chips are in More; with B all three show).
- **Inspector, adopted (A):** 2 px between the rows of a section (`--vj-gap-row`, was 4) and 4 px above and below them (`--vj-pad-section`, was 8), the same in every section of every panel that uses the kit `Section`; the Particles entity's live rows had 0 px and now have the same 2 px (`.rr-field-group`).
- **Inspector, rejected:** 4 px (31 of Post Process Volume's 34 rows fit a 1440 x 900 window, all 34 do with A); B, 1 px (fields nearly touch and the section heads separate less; it shows no more rows of that entity than A).
- **Dock, adopted (A):** header 32 px (`--vj-size-header`, was 40), dock tabs 22 px (`--vj-size-tab`, was 26) with 11 px text (was 12). `TITLE_BAR_HEIGHT` (`shared/title-bar.ts`) is the same 32, so the macOS buttons are placed at y 10 = (32 - 12) / 2. This is the later task the 18 px amendment above left open.
- **Dock, rejected:** 40 / 26 px; B, 28 / 18 px (a dock tab strip would be as tall as the function tabs right below it, and the Inspector gains only 8 px over A).
- **Not checked:** the real macOS buttons in the 32 px header (agents run in background mode, which has none). To check by eye.
