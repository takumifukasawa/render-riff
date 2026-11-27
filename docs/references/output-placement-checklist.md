# Output window placement: human checklist (T412, decision 0011 #5 / #6, acceptance A9)

Automated tests cover the decision logic (`main/output-placement.test.ts`) and that background mode
(every agent / e2e run) never moves the window on-screen (`e2e/output-placement.spec.ts`, with
`frontmost-watch`). Whether a real projector behaves only a human can check. Run this once on a
real second display / projector, in **foreground mode** (`RENDER_RIFF_BACKGROUND=0 npm run dev`, or
the packaged app; inside a Claude Code terminal the `=0` is the explicit opt-out). Write results in
the blanks. Environment first.

## How it works (so a failure can be reported precisely)

- The output window is frameless, `enableLargerThanScreen`, `backgroundThrottling: false`. A chosen
  display is covered with `setBounds(display.bounds)` + `showInactive()`. Never `setFullScreen`,
  `simpleFullScreen` or kiosk (S401: rejected). Optional "on top" = `setAlwaysOnTop(true,
  'screen-saver')` + `setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })`.
- Picker: the operator panel's `output` select in the editor window ("Beside the editor", "External
  display (if present)", "Display N: <name> WxH"). The choice is stored in
  `<userData>/output-placement.json` as the choice only (never a display id; N is the position in the
  current display list).
- Re-placement runs on display added / removed / metrics changed. If the chosen display is gone, or it
  is the editor's own display, the output goes beside the editor (never over it).
- Main logs `[placement] target=... display=... fellBack=... onTop=...` on every placement.

## Environment

| Item | Value |
|---|---|
| Date | |
| macOS version | |
| Mac model / built-in display size | |
| Second display / projector (type, resolution, refresh) | |
| Connection (HDMI / USB-C / adapter) | |
| System settings: "Displays have separate Spaces" | on / off |
| System settings: "Automatically hide and show the menu bar" | |
| App build (dev / packaged) | |

## Checks

Mark each: OK / NG / n.a., and note what you saw.

| # | Check | Result | Notes |
|---|---|---|---|
| 1 | Choose "External display (if present)": the output covers the whole projector edge to edge (no title bar, no gap, no Dock strip). | | |
| 2 | The macOS **menu bar is not shown on the projector side** (with "separate Spaces" on and off; note which). | | |
| 3 | The Dock does not appear over the output when the pointer touches the projector's edge. | | |
| 4 | Click and type in the editor window: the output window is **never reordered** above or below anything it should not be (the editor stays usable; the output stays on the projector). | | |
| 5 | Cmd+Tab to another app and back: the output stays on the projector; the editor keeps keyboard focus. | | |
| 6 | "on top" ON: another app's window dragged onto the projector goes **under** the output. "on top" OFF: it can go over it. | | |
| 7 | Unplug the projector: the output moves **beside the editor** within about a second, is not over the editor, keeps drawing. Status in the panel says the display is not available. | | |
| 8 | Replug the projector: the output returns to it without any action (choice was External). Time to re-place: | | |
| 9 | Choose "Display N" by label for each listed display; the labels / sizes match the real displays. Choose the editor's own display: the output goes beside the editor instead of covering it. | | |
| 10 | Change the projector's resolution / refresh rate in System Settings: the output follows (covers the new bounds). | | |
| 11 | Move the editor window to the projector and back with the output on it: the editor is never hidden under the output. | | |
| 12 | **Frame rate while the editor is frontmost** (click the editor, type): the output's frame rate does not drop (HUD output fps / frame interval p95 within 1 ms of the value when the output is frontmost). Numbers: front editor ___ fps / p95 ___ ms; output front ___ fps / p95 ___ ms. | | |
| 13 | **Mission Control / Spaces**: with the output on the projector, Mission Control (F3) and swipe between Spaces: the output stays visible on the projector in every Space (needs "on top" for the all-workspaces flag). Note what happens with "on top" OFF. | | |
| 14 | Another app in macOS native fullscreen on the built-in display: the output stays on the projector and the editor is still reachable. | | |
| 15 | Restart the app: the last choice is restored (External / Display N / Beside) and the output appears there without taking focus from the editor. | | |
| 16 | Quit and relaunch with the projector unplugged, then plug it in: the output moves onto it. | | |

## Result

Overall: PASS / FAIL. Failures to turn into tasks:

-

Windows (decision 0011 #6): not checked in stage 4; `placement` and background mode stay in the one
per-platform module `apps/desktop/src/main/output-placement.ts`, so a Windows pass changes that file
only (frameless + bounds + always-on-top behave differently there: re-run this checklist).
