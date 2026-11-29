// SC04 (decision 0013 non-text >= 3:1): the gizmo / selection colours against the scene view's
// dark background and against their dark outline, and the outline against light objects.
import { describe, expect, it } from 'vitest';
import { EDITOR_PALETTE } from '../stage3/view/editor-palette';
import { GHOST_ALPHA, GIZMO_COLORS } from './gizmo-draw';

function luminance(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const lin = c.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * lin[0]! + 0.7152 * lin[1]! + 0.0722 * lin[2]!;
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

/** The scene view's background (SC08 measured ~rgb 28 / 25 / 25) and a darker one. */
const DARK = ['#1c1919', '#0a0a0a'];
/** Light / mid objects (the default cube is 0.8 grey, lit). */
const LIGHT = ['#808080', '#cccccc', '#ffffff'];

describe('gizmo colours (SC04)', () => {
  const fills = [
    'x',
    'y',
    'z',
    'active',
    'box',
    // G401: rotate view ring, light / camera helpers, icons
    'view',
    'light',
    'lightSelected',
    'camera',
    'cameraLive',
    'cameraMain',
    'icon',
    // C402: the greyed gizmo of the Main Camera while a Live shot drives it, and its note
    'locked',
  ] as const;
  it.each(fills)('%s >= 3:1 on the dark background and on its outline', (k) => {
    for (const bg of DARK) expect(contrast(GIZMO_COLORS[k], bg)).toBeGreaterThanOrEqual(3);
    expect(contrast(GIZMO_COLORS[k], GIZMO_COLORS.outline)).toBeGreaterThanOrEqual(3);
  });
  it('G401: the icon on its disc >= 3:1 (selected: the active colour too)', () => {
    expect(contrast(GIZMO_COLORS.icon, GIZMO_COLORS.iconBg)).toBeGreaterThanOrEqual(3);
    expect(contrast(GIZMO_COLORS.active, GIZMO_COLORS.iconBg)).toBeGreaterThanOrEqual(3);
    // the disc's edge (icon colour) against a light object behind it
    for (const bg of LIGHT.slice(0, 1))
      expect(contrast(GIZMO_COLORS.iconBg, bg)).toBeGreaterThanOrEqual(3);
  });
  it('C403: the ghost (authored pose, drawn translucent) >= 3:1 on the dark background as blended', () => {
    const blend = (fg: string, bg: string, a: number) =>
      '#' +
      [1, 3, 5]
        .map((i) => {
          const v =
            a * parseInt(fg.slice(i, i + 2), 16) + (1 - a) * parseInt(bg.slice(i, i + 2), 16);
          return Math.round(v).toString(16).padStart(2, '0');
        })
        .join('');
    for (const bg of DARK) {
      const c = blend(GIZMO_COLORS.ghost, bg, GHOST_ALPHA);
      expect(contrast(c, bg), bg).toBeGreaterThanOrEqual(3);
    }
    expect(GHOST_ALPHA).toBeLessThan(1); // translucent: reads as "not the live pose"
  });
  it('G403: the overlay colours ARE the shared palette (one source for the 2D overlay and the WGSL lines)', () => {
    expect(GIZMO_COLORS.x).toBe(EDITOR_PALETTE.x);
    expect(GIZMO_COLORS.y).toBe(EDITOR_PALETTE.y);
    expect(GIZMO_COLORS.z).toBe(EDITOR_PALETTE.z);
    expect(GIZMO_COLORS.active).toBe(EDITOR_PALETTE.active);
    expect(GIZMO_COLORS.box).toBe(EDITOR_PALETTE.selection);
    expect(GIZMO_COLORS.lightSelected).toBe(EDITOR_PALETTE.selection);
    expect(GIZMO_COLORS.view).toBe(EDITOR_PALETTE.screen);
  });
  it.each(LIGHT)('the outline >= 3:1 on a light object %s', (bg) => {
    expect(contrast(GIZMO_COLORS.outline, bg)).toBeGreaterThanOrEqual(3);
  });
});
