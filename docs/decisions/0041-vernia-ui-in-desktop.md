# 0041: vernia-ui in the desktop app, one field first (Inspector Position X)

- Date: 2026-12-20
- Status: adopted (DG5 of [design-guidelines](../plans/active/design-guidelines.md); the scope, one field at 28 px in the desktop face, is the user's, 2026-12-20)
- Related: 0013 (Inspector sizes, 28 px), 0017 (kit-only controls, tokens), 0031 D6 (a record drag cancels on a lost capture), 0034 FX1 (Escape claims), 0038 (the input kit package)

## Context

- vernia-ui (npm, `^0.2.0`) holds the inputs that ui-lab compared with the desktop kit. 0.2.0 added `onDragStart` / `onDragEnd('commit' | 'cancel' | 'lost')`, which the desktop owners need for one undo step per drag and for Record mode.
- `scripts/check-package-deps.mjs` STANDALONE limited vernia-ui to apps/ui-lab. The desktop's checks (native / hand-made controls, raw values, layout stability, UA defaults) allow controls and raw values only in `kit/`.
- The plan is one field first (DG5), then the whole kit (DG6), so the theme connection and the isolation are tried on something small.

## Decision

1. `apps/desktop` depends on `vernia-ui` (`dependencies`, like react and the other bundled renderer libraries; the X1-7 rule is only about `@render-riff/*`). STANDALONE consumers: apps/ui-lab and apps/desktop.
2. The desktop uses vernia-ui only through the kit part `kit/VerniaNumberField.tsx`. It takes the kit `NumberFieldProps` and maps them: `onDragStart` → onDragStart; `onChange` during a drag → onDrag; `onChange` outside a drag (keys, ◂ ▸, typed) → onSubmit (not when the value is unchanged, as the kit field); `onDragEnd('commit')` → onDragEnd, `'cancel'` → onDragCancel (after vernia-ui's onChange with the start value), `'lost'` → onDragLost ?? onDragEnd. Snap = 10 key steps (Position: ↑ 0.1, snap 1). While a drag runs it holds an Escape claim (FX1). It puts `data-testid` (and `data-typing`) on the element vernia-ui shows, so tests address it like the kit field.
3. Only Inspector → Transform → Position X uses it (`EntityRows.tsx` `VecRow` `firstField`); Y, Z and every other field stay the kit `NumberField`. That axis row is a `<div>`, not a `<label>` (a label would press vernia-ui's ◂ button on a click on the axis name).
4. Theme: the wrapper element is the theme root (class `vn`, `--vn-*` from `createTheme({ opticalY: 0 })` with vernia-ui's default colours), and the size and face variables point at the desktop tokens (`--vj-control-h`, `--vj-text-size`, `--vj-space-2`, `--vj-radius-control`, `--vj-ring-w`, `--vj-font-ui`), so the field is 28 px in Inter like its neighbours and follows density and presets (superseded: see the amendment below). `vernia-ui/styles.css` is imported in `index.css` in `layer(vernia)`: the kit's unlayered rules (focus ring) win, and vernia-ui's rules only match `vn` / `vn-` classes.
5. A field 4rem wide or less hides vernia-ui's ◂ ▸ (`kit.css`, container query on `.rr-vernia`): at 32 px or less they cover the whole field and a click cannot open typing (seen in the Inspector beside the Timeline). ↑ ↓ and the drag still step.
   Amendment (2026-12-20): the rule moved into vernia-ui 0.2.1 (a NumberField 64 px wide or narrower hides ◂ ▸), as interaction belongs to vernia-ui (docs/design/guidelines/README.md); `kit.css` no longer carries it.

## Rejected

- Theme root on `<html>` (as ui-lab): needed only for a part that portals to `<body>`; vernia-ui 0.2.0's NumberField does not. On `<html>`, `.vn { font-size; font-family }` would be one layer rule away from the page's own, so every later kit rule would have to keep winning.
- Using vernia-ui directly in `inspector/`: the desktop checks allow controls only in `kit/`, and the owner code would need a second callback contract.
- Swapping all three axes or all number fields: DG5 is meant to show the difference of the interaction on one field before DG6 decides the kit.

## Consequences / when to redo

- DG6 (the whole kit) revisits the root (one theme root on `<html>` once many parts use it, or a part that portals), decision 0013's 28 px and the bundled Geist.
- The tooltip of the field is vernia-ui's native `title` (the kit's `tip` prop is not shown).

## Amendment (K1 of DG6, 2026-12-20): theme root on `<html>`

- #4 is replaced: `<html>` is the one theme root. `kit/vernia-theme.ts` `applyDesktopTheme` puts the class `vn` and the `--vn-*` variables (`createTheme({ opticalY: 0 })`, vernia-ui's default colours; size and face pointing at `--vj-control-h`, `--vj-text-size`, `--vj-space-2`, `--vj-radius-control`, `--vj-ring-w`, `--vj-font-ui`) on it once in `main.tsx`, for every window and the gallery. `VerniaNumberField`'s wrapper keeps only `rr-vernia`.
- Why now: DG6 puts every kit part on vernia-ui, and parts that portal to `<body>` (menus, popovers, tooltips) need a root above them. The objection in "Rejected" (the root's `.vn { font-size; font-family }`) is handled by one unlayered rule in `index.css`: `html.vn { font-size: 100% }`, so 1rem stays the UA size; the face is the same UI font the body already uses.
- Consequences: the `--vn-*` size values are resolved on `<html>`, so a subtree that re-points a `--vj-*` token does not change a vernia-ui part's size (one control height, no density levels, so nothing does). vernia-ui's `.vn :focus-visible` ring (layer `vernia`) now applies to elements the kit does not style; the kit's unlayered ring still wins on kit parts. The field is 18 px in Geist (decision 0013 amendment of 2026-12-20).

## Amendment (K2 of DG6, 2026-12-20): every number field is vernia-ui

- #2 and #3 are replaced: the kit `NumberField` itself is vernia-ui's NumberField (`kit/NumberField.tsx`); `VerniaNumberField` and `Spinbutton` are removed. The callback contract of #2 is unchanged (one undo step per drag, Escape cancels and holds the Escape claim, `onDragLost ?? onDragEnd` for a lost capture, unchanged-value submits dropped).
- The special Position X case is gone: Inspector Position / Rotation / Scale, the Timeline panel fields and the look rows are all the same part. The axis row (`EntityRows.tsx` `Axis`) is a `<div>` for every axis, as a `<label>` would press vernia-ui's ◂ on a click on the axis name.
- The kit `tip` prop is accepted but not shown (vernia-ui's native `title`).

## Amendment (K3b-K7 of DG6, 2026-12-20): the kit input parts are vernia-ui, version ^0.3.3

- vernia-ui is `^0.3.3`. Kit parts keep their names and props; inside they are: `Button` / `IconButton` = vernia-ui Button / IconButton (K4, `vernia-ui/experimental`), `TextField` = TextField (K5, experimental), `Checkbox` = Checkbox and `Toggle` = Switch (K5, K5b, K7), `TimelineModeToggle` / `TimelineUnitToggle` = Segmented (K5, K5b: a tooltip per item), `NumberField` = NumberField (K2), `ColorField` = ColorField with `invalidCommit="revert"` and the picker popover (K3, K3b), `VectorField` = VectorField (K6, experimental; Scale has a ratio lock in the Inspector).
- K7 (0.3.3): the toggle box is the control height (18 px), and VectorField's drag start carries the axis, so the kit's hit-target CSS and the lazy drag start workaround are removed.
- Superseded detail: the Geist face and 18 px height replace Inter and the 24 / 28 px sizes (K1; decision 0013 and 0017 notes).
