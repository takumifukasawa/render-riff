// G403 (decision 0013 non-text >= 3:1, decision 0015 Q113): the editor helper palette against the
// Scene view's clear colour and the grid, and the palette feeding the WGSL helper lines.
import { describe, expect, it } from 'vitest';
import { addAxes, addEditorGrid, createLineBuilder, toFloat32LineBuilder } from './geometry';
import { EDITOR_PALETTE, GRID, hexBytes, rgbaOf, type PaletteKey } from './editor-palette';
import { helperSegments, helperVertexColors } from './helper-pass';
import { GHOST_ALPHA } from '../../scene-view/scene-view-parts';

function luminance(hex: string): number {
  const c = hexBytes(hex).map((v) => v / 255);
  const lin = c.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * lin[0]! + 0.7152 * lin[1]! + 0.0722 * lin[2]!;
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

/** Every line / stroke colour a gizmo or helper draws (the icon plate, outline, clear and grid excluded). */
const LINES: PaletteKey[] = [
  'x',
  'y',
  'z',
  'active',
  'selection',
  'screen',
  'light',
  'camera',
  'cameraLive',
  'cameraMain',
  'capture',
  'icon',
  'locked',
  'ghost',
];
const DARKER = '#0a0a0a';
/** Vertex data is Float32: compare after the same rounding (no looser than that). */
const same = (c: number[], k: PaletteKey) => c.every((v, i) => v === Math.fround(rgbaOf(k)[i]!));

describe('editor palette (G403)', () => {
  it.each(LINES)('%s >= 3:1 on the clear colour, a darker one and the strongest grid line', (k) => {
    const c = EDITOR_PALETTE[k];
    expect(contrast(c, EDITOR_PALETTE.clear)).toBeGreaterThanOrEqual(3);
    expect(contrast(c, DARKER)).toBeGreaterThanOrEqual(3);
    expect(contrast(c, EDITOR_PALETTE.gridMajor)).toBeGreaterThanOrEqual(3);
    expect(contrast(c, EDITOR_PALETTE.gridMinor)).toBeGreaterThanOrEqual(3);
    // strokes on a black outline (engine-drawn gizmo edges, icon rings)
    expect(contrast(c, EDITOR_PALETTE.outline)).toBeGreaterThanOrEqual(3);
  });

  it('the grid is a subtle neutral grey: major stronger than minor, both visible on the clear colour', () => {
    for (const k of ['gridMinor', 'gridMajor'] as const) {
      const [r, g, b] = hexBytes(EDITOR_PALETTE[k]);
      expect(r).toBe(g);
      expect(g).toBe(b);
      expect(contrast(EDITOR_PALETTE[k], EDITOR_PALETTE.clear)).toBeGreaterThan(1.15);
    }
    expect(luminance(EDITOR_PALETTE.gridMajor)).toBeGreaterThan(
      luminance(EDITOR_PALETTE.gridMinor),
    );
    // the grid is the quietest thing: darker than every line colour
    for (const k of LINES)
      expect(luminance(EDITOR_PALETTE[k])).toBeGreaterThan(luminance(EDITOR_PALETTE.gridMajor));
  });

  it('axes follow the names: X red, Y green, Z blue (dominant channel), the hot colour is yellow', () => {
    const [xr, xg, xb] = hexBytes(EDITOR_PALETTE.x);
    const [yr, yg, yb] = hexBytes(EDITOR_PALETTE.y);
    const [zr, zg, zb] = hexBytes(EDITOR_PALETTE.z);
    expect(xr).toBeGreaterThan(Math.max(xg, xb) + 100);
    expect(yg).toBeGreaterThan(Math.max(yr, yb) + 100);
    expect(zb).toBeGreaterThan(Math.max(zr, zg) + 100);
    const [ar, ag, ab] = hexBytes(EDITOR_PALETTE.active);
    expect(ar).toBeGreaterThan(200);
    expect(ag).toBeGreaterThan(200);
    expect(ab).toBeLessThan(100);
  });

  it('the WGSL helper lines use the palette: world axes, a grid with a major line every 10 m', () => {
    const lb = createLineBuilder();
    addAxes(lb);
    const axes = helperVertexColors(toFloat32LineBuilder(lb));
    expect(same(axes[0]!, 'x')).toBe(true);
    expect(same(axes[2]!, 'y')).toBe(true);
    expect(same(axes[4]!, 'z')).toBe(true);

    const g = createLineBuilder();
    addEditorGrid(g);
    const cols = helperVertexColors(toFloat32LineBuilder(g));
    const majors = cols.filter((c) => same(c, 'gridMajor'));
    const minors = cols.filter((c) => same(c, 'gridMinor'));
    // lines at i = -50..50 except 0: majors at +-10 .. +-50 (10), x 2 directions x 2 vertices
    expect(majors.length).toBe(10 * 2 * 2);
    expect(minors.length + majors.length).toBe(100 * 2 * 2);
    expect(GRID.majorEvery).toBe(10);
  });

  it('the helper pass carries the palette: axes in their colours, no old colours', () => {
    const cols = helperSegments({
      gizmos: true,
      capture: false,
      pose: null,
      intrinsics: null,
    }).map((sg) => sg.color.map((v) => Math.fround(v)));
    for (const k of ['x', 'y', 'z'] as const) expect(cols.some((c) => same(c, k))).toBe(true);
  });

  // SV02f: moved from the deleted 2D overlay's gizmo-draw.test.ts (SC04 / G401 / C403)
  it('G401: the icon on its disc >= 3:1 (selected: the active colour too); the disc on a mid object', () => {
    expect(contrast(EDITOR_PALETTE.icon, EDITOR_PALETTE.iconBg)).toBeGreaterThanOrEqual(3);
    expect(contrast(EDITOR_PALETTE.active, EDITOR_PALETTE.iconBg)).toBeGreaterThanOrEqual(3);
    expect(contrast(EDITOR_PALETTE.iconBg, '#808080')).toBeGreaterThanOrEqual(3);
  });

  it('C403: the ghost (drawn translucent) >= 3:1 on the dark backgrounds as blended', () => {
    const blend = (fg: string, bg: string, a: number) =>
      '#' +
      hexBytes(fg)
        .map((v, i) => Math.round(a * v + (1 - a) * hexBytes(bg)[i]!))
        .map((v) => v.toString(16).padStart(2, '0'))
        .join('');
    for (const bg of ['#1c1919', DARKER]) {
      expect(contrast(blend(EDITOR_PALETTE.ghost, bg, GHOST_ALPHA), bg), bg).toBeGreaterThanOrEqual(
        3,
      );
    }
    expect(GHOST_ALPHA).toBeLessThan(1); // translucent: reads as "not the live pose"
  });

  it.each(['#808080', '#cccccc', '#ffffff'])(
    'SC04: the outline >= 3:1 on a light object %s',
    (bg) => {
      expect(contrast(EDITOR_PALETTE.outline, bg)).toBeGreaterThanOrEqual(3);
    },
  );
});
