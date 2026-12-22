import { describe, expect, it } from 'vitest';
import { UI_LAYOUT_NAMES } from '../../../shared/ui-layout';
import {
  CENTRE_PANELS,
  closedPanels,
  DEFAULT_LAYOUTS,
  isClosablePanel,
  layoutForPanel,
  PANEL_IDS,
  panelIdsOf,
  panelsToMigrate,
  reAddPosition,
  savedDockUsable,
  savedPanelIds,
  tabsOf,
  withoutPanels,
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

  it('Production: left Project|Hierarchy|Source, centre Code|Scene|Game, bottom Console|Timeline|Developer, right Inspector', () => {
    const groups = tabsOf(DEFAULT_LAYOUTS.production).map((t) => t.panels);
    expect(groups).toEqual([
      // U08: the input with its clip playback, next to the project and the scene tree
      ['project', 'hierarchy', 'source', 'remote'],
      ['code', 'scene-view', 'game-view'],
      // V01: the Timeline's place is reserved (decision 0013: "Timeline (later)")
      // D401: the Frame Debugger with the other readouts; U10: Stage 3 (status + VFX HUD) after it
      ['console', 'timeline', 'developer', 'frame-debugger', 'stage3'],
      // S4: Settings; the MIDI module's panel beside it
      // G3-4a: the VFX stack beside the Inspector (the Inspector stays in front)
      ['inspector', 'vfx-stack', 'settings', 'midi'],
    ]);
    // every panel the registry has is reachable in Production, except the Show-only deck and the
    // on-demand centre tabs (D401: the Frame Debugger's "Open large")
    expect(new Set(panelIdsOf(DEFAULT_LAYOUTS.production))).toEqual(
      new Set(
        Object.values(PANEL_IDS).filter(
          (id) => id !== PANEL_IDS.showDeck && !CENTRE_PANELS.includes(id),
        ),
      ),
    );
  });

  it('U10: the Stage 3 panel is Production-only, closable, after the Frame Debugger; Show has none', () => {
    const bottom = tabsOf(DEFAULT_LAYOUTS.production).find((t) => t.panels.includes('console'));
    expect(bottom?.panels.at(-1)).toBe(PANEL_IDS.stage3);
    expect(panelIdsOf(DEFAULT_LAYOUTS.show)).not.toContain(PANEL_IDS.stage3);
    expect(isClosablePanel(PANEL_IDS.stage3)).toBe(true);
    expect(layoutForPanel('show', PANEL_IDS.stage3)).toBe('production');
  });

  it('Show: the stage over the show deck (U06); no inspector, no developer readouts (decision 0013)', () => {
    expect(DEFAULT_LAYOUTS.show.direction).toBe('column');
    expect(tabsOf(DEFAULT_LAYOUTS.show).map((t) => t.panels)).toEqual([['code'], ['show-deck']]);
    expect(panelIdsOf(DEFAULT_LAYOUTS.show)).not.toContain(PANEL_IDS.developer);
    expect(panelIdsOf(DEFAULT_LAYOUTS.show)).not.toContain(PANEL_IDS.inspector);
  });

  it('every panel is placed by at least one layout, or opens on demand in the centre group', () => {
    const placed = new Set(UI_LAYOUT_NAMES.flatMap((n) => panelIdsOf(DEFAULT_LAYOUTS[n])));
    expect(new Set([...placed, ...CENTRE_PANELS])).toEqual(new Set(Object.values(PANEL_IDS)));
    for (const id of CENTRE_PANELS) expect(placed.has(id)).toBe(false);
  });

  it('F3-4: the Render Graph opens as a centre tab; saved docks with or without it load', () => {
    const prod = DEFAULT_LAYOUTS.production;
    const all = panelIdsOf(prod);
    expect(reAddPosition(prod, PANEL_IDS.renderGraph, all)).toEqual({
      referencePanel: 'code',
      direction: 'within',
    });
    const registered = (id: string) => (Object.values(PANEL_IDS) as string[]).includes(id);
    // a dock saved before the panel existed keeps the user's arrangement (no default places it)
    expect(savedDockUsable(all, prod, registered)).toBe(true);
    expect(savedDockUsable([...all, PANEL_IDS.renderGraph], prod, registered)).toBe(true);
    expect(panelsToMigrate(prod, all)).not.toContain(PANEL_IDS.renderGraph);
  });

  it('D401: an on-demand centre panel opens as a tab of the code group', () => {
    const prod = DEFAULT_LAYOUTS.production;
    const all = panelIdsOf(prod);
    expect(reAddPosition(prod, PANEL_IDS.frameDebuggerView, all)).toEqual({
      referencePanel: 'code',
      direction: 'within',
    });
    // the code group's other tabs when the code tab is elsewhere: still the centre group
    expect(
      reAddPosition(
        prod,
        PANEL_IDS.frameDebuggerView,
        all.filter((id) => id !== 'code'),
      ),
    ).toEqual({ referencePanel: 'scene-view', direction: 'within' });
    expect(
      reAddPosition(DEFAULT_LAYOUTS.show, PANEL_IDS.frameDebuggerView, ['code', 'show-deck']),
    ).toEqual({
      referencePanel: 'code',
      direction: 'within',
    });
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

  it('a saved dock may lack the panels the user closed (U07), not others', () => {
    const known = (id: string) => (Object.values(PANEL_IDS) as string[]).includes(id);
    const prod = DEFAULT_LAYOUTS.production;
    const all = panelIdsOf(prod);
    const without = all.filter((id) => id !== 'console');
    expect(savedDockUsable(without, prod, known)).toBe(false);
    expect(savedDockUsable(without, prod, known, ['console'])).toBe(true);
    expect(savedDockUsable(without, prod, known, ['timeline'])).toBe(false);
    expect(closedPanels(prod, without)).toEqual(['console']);
    expect(closedPanels(prod, all)).toEqual([]);
  });

  it('PJ03: a saved dock that still names the removed Assets panel is not loaded (the default layout is used); a stale closed entry is harmless', () => {
    const known = (id: string) => (Object.values(PANEL_IDS) as string[]).includes(id);
    const prod = DEFAULT_LAYOUTS.production;
    const saved = [...panelIdsOf(prod), 'assets'];
    expect(known('assets')).toBe(false);
    expect(savedDockUsable(saved, prod, known)).toBe(false);
    // a dock saved without Assets but with it listed as closed loads: the entry names nothing
    expect(savedDockUsable(panelIdsOf(prod), prod, known, ['assets'])).toBe(true);
    expect(closedPanels(prod, panelIdsOf(prod))).toEqual([]);
  });

  it('V01: the Code and Deck panels cannot be closed; a saved "closed" naming them is ignored', () => {
    const known = (id: string) => (Object.values(PANEL_IDS) as string[]).includes(id);
    expect(isClosablePanel('code')).toBe(false);
    expect(isClosablePanel('show-deck')).toBe(false);
    expect(isClosablePanel('inspector')).toBe(true);
    expect(isClosablePanel('scene-view')).toBe(true);
    // a dock saved without the code (closed before V01): not usable, the default is loaded
    const prod = DEFAULT_LAYOUTS.production;
    const noCode = panelIdsOf(prod).filter((id) => id !== 'code');
    expect(savedDockUsable(noCode, prod, known, ['code'])).toBe(false);
    expect(savedDockUsable(['code'], DEFAULT_LAYOUTS.show, known, ['show-deck'])).toBe(false);
    expect(closedPanels(prod, noCode)).toEqual([]);
  });

  it("PNL01: a dock holding the other layout's always-there panel (the Deck in Production) is that layout's dock: not loaded", () => {
    const known = (id: string) => (Object.values(PANEL_IDS) as string[]).includes(id);
    const prod = DEFAULT_LAYOUTS.production;
    // a Show dock (code over the deck) stored as Production, every Production panel listed closed
    const closed = closedPanels(prod, ['code', 'show-deck']);
    expect(closed).toContain('scene-view');
    expect(savedDockUsable(['code', 'show-deck'], prod, known, closed)).toBe(false);
    expect(savedDockUsable([...panelIdsOf(prod), 'show-deck'], prod, known)).toBe(false);
    // the code is in both layouts; closable panels of the other layout are not checked here
    expect(savedDockUsable(['code', 'show-deck'], DEFAULT_LAYOUTS.show, known)).toBe(true);
    expect(savedDockUsable(panelIdsOf(prod), prod, known)).toBe(true);
  });

  it('the Panels menu shows a panel in the layout that places it (U07)', () => {
    expect(layoutForPanel('production', 'console')).toBe('production');
    expect(layoutForPanel('show', 'code')).toBe('show');
    expect(layoutForPanel('show', 'inspector')).toBe('production');
    expect(layoutForPanel('show', 'developer')).toBe('production');
    expect(layoutForPanel('production', 'show-deck')).toBe('show');
    // U08: Source opens in the layout that is up (Show too, though only Production places it)
    expect(layoutForPanel('show', 'source')).toBe('show');
    expect(layoutForPanel('production', 'source')).toBe('production');
  });

  it('a closed panel goes back into its default group, else to its default side (U07)', () => {
    const prod = DEFAULT_LAYOUTS.production;
    const all = panelIdsOf(prod);
    const minus = (...ids: string[]) => all.filter((id) => !ids.includes(id));
    expect(reAddPosition(prod, 'console', minus('console'))).toEqual({
      referencePanel: 'timeline',
      direction: 'within',
    });
    // the whole left group closed: back on the left, at its default width
    expect(
      reAddPosition(prod, 'project', minus('project', 'hierarchy', 'source', 'remote')),
    ).toEqual({
      direction: 'left',
      initialWidth: 220,
    });
    expect(
      reAddPosition(prod, 'inspector', minus('inspector', 'vfx-stack', 'settings', 'midi')),
    ).toEqual({
      direction: 'right',
      initialWidth: 360,
    });
    // the whole bottom group closed: below the code group, at its default height
    expect(
      reAddPosition(
        prod,
        'console',
        minus('console', 'timeline', 'developer', 'frame-debugger', 'stage3'),
      ),
    ).toEqual({
      referencePanel: 'code',
      direction: 'below',
      initialHeight: 280,
    });
    // Show: the deck under the code
    expect(reAddPosition(DEFAULT_LAYOUTS.show, 'show-deck', ['code'])).toEqual({
      direction: 'below',
      initialHeight: 250,
    });
    expect(reAddPosition(DEFAULT_LAYOUTS.show, 'inspector', ['code'])).toEqual({
      direction: 'right',
    });
    // U08: a panel Show does not place (Source) goes beside the deck, not beside the whole dock
    expect(reAddPosition(DEFAULT_LAYOUTS.show, 'source', ['code', 'show-deck'])).toEqual({
      referencePanel: 'show-deck',
      direction: 'right',
      initialWidth: 320,
    });
    // back into its own group in Production
    expect(reAddPosition(prod, 'source', minus('source'))).toEqual({
      referencePanel: 'project',
      direction: 'within',
    });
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

describe('layouts saved before the Settings panel (S4)', () => {
  const prod = DEFAULT_LAYOUTS.production;
  const known = (id: string) => (Object.values(PANEL_IDS) as string[]).includes(id);
  // saved before Settings and the MIDI panel
  const old = panelIdsOf(prod).filter((id) => id !== PANEL_IDS.settings && id !== PANEL_IDS.midi);

  it('loads a dock without Settings and names it for migration', () => {
    expect(savedDockUsable(old, prod, known)).toBe(true);
    expect(panelsToMigrate(prod, old)).toEqual([PANEL_IDS.settings, PANEL_IDS.midi]);
    // saved with Settings, before the MIDI panel
    const withSettings = [...old, PANEL_IDS.settings];
    expect(savedDockUsable(withSettings, prod, known)).toBe(true);
    expect(panelsToMigrate(prod, withSettings)).toEqual([PANEL_IDS.midi]);
  });
  it('leaves a dock that has Settings, or closed it, as it is', () => {
    expect(panelsToMigrate(prod, panelIdsOf(prod))).toEqual([]);
    expect(panelsToMigrate(prod, old, [PANEL_IDS.settings, PANEL_IDS.midi])).toEqual([]);
  });
  it('does not add Settings to the Show layout', () => {
    expect(panelsToMigrate(DEFAULT_LAYOUTS.show, ['code', 'show-deck'])).toEqual([]);
  });
  it('adds Settings beside the Inspector, or at the default side without it', () => {
    expect(reAddPosition(prod, PANEL_IDS.settings, old)).toEqual({
      referencePanel: PANEL_IDS.inspector,
      direction: 'within',
    });
    const noInspector = old.filter((id) => id !== PANEL_IDS.inspector && id !== PANEL_IDS.vfxStack);
    expect(reAddPosition(prod, PANEL_IDS.settings, noInspector)).toMatchObject({
      direction: 'right',
    });
    expect(reAddPosition(prod, PANEL_IDS.midi, old)).toEqual({
      referencePanel: PANEL_IDS.inspector,
      direction: 'within',
    });
  });
});

describe('the VFX panel (G3-4a)', () => {
  const prod = DEFAULT_LAYOUTS.production;
  const known = (id: string) => (Object.values(PANEL_IDS) as string[]).includes(id);
  const old = panelIdsOf(prod).filter((id) => id !== PANEL_IDS.vfxStack);

  it('is a tab beside the Inspector, which stays in front', () => {
    const right = tabsOf(prod).find((t) => t.panels.includes(PANEL_IDS.inspector))!;
    expect(right.panels).toContain(PANEL_IDS.vfxStack);
    expect(right.active).toBe(PANEL_IDS.inspector);
  });
  it('is added to a dock saved before it, beside the Inspector', () => {
    expect(savedDockUsable(old, prod, known)).toBe(true);
    expect(panelsToMigrate(prod, old)).toEqual([PANEL_IDS.vfxStack]);
    expect(reAddPosition(prod, PANEL_IDS.vfxStack, old)).toEqual({
      referencePanel: PANEL_IDS.inspector,
      direction: 'within',
    });
    expect(panelsToMigrate(prod, old, [PANEL_IDS.vfxStack])).toEqual([]);
  });
});

describe('plugin panels (decision 0042)', () => {
  const prod = DEFAULT_LAYOUTS.production;
  const known = (id: string) => (Object.values(PANEL_IDS) as string[]).includes(id);
  const noSource = panelIdsOf(prod).filter((id) => id !== PANEL_IDS.source);

  it('takes a hidden panel out of the tree, keeping its group', () => {
    const t = withoutPanels(prod, [PANEL_IDS.source]);
    expect(panelIdsOf(t)).toEqual(noSource);
    expect(tabsOf(t)[0]).toMatchObject({ panels: ['project', 'hierarchy', 'remote'], size: 220 });
    expect(withoutPanels(prod, [])).toBe(prod);
  });
  it('drops a group left empty', () => {
    const t = withoutPanels(prod, [
      PANEL_IDS.project,
      PANEL_IDS.hierarchy,
      PANEL_IDS.source,
      PANEL_IDS.remote,
    ]);
    expect(t.children).toHaveLength(2);
  });
  it('loads a dock saved while the plugin was off and adds the panel back once on', () => {
    expect(savedDockUsable(noSource, prod, known)).toBe(true);
    expect(panelsToMigrate(prod, noSource)).toEqual([PANEL_IDS.source]);
    expect(panelsToMigrate(prod, noSource, [PANEL_IDS.source])).toEqual([]);
    expect(panelsToMigrate(withoutPanels(prod, [PANEL_IDS.source]), noSource)).toEqual([]);
  });
});
