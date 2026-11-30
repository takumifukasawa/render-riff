# 0017: Designed UI only, from one shared kit (no OS-native controls)

- Date: 2026-11-30
- Status: adopted (user direction 2026-11-30); exceptions: only what cannot be replaced (user, 2026-11-30)
- Related: 0013 (panels), 0016 (Project panel), styles/vj-tokens.css

## Context
The user wants the editor to look the same on every OS and machine ("表示揺れを無くしたい"), so every control is a designed one, not the OS / Chromium native widget, as far as possible. And the look must be consistent: parts are reused and templated, not restyled per panel.

Survey of the renderer at e91af2a (non-test files): `<select>` 7 files, `<input type="checkbox">` 4, `<input type="range">` 5, the `title=` tooltip 30, `<details>` 1 (Scene view flags), `dialog.showOpenDialog` 1 (main, project folder), the application menu (main). The UI text font is `ui-sans-serif, system-ui` (shell/dock.css), which differs per OS; only the mono font is bundled. There is no shared component folder: panels build their own buttons / menus (the Hierarchy RowMenu and the Project file menu share only helpers).

## Decision
- **No OS-native controls in the renderer**: select, checkbox, radio, range, number spinners, native tooltips (`title=`), `<details>`, native scrollbars, native context menus, `window.confirm / alert / prompt`, native focus rings. Each is replaced by a designed control.
- **One UI kit** (`renderer/src/kit/`, plain data + functions, React components): Button / IconButton, TextField, Select (listbox popup), Checkbox / Toggle, Slider (with typed value), Tooltip, Menu (context and dropdown; reuses the RowMenu keyboard model), Notice / Confirm strip (the PF02 strip), Tabs, Scroll area (styled scrollbars), Field row (label + control, the Details layout), Section (replaces `<details>`). Panels use only the kit; a kit part looks the same everywhere. Tokens stay in `styles/vj-tokens.css` (sizes, radii, spacing, colours); a kit part takes no ad-hoc colours.
- **Bundled UI font**: a sans font shipped with the app (OFL / similar licence) replaces system-ui, so text metrics are the same on macOS and Windows.
- **Accessibility kept**: each kit part keeps the native semantics by ARIA (role, keyboard model, aria-checked / aria-valuenow, focus visible); e2e selectors go through roles / test ids.
- **Machine check**: a lint rule / harness check refuses native controls (`<select>`, `type="checkbox|radio|range|number"`, `title=` on elements, `window.confirm|alert|prompt`, `<details>`) outside `renderer/src/kit/`.
- **Exceptions: only what the app cannot replace** (user, 2026-11-30: "どうしても変えられないものはそれで問題ない"): (1) the macOS application menu bar (owned by the OS; Windows / Linux get a designed in-window menu); (2) the IME candidate window and the system text caret shape (the caret colour follows the tokens); (3) the macOS traffic-light buttons, kept inside a designed title bar (`titleBarStyle: 'hiddenInset'`), because hiding them loses the OS window behaviours (full screen, tiling); Windows gets designed caption buttons. Everything else is designed, including the title bar (frameless / hidden title bar with an in-app title area) and the project folder picker (an in-app folder browser through main's file listing; Rejected below: keeping `showOpenDialog`).
## Rejected
- Keeping the OS folder picker (`dialog.showOpenDialog`) for opening / creating a project: it can be replaced by an in-app folder browser, and the user accepts only what cannot be replaced.
- Styling the native controls with CSS only (`appearance: none` + pseudo elements): select popups, range thumbs and tooltips still differ per OS / Chromium version, which is what the user wants to remove.
- A third-party component library (Radix, MUI, ...): adds a dependency and its own look; the kit needed is small and must follow the tokens. A headless library may be reconsidered if the Select / Menu keyboard work grows.

## Revisit when
- An exception above is refused by the user, or a native control is needed for a platform feature (a file picker inside a panel, drag-out to the OS).
