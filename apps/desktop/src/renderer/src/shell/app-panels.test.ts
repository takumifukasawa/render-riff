import { describe, expect, it } from 'vitest';
import { UI_LAYOUT_NAMES } from '../../../shared/ui-layout';
import { createAppPanels } from './app-panels';
import { DEFAULT_LAYOUTS, PANEL_IDS, panelIdsOf } from './layouts';
import { findPanel, listPanels } from './panels';

describe('app panels (U02)', () => {
  it('registers exactly the panel ids the layouts use', () => {
    const reg = createAppPanels();
    expect(
      listPanels(reg)
        .map((p) => p.id)
        .sort(),
    ).toEqual(Object.values(PANEL_IDS).sort());
    for (const name of UI_LAYOUT_NAMES)
      for (const id of panelIdsOf(DEFAULT_LAYOUTS[name]))
        expect(findPanel(reg, id), `${name}: ${id}`).toBeDefined();
  });

  it('every panel has a title', () => {
    for (const p of listPanels(createAppPanels())) expect(p.title.length).toBeGreaterThan(0);
  });
});
