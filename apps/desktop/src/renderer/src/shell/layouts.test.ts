import { describe, expect, it } from 'vitest';
import { UI_LAYOUT_NAMES } from '../../../shared/ui-layout';
import { DEFAULT_LAYOUTS, PANEL_IDS, panelIdsOf, savedPanelIds, tabsOf } from './layouts';

describe('default layouts (U02, decision 0013)', () => {
  it('each places only known panels, each at most once, and always the code + inspector (U03)', () => {
    const known = new Set<string>(Object.values(PANEL_IDS));
    for (const name of UI_LAYOUT_NAMES) {
      const ids = panelIdsOf(DEFAULT_LAYOUTS[name]);
      expect(
        ids.every((id) => known.has(id)),
        name,
      ).toBe(true);
      expect(new Set(ids).size, name).toBe(ids.length);
      expect(ids, name).toContain(PANEL_IDS.code);
      expect(ids, name).toContain(PANEL_IDS.inspector);
      for (const t of tabsOf(DEFAULT_LAYOUTS[name])) expect(t.panels.length).toBeGreaterThan(0);
    }
  });

  it('Production: left Project|Hierarchy, centre Code|Scene|Game, bottom Console|Assets|Developer, right Inspector', () => {
    const groups = tabsOf(DEFAULT_LAYOUTS.production).map((t) => t.panels);
    expect(groups).toEqual([
      ['project', 'hierarchy'],
      ['code', 'scene-view', 'game-view'],
      ['console', 'assets', 'developer'],
      ['inspector'],
    ]);
    // every panel the registry has is reachable in Production
    expect(new Set(panelIdsOf(DEFAULT_LAYOUTS.production))).toEqual(
      new Set(Object.values(PANEL_IDS)),
    );
  });

  it('Show: the stage over an inspector strip, no developer readouts (decision 0013)', () => {
    expect(DEFAULT_LAYOUTS.show.direction).toBe('column');
    expect(tabsOf(DEFAULT_LAYOUTS.show).map((t) => t.panels)).toEqual([['code'], ['inspector']]);
    expect(panelIdsOf(DEFAULT_LAYOUTS.show)).not.toContain(PANEL_IDS.developer);
  });

  it('the old Controls panel is gone (U03: its controls are in the Inspector / Developer)', () => {
    expect(Object.values(PANEL_IDS)).not.toContain('controls');
  });

  it('savedPanelIds reads a dockview state and rejects a foreign shape', () => {
    expect(
      savedPanelIds({ panels: { code: { id: 'code', contentComponent: 'code', title: 'Code' } } }),
    ).toEqual(['code']);
    expect(savedPanelIds({ panels: { code: { contentComponent: 'other' } } })).toBeNull();
    expect(savedPanelIds({ panels: { code: 3 } })).toBeNull();
  });
});
