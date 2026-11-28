import { describe, expect, it } from 'vitest';
import { UI_LAYOUT_NAMES } from '../../../shared/ui-layout';
import {
  DEFAULT_LAYOUTS,
  PANEL_IDS,
  panelIdsOf,
  savedDockUsable,
  savedPanelIds,
  tabsOf,
} from './layouts';

describe('default layouts (U02, decision 0013)', () => {
  it('each places only known panels, each at most once, and always the code', () => {
    const known = new Set<string>(Object.values(PANEL_IDS));
    for (const name of UI_LAYOUT_NAMES) {
      const ids = panelIdsOf(DEFAULT_LAYOUTS[name]);
      expect(
        ids.every((id) => known.has(id)),
        name,
      ).toBe(true);
      expect(new Set(ids).size, name).toBe(ids.length);
      expect(ids, name).toContain(PANEL_IDS.code);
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
    // every panel the registry has is reachable in Production, except the Show-only deck
    expect(new Set(panelIdsOf(DEFAULT_LAYOUTS.production))).toEqual(
      new Set(Object.values(PANEL_IDS).filter((id) => id !== PANEL_IDS.showDeck)),
    );
  });

  it('Show: the stage over the show deck (U06); no inspector, no developer readouts (decision 0013)', () => {
    expect(DEFAULT_LAYOUTS.show.direction).toBe('column');
    expect(tabsOf(DEFAULT_LAYOUTS.show).map((t) => t.panels)).toEqual([['code'], ['show-deck']]);
    expect(panelIdsOf(DEFAULT_LAYOUTS.show)).not.toContain(PANEL_IDS.developer);
    expect(panelIdsOf(DEFAULT_LAYOUTS.show)).not.toContain(PANEL_IDS.inspector);
  });

  it('every panel is placed by at least one layout', () => {
    const placed = new Set(UI_LAYOUT_NAMES.flatMap((n) => panelIdsOf(DEFAULT_LAYOUTS[n])));
    expect(placed).toEqual(new Set(Object.values(PANEL_IDS)));
  });

  it('a saved dock is used only with registered panels and every panel of the default (U06)', () => {
    const known = (id: string) => (Object.values(PANEL_IDS) as string[]).includes(id);
    const show = DEFAULT_LAYOUTS.show;
    expect(savedDockUsable(['show-deck', 'code'], show, known)).toBe(true);
    expect(savedDockUsable(['code', 'show-deck', 'inspector'], show, known)).toBe(true);
    // a Show layout saved before U06 (code over the inspector strip): back to the default
    expect(savedDockUsable(['code', 'inspector'], show, known)).toBe(false);
    expect(savedDockUsable(['code', 'show-deck', 'controls'], show, known)).toBe(false);
    expect(savedDockUsable([], show, known)).toBe(false);
    expect(savedDockUsable(null, show, known)).toBe(false);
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
