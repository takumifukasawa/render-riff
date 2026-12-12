import { describe, expect, it, vi } from 'vitest';
import {
  dockPanelPresence,
  panelPresence,
  setPanelPresences,
  subscribePanelPresence,
  type DockPanelLike,
} from './panel-presence';

/** TB7c (decision 0029 §5): open / shown / closed per panel, for the Preview rule. */

const panel = (id: string, visible: boolean, groupVisible = true): DockPanelLike => ({
  id,
  api: { isVisible: visible },
  group: { api: { isVisible: groupVisible } },
});
const noRail = { on: false, panels: [], drawer: null };

describe('dockPanelPresence', () => {
  it('the active tab is shown, a tab behind another hidden, a panel not in the dock closed', () => {
    const p = dockPanelPresence(
      ['console', 'timeline', 'code', 'deck'],
      [panel('console', true), panel('timeline', false), panel('code', true, false)],
      noRail,
    );
    expect(Object.fromEntries(p)).toEqual({
      console: 'shown',
      timeline: 'hidden',
      code: 'hidden',
      deck: 'closed',
    });
  });

  it('with the rail a rail panel is shown only as the drawer', () => {
    const rail = { on: true, panels: ['console', 'timeline'], drawer: 'timeline' };
    const p = dockPanelPresence(['console', 'timeline', 'code'], [panel('code', true)], rail);
    expect(Object.fromEntries(p)).toEqual({
      console: 'closed',
      timeline: 'shown',
      code: 'shown',
    });
  });
});

describe('the page store', () => {
  it('notifies once per real change; unknown panels are closed', () => {
    const cb = vi.fn();
    const off = subscribePanelPresence(cb);
    setPanelPresences(new Map([['timeline', 'hidden']]));
    setPanelPresences(new Map([['timeline', 'hidden']]));
    expect(cb).toHaveBeenCalledTimes(1);
    expect(panelPresence('timeline')).toBe('hidden');
    expect(panelPresence('nope')).toBe('closed');
    setPanelPresences(new Map([['timeline', 'shown']]));
    expect(cb).toHaveBeenCalledTimes(2);
    off();
    setPanelPresences(new Map());
    expect(cb).toHaveBeenCalledTimes(2);
  });
});
