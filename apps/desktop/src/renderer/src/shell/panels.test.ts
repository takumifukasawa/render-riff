import { describe, expect, it } from 'vitest';
import { createPanelRegistry, findPanel, listPanels, registerPanel } from './panels';

const C = () => null;

describe('panel registry (U02)', () => {
  it('registers panels by id, keeps the order, finds them', () => {
    const reg = createPanelRegistry();
    registerPanel(reg, { id: 'code', title: 'Code', component: C });
    registerPanel(reg, { id: 'scene-view', title: 'Scene view', component: C });
    expect(listPanels(reg).map((p) => p.id)).toEqual(['code', 'scene-view']);
    expect(findPanel(reg, 'code')?.title).toBe('Code');
    expect(findPanel(reg, 'nope')).toBeUndefined();
  });

  it('rejects a duplicate or malformed id', () => {
    const reg = createPanelRegistry();
    registerPanel(reg, { id: 'code', title: 'Code', component: C });
    expect(() => registerPanel(reg, { id: 'code', title: 'Again', component: C })).toThrow(
      /already/,
    );
    expect(() => registerPanel(reg, { id: 'Bad Id', title: 'x', component: C })).toThrow(/bad/);
  });
});
