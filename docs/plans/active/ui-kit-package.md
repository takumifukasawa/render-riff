# Plan: UI input kit package (decision 0038)

## Goal

Move the ui-lab next inputs into a reusable package with no render-riff dependency, so other projects can use the same inputs; later move it to its own repository.

## Acceptance

- `packages/<name>` builds and tests on its own; depends only on React (peer); a check fails on any import of render-riff code from it and on imports of it outside ui-lab until step K4.
- Theme: one object → CSS variables (greys, accent, status colours incl. invalid, type, heights, spacing, radius); changing a theme value changes every input; ui-lab's Look bar drives the theme.
- ui-lab renders the same as before the move (screenshots of Inputs lab and Guidelines at the chosen preset before / after).

## Tasks

- K1 Package skeleton + theme (tokens from `next/next.css`, Look presets, accent / status derivation) + the import check.
- K2 Move mechanics (`tweak-keys`, `use-scrub`, `field-state`, popover placement) and inputs (number, colour, toggle, time, knob) from `apps/ui-lab/src/next/`; ui-lab imports the package.
- K3 Layout parts (panel, section heading, group, label / value row) after the heading option is chosen (ui-lab UL3).
- K4 Own repository (after the user decides name / publishing / licence).
- K5 Desktop kit migration (separate plan, user approval).

Starts after ui-lab tasks UL3a and UL2e finish (they edit the same files).

## Decision log

- 2026-12-16: order package → repository → desktop migration accepted (user). Name and licence open.
- 2026-12-16: the package will be published (user).

## Progress

- 2026-12-16: plan written.
- 2026-12-16: K1 started in the ul1 worktree (theme + shared helpers; user go-ahead).
- 2026-12-16: the package and its repository get a name without render-riff (user); placeholder `ui-kit`.
- 2026-12-16: name decided: `vernia-ui` (repository and npm package), `packages/vernia-ui`, CSS prefix `--vn-` (user; decision 0038 §4).
- 2026-12-16: repository github.com/takumifukasawa/vernia-ui created by the user, public, MIT (only LICENSE so far). Nothing is pushed there before K4.
- 2026-12-16: K1 done on ul1 (dd04911e): `packages/vernia-ui` (theme, drag modifiers / speed / value, field state, placement; 82 tests), ui-lab imports it, boundary check in `scripts/check-package-deps.mjs`; ui-lab screenshots identical before / after. Desktop vitest / e2e skipped by user decision (only the workspace entry in root package.json changed).
- 2026-12-16: order changed (user): move to github.com/takumifukasawa/vernia-ui now (decision 0038 §5); the clone lives at ~/Documents/developer/vernia-ui; nothing is pushed until the user has seen the file list and the leak check. render-riff consumes it as a git dependency first, npm later.
- 2026-12-16: K4 done: vernia-ui assembled from the ul1 sources (library + playground, 229 tests, build), authors set to the GitHub noreply address, pushed to main (4781b02) with the user's approval. Input work continues in the vernia-ui repository from here; render-riff ui-lab / packages/vernia-ui stay on the ul1 branch until the cleanup is agreed.
- 2026-12-20: render-riff は npm の `vernia-ui@^0.1.0` を使う（`packages/vernia-ui` は削除）。K5（desktop の kit の置き換え）は `docs/plans/active/design-guidelines.md` の DG5 / DG6 で進める。
