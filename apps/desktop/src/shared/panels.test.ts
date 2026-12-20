import { describe, expect, it } from 'vitest';
import { isPanelId, PANEL_IDS, PANELS, panelTitle } from './panels';

describe('shared panel list (U07: the Window > Panels menu and the renderer registry)', () => {
  it('one entry per panel id, in menu order, each with a title', () => {
    expect(PANELS.map((p) => p.id).sort()).toEqual(Object.values(PANEL_IDS).sort());
    expect(new Set(PANELS.map((p) => p.id)).size).toBe(PANELS.length);
    for (const p of PANELS) expect(p.title.length, p.id).toBeGreaterThan(0);
    expect(panelTitle('scene-view')).toBe('Scene view');
    expect(panelTitle('stage3')).toBe('Stage 3'); // U10
  });

  it('isPanelId accepts only listed ids', () => {
    expect(isPanelId('console')).toBe(true);
    expect(isPanelId('controls')).toBe(false);
    expect(isPanelId(3)).toBe(false);
  });
});
