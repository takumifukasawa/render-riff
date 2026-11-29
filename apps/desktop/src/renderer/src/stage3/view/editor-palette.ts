/**
 * The editor helper palette (G403, decision 0015 Q113): every colour of the Scene view's gizmos
 * and helpers in ONE place, used by the editor's 2D overlay (`scene-view/gizmo-draw.ts`) and by
 * the WGSL helper lines (`geometry.ts` -> `scene-helpers` pass), so the two always agree.
 *
 * The palette follows the Unreal Engine 5 editor's convention (X red, Y green, Z blue by axis
 * name, a hovered / dragged handle yellow, selection orange, a light-grey screen-space circle,
 * a faint neutral grid with a stronger line every 10 m). The values are our own, chosen by eye
 * against public screenshots / the documented behaviour, and nudged so that every line reaches
 * >= 3:1 against the Scene view's clear colour AND the grid (decision 0013 non-text contrast;
 * `editor-palette.test.ts`). Colours are sRGB hex; `rgbaOf` gives the 0..1 sRGB floats the
 * line vertices carry (the helper shader writes them as they are, no linearisation).
 * Plain data + functions.
 */

export const EDITOR_PALETTE = {
  /** Axis colours by axis NAME (render-riff is Y-up; UE is Z-up, the names keep their colours). */
  x: '#ff4646',
  y: '#46e646',
  z: '#4688ff',
  /** The hovered / dragged handle. */
  active: '#ffe21f',
  /** The selection (bounds box, selected icon / light helper): UE's orange. */
  selection: '#ff9a1a',
  /** The screen-space circle (view-axis rotate, screen-plane move). */
  screen: '#f2f2f2',
  /** Light / camera helpers and icons. */
  light: '#ffe9a8',
  lightSelected: '#ffc94a',
  camera: '#d8dde6',
  cameraLive: '#5ad1ff',
  cameraMain: '#ff6bd6',
  /** The capture (iPhone) frustum in the helper pass. */
  capture: '#ffd933',
  icon: '#f2f2f2',
  iconBg: '#1e1e1e',
  /** A locked (greyed, not draggable) gizmo. */
  locked: '#8c8c8c',
  /** The ghost of a behaviour-driven actor's authored pose (drawn translucent). */
  ghost: '#e6dcff',
  /** Under every 2D stroke so it reads on light objects too. */
  outline: '#000000',
  /** The ground grid: minor lines every `GRID.step`, a stronger line every `GRID.majorEvery`. */
  gridMinor: '#2f2f2f',
  gridMajor: '#3e3e3e',
  /** The Scene view's clear colour as seen in the picture (SC08 measured ~rgb 28 / 25 / 25). */
  clear: '#1c1919',
} as const;
export type PaletteKey = keyof typeof EDITOR_PALETTE;

/** The editor grid (the helper pass; metres): half extent, line step, a major line every n steps. */
export const GRID = { half: 50, step: 1, majorEvery: 10 } as const;

/** '#rrggbb' -> [r, g, b] bytes. */
export function hexBytes(hex: string): [number, number, number] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
}

/** A palette colour as sRGB floats [r, g, b, a] (0..1), the line vertex colour. */
export function rgbaOf(key: PaletteKey, alpha = 1): [number, number, number, number] {
  const [r, g, b] = hexBytes(EDITOR_PALETTE[key]);
  return [r / 255, g / 255, b / 255, alpha];
}
