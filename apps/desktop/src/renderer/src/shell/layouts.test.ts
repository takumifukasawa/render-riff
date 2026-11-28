import { describe, expect, it } from 'vitest';
import { UI_LAYOUT_NAMES } from '../../../shared/ui-layout';
import { DEFAULT_LAYOUTS, PANEL_IDS, panelIdsOf, savedPanelIds, tabsOf } from './layouts';

describe('default layouts (U02, decision 0013)', () => {
  it('each places only known panels, each at most once, and always the code + controls', () => {
    const known = new Set<string>(Object.values(PANEL_IDS));
    for (const name of UI_LAYOUT_NAMES) {
      const ids = panelIdsOf(DEFAULT_LAYOUTS[name]);
      expect(
        ids.every((id) => known.has(id)),
        name,
      ).toBe(true);
      expect(new Set(ids).size, name).toBe(ids.length);
      expect(ids, name).toContain(PANEL_IDS.code);
      expect(ids, name).toContain(PANEL_IDS.controls);
      for (const t of tabsOf(DEFAULT_LAYOUTS[name])) expect(t.panels.length).toBeGreaterThan(0);
    }
  });

  it('Production: left Project|Hierarchy, centre Code|Scene|Game, bottom Console|Assets|Developer, right Inspector', () => {
    const groups = tabsOf(DEFAULT_LAYOUTS.production).map((t) => t.panels);
    expect(groups).toEqual([
      ['project', 'hierarchy'],
      ['code', 'scene-view', 'game-view'],
      ['console', 'assets', 'developer'],
      ['controls', 'inspector'],
    ]);
    // every panel the registry has is reachable in Production
    expect(new Set(panelIdsOf(DEFAULT_LAYOUTS.production))).toEqual(
      new Set(Object.values(PANEL_IDS)),
    );
  });

  it('Show: the stage over a controls strip', () => {
    expect(DEFAULT_LAYOUTS.show.direction).toBe('column');
    expect(tabsOf(DEFAULT_LAYOUTS.show).map((t) => t.panels)).toEqual([['code'], ['controls']]);
  });

  it('savedPanelIds reads a dockview state and rejects a foreign shape', () => {
    expect(
      savedPanelIds({ panels: { code: { id: 'code', contentComponent: 'code', title: 'Code' } } }),
    ).toEqual(['code']);
    expect(savedPanelIds({ panels: { code: { contentComponent: 'other' } } })).toBeNull();
    expect(savedPanelIds({ panels: { code: 3 } })).toBeNull();
  });
});
