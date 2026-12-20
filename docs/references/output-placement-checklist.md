# Output window placement: human checklist (T412, decision 0011 #5 / #6, acceptance A9)

Automated tests cover the decision logic (`main/output-placement.test.ts`, incl. the manual fullscreen toggle) and that background mode
(every agent / e2e run) never moves the window on-screen (`e2e/output-placement.spec.ts`, with
`frontmost-watch`). Whether a real projector behaves only a human can check. Run this once on a
real second display / projector, in **foreground mode** (`RENDER_RIFF_BACKGROUND=0 npm run dev`, or
the packaged app; inside a Claude Code terminal the `=0` is the explicit opt-out). Write results in
the blanks. Environment first.

## How it works (so a failure can be reported precisely)

- The output window has `enableLargerThanScreen`, `backgroundThrottling: false` and (T423) a hidden
  title bar on macOS foreground (`titleBarStyle: 'hidden'`; frameless elsewhere and in background
  mode). The same window serves windowed use (draggable by a thin strip at the top of the output page,
  traffic lights visible) and borderless fullscreen (strip and traffic lights hidden): the frame
  cannot be changed after creation and recreating the window would reset the GPU device. A chosen
  display is covered with `setBounds(display.bounds)` + `showInactive()`. Never `setFullScreen`,
  `simpleFullScreen` or kiosk (S401: rejected). Optional "on top" = `setAlwaysOnTop(true,
  'screen-saver')` + `setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })`.
- Picker: the operator panel's `output` select in the editor window ("Beside the editor", "External
  display (if present)", "Display N: <name> WxH"). The choice is stored in
  `<userData>/output-placement.json` as the choice only (never a display id; N is the position in the
  current display list).
- Manual fullscreen toggle (T423): **Cmd/Ctrl+Shift+F** with the output window focused, or the
  `fullscreen` / `windowed` button in the operator panel (tooltip names the key). Windowed -> covers
  the display the window's centre is on (`setBounds(display.bounds)`; never macOS native fullscreen,
  so no Space transition). Again -> the exact windowed bounds from before. Placed on a display via
  the picker, the toggle goes to windowed (the last windowed bounds, else beside the editor); picking
  a placement in the picker ends the manual override. The windowed bounds persist in
  `output-placement.json` as `windowed` (a rectangle, no display id; ignored when off every display).
  The View menu's native "Toggle Full Screen" is not the app's fullscreen: do not use it.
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
| 17 | **Drag (windowed)**: choose "Beside the editor". A thin strip at the top of the output window and the traffic lights are visible; drag the strip: the window moves smoothly, also onto the projector; resize from the edges works. Closing via the red light is not expected to be needed (note what happens). | | |
| 18 | **Drag strip is only windowed**: on a display placement (check 1) and in manual fullscreen there is **no strip, no traffic lights, no title bar band**; a `capturePage` / screenshot of the fullscreen output shows only the image. In windowed mode the strip is a DOM overlay (visible in a capture of the windowed output; that is expected). | | |
| 19 | **Manual fullscreen on the projector**: drag the windowed output onto the projector, press Cmd+Shift+F with it focused: it covers the whole projector edge to edge (same as check 1-3: no menu bar, no Dock strip, no gap at the top where a hidden title bar could have been clamped: compare the top row of the image with the display's top edge). Press again: it returns to exactly where it was. Same with the panel button. | | |
| 20 | **Manual fullscreen on the editor's own display** (window dragged over the editor's display, toggled): the output covers it as asked, the editor is behind it. Cmd+Shift+F on the output (click it first) restores the window; the panel button is not reachable then. Note whether this is acceptable or the editor's display should be refused. | | |
| 21 | Manual fullscreen, then unplug the projector: the output falls back to windowed beside the editor within about a second and keeps drawing; replug does not re-cover it by itself (the override ended), picking the display again does. | | |
| 22 | Drag the windowed output somewhere, quit, relaunch: it comes back at that position (choice "Beside the editor"); with the display it was on unplugged it comes back beside the editor. | | |
| 23 | Placed on the projector via the picker, press Cmd+Shift+F: it becomes a draggable window next to the editor (or the last windowed spot); press again: it covers the display the window is on now. The key does nothing in the editor window itself. | | |
| 24 | With "on top" ON, manual fullscreen on the projector behaves like check 6 (above other windows); windowed mode never stays on top. | | |

## Result

Overall: PASS / FAIL. Failures to turn into tasks:

-

Windows (decision 0011 #6): not checked in stage 4; `placement` and background mode stay in the one
per-platform module `apps/desktop/src/main/output-placement.ts` (the frame decision in
`window-options.ts` `outputFrameOptions`; Windows / Linux use a frameless window with the page's drag
strip and no traffic lights), so a Windows pass changes those files only (frameless + bounds + always-on-top behave differently there: re-run this checklist).
