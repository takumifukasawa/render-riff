import { describe, expect, it } from 'vitest';
import { DEFAULT_LAYOUTS, panelIdsOf } from './layouts';
import {
  clampDrawerWidth,
  dockTree,
  DRAWER_MIN,
  isNarrowWidth,
  NARROW_PRODUCTION,
  RAIL_PANELS,
  usesRail,
} from './narrow';

describe('narrow window (U07)', () => {
  it('narrow below 1000 px: 760 is narrow, 1440 and 1000 are not', () => {
    expect(isNarrowWidth(760)).toBe(true);
    expect(isNarrowWidth(999)).toBe(true);
    expect(isNarrowWidth(1000)).toBe(false);
    expect(isNarrowWidth(1440)).toBe(false);
  });

  it('the rail holds every Production panel the narrow dock leaves out, in full words', () => {
    expect(panelIdsOf(NARROW_PRODUCTION)).toEqual(['code', 'scene-view', 'game-view']);
    const all = panelIdsOf(DEFAULT_LAYOUTS.production);
    expect(new Set([...panelIdsOf(NARROW_PRODUCTION), ...RAIL_PANELS])).toEqual(new Set(all));
    expect(RAIL_PANELS).toEqual([
      'project',
      'hierarchy',
      'source',
      // F5-7
      'remote',
      'inspector',
      // G3-4a
      'vfx-stack',
      'settings',
      'midi',
      'console',
      'timeline',
      'developer',
      // D401
      'frame-debugger',
      // U10
      'stage3',
    ]);
  });

  it('only Production uses the rail; Show stays a stack at every width', () => {
    expect(usesRail('production', true)).toBe(true);
    expect(usesRail('production', false)).toBe(false);
    expect(usesRail('show', true)).toBe(false);
    expect(dockTree('show', true)).toBe(DEFAULT_LAYOUTS.show);
    expect(dockTree('production', false)).toBe(DEFAULT_LAYOUTS.production);
    expect(dockTree('production', true)).toBe(NARROW_PRODUCTION);
  });

  it('the drawer stays between its minimum and what leaves the dock room', () => {
    expect(clampDrawerWidth(100, 760, 90)).toBe(DRAWER_MIN);
    expect(clampDrawerWidth(320, 760, 90)).toBe(320);
    expect(clampDrawerWidth(700, 760, 90)).toBe(760 - 90 - 280);
    // a tiny window: never under the minimum
    expect(clampDrawerWidth(400, 300, 90)).toBe(DRAWER_MIN);
  });
});
