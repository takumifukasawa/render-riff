# 0034 Inspector scope: the selection only; global settings when nothing is selected

- Status: adopted
- Date: 2026-12-15

## Context

The Inspector lists the selection's sections (for a cube: Transform, the SDF object, its components) and then, always, the global sections (`globalSections()` in `inspector/inspector-model.ts`): the Post Process shortcut (P401), Output, Render, MIDI, Modules, Editor look. The user tried the app on 2026-12-15 and found that with a cube selected everything from Post Process down is noise: the Inspector should show what is selected. Unreal keeps world-wide settings in World Settings (a separate tab next to Details); Unity keeps them in Project Settings / Lighting windows, and its Inspector shows only the selection.

## Decision

1. While something is selected, the Inspector shows the selection's sections only. The global sections are not listed (search included).
2. With nothing selected, the Inspector shows the global sections, as it does today. Deselecting (Escape, a click on empty space) is the way back.
3. Later: a dedicated settings panel for the world-wide settings (World Settings / Project Settings style), after which the Inspector never shows them. Not scheduled; this decision only records the direction (user, 2026-12-15: "1 now, 2 eventually; world settings are needed somewhere").

## Options

- Adopted: selection only, globals with no selection (small change, keeps every setting reachable).
- Rejected for now: a separate settings panel right away — a new panel and its layout work, while option 1 already removes the noise; kept as the later step (3).
- Rejected: keep the globals at the bottom in one collapsed "Scene & output" section — still noise below every selection, and the search would keep matching them.

## Revisit when

- The settings panel (3) is designed, or users miss a global setting while something is selected (then: a shortcut from the Inspector header to the settings).
