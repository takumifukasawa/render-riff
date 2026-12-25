# 0042: a plugin's UI lives in its own panel and goes away with the plugin

- Date: 2026-12-21
- Status: adopted (user 2026-12-21: "UI も隠すべき", "パネルの中に諸々突っ込む方がいい", MIDI the same; the three open points below took the recommended answers)
- Related: 0013 (header, U08 Source chip, V02 Show capture bar), 0022 D (modules / plugins, toggle UI in F5), 0017 (header never wraps)

## Context

- 0022 D made `render-riff/iphone` and `render-riff/midi` plugins that `project.json` `settings.modules` can disable. Disabling stops only the script side (the runner, `.d.ts`, import diagnostic, the iPhone Camera's driving). The editor kept every iPhone / MIDI UI and main kept the iPhone link listening and the MIDI input open.
- The header carried a `Source:` chip (a button that opens the Source panel) and an `iPhone:` chip (a plain status). Both said the same link state, and a button chip and a status chip look the same (`.rr-chip`: one border, only hover and cursor differ), so the header read as a row of buttons where some are not.

## Decision

1. **Each plugin's UI is one panel.** iPhone: the Source panel (id `source` kept for saved docks, title `iPhone`) holds the link state and its detail, the capture debug link, Record / Stop rec with the elapsed time, the input pick, clip playback and the recordings. MIDI: the MIDI panel (`midi/MidiPanel.tsx`, from stage4). Nothing of a plugin sits in the header, the capture bar under the code, or the Inspector.
2. **The header shows a plugin only when something is wrong**: a link lost or an error gives one chip (`iPhone: disconnected`, `MIDI: …`) that opens the plugin's panel. A healthy or idle plugin shows nothing there. The `Source:` chip is gone.
3. **A disabled plugin (or one whose dependency is disabled) has no UI**: its panel is not in the dock, Window > Panels and `panel.show` do not offer it, the header has no chip for it. A saved dock stays usable either way: enabling the plugin adds the tab back to its default group (like a migrated panel, `layouts.ts` `PLUGIN_PANELS`), unless the user had closed it.
4. **A disabled plugin's main-side service stops**: the iPhone link does not listen (nothing can connect) and the MIDI input is closed. Enabling starts it again.
5. **Main owns the module state for the app**: it reads `settings.modules` (the same parse as the scripts, `packages/scene` `parseModuleConfig` + `moduleState` for dependencies) at project open and whenever the scripts read it, starts / stops the services, and sends the state to the editor window. The output window keeps applying it to its registry as before (0022 D).
6. **Show**: the iPhone panel is not in Show's default dock; Window > Panels opens it there as before (U08 `EVERY_LAYOUT_PANELS`), and Record is in it. The capture bar under the code is removed in both layouts.

## Rejected

- **Hide only the UI, keep the services running**: a disabled plugin would still accept a phone on the network, which is what turning it off should prevent.
- **Keep a status chip in the header always**: it duplicates the panel and is the source of the button / status confusion. An error chip alone keeps the "notice it during a show" case.
- **Drop the panel from the registry when disabled**: a saved dock naming an unregistered panel is rejected as a whole (`savedDockUsable`), so the user's arrangement would reset on every toggle.
- **Put the iPhone panel in Show's default dock**: changes Show's default and needs a dock migration for one button; Window > Panels already opens it in Show.

## Consequences / when to redo

- 0013 U08 (header Source chip) and V02 (Record in the Show capture bar) are replaced by this.
- F5's toggle UI flips `settings.modules`; the rest follows from 5.
- A future plugin (audio-in) follows the same shape: one panel, an error-only header chip, a main-side service gated by the module.
- MIDI (2026-12-21): the MIDI panel is in `PANEL_MODULES`; the header shows `MIDI:` only while Web MIDI is refused or missing (`midiAlertChip`); with the module off the output window closes the Web MIDI input (`setEnabledMidiInput`: no device read, virtual messages dropped, the 16 slots at 0, status `disabled`), so MIDI-bound params and panics do not move either. CF1 (2026-12-25): the 0 of the slots is a baseline (`onSlotsReset`), not a knob move: no param is written, when the module is turned on again neither.
