# 0038: UI input kit as its own package, then its own repository

- Date: 2026-12-16
- Status: adopted (2026-12-16; user accepted the recommended order; the package will be published (user, 2026-12-16); name and licence open)
- Related: 0003 (no backdrop blur, bundled fonts), 0013 (Inspector sizes), 0017 (layout stability), plans [ui-lab](../plans/completed/ui-lab.md), [ui-design-research](../plans/active/ui-design-research.md), [ui-kit-package](../plans/active/ui-kit-package.md)

## Context

- The next inputs (number with speed gauge, colour A–F, toggle, time, knob, and the shared modifier keys `tweak-keys`, drag `use-scrub`, disabled / invalid `field-state`) are built in `apps/ui-lab/src/next/` and only exist there. The desktop app still uses its own kit (`apps/desktop`), which ui-lab imports read-only.
- The user wants to reuse the inputs in other projects, split into: a theme of global CSS variables (colours incl. status colours such as invalid, type, sizes), shared input mechanics, one component per input, and layout parts (panel, section heading, label / value rows).

## Decision

1. Order: (a) a workspace package inside render-riff under `packages/`, holding theme, mechanics, inputs and layout parts, with no dependency on render-riff (only React); ui-lab moves to it. (b) When its API is stable, move it to its own repository and consume it from render-riff and other projects. (c) Then replace the desktop kit with it (the deferred kit migration: tokens, Geist bundled, blur decision, 0013 / 0017 numbers).
2. Theme: one theme object → CSS variables on a root element; status colours (invalid, warning, success) are theme values and shift away from the accent hue when too close (UL1e rule). All inputs read only variables.
3. A mechanical check forbids imports from the package into render-riff code (apps/, other packages).


4. Name (user, 2026-12-16): `vernia-ui` for the repository and the npm package (unscoped; a scope such as `@vernia/*` only if it is split later), directory `packages/vernia-ui`, CSS variable prefix `--vn-`. Coined from vernier (a scale for fine readings); no render-riff in the name, as the library is independent. Licence MIT; repository github.com/takumifukasawa/vernia-ui (public, created by the user 2026-12-16; holds only LICENSE so far). K4 moves the code without render-riff's history: a fresh first commit in the library repository (user, 2026-12-16), since that history mixes the lab's trials and render-riff commits.

5. Amendment (user, 2026-12-16): move to the own repository now, not after the API settles: only ui-lab uses the package, so working across two repositories costs nothing yet. The library repository holds the library (`src/`) and a playground (the generic parts of ui-lab: Inputs lab, Guidelines, an Inspector-like sample panel); all input work continues there. render-riff keeps only its own comparisons and consumes the library as a git dependency (commit or tag) from the kit migration on; npm publishing once the API is stable.

## Rejected

- Separate repository first: the API is still moving every day; changes across two repositories cost a release / link step each time.
- Keep the inputs inside ui-lab until the desktop migration: other projects could not reuse them, and the render-riff coupling would grow unnoticed.
- Build into the desktop kit directly: the kit carries render-riff specifics and the current 28 px / blur decisions; the user wants a project-independent library.

## Open

- None.
