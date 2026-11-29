import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_PLACEMENT, type PlacementSettings } from '../shared/output-placement';
import {
  AUTO,
  createOutputPlacer,
  decidePlacement,
  decideToggle,
  nextWindowedBounds,
  displayChoices,
  parsePlacementFile,
  serializePlacement,
  type PlaceDisplay,
  type PlacementInput,
  type PlacerScreen,
} from './output-placement';
import { isOffscreen, type Rect } from './window-options';

const disp = (x: number, w: number, h: number, o: Partial<PlaceDisplay> = {}): PlaceDisplay => ({
  bounds: { x, y: 0, width: w, height: h },
  workArea: { x, y: 25, width: w, height: h - 25 },
  primary: false,
  internal: false,
  label: '',
  ...o,
});
const builtin = disp(0, 1512, 982, { primary: true, internal: true, label: 'Built-in' });
const projector = disp(1512, 1920, 1080, { label: 'Projector' });
const second = disp(3432, 2560, 1440, { label: 'Monitor' });
const editorOnBuiltin = { x: 100, y: 60, width: 1280, height: 800 };
const SIZE = { width: 1280, height: 800 };

const input = (o: Partial<PlacementInput> & { settings?: PlacementSettings }): PlacementInput => ({
  displays: [builtin, projector],
  settings: DEFAULT_PLACEMENT,
  background: false,
  editor: editorOnBuiltin,
  size: SIZE,
  ...o,
});
const pick = (choice: PlacementSettings['choice'], alwaysOnTop = false): PlacementSettings => ({
  choice,
  alwaysOnTop,
});

describe('decidePlacement', () => {
  it('beside: next to the editor, not on top', () => {
    const p = decidePlacement(input({}));
    expect(p.target).toBe('beside');
    expect(p.fellBack).toBe(false);
    expect(p.alwaysOnTop).toBe(false);
  });

  it('external: covers the first non-built-in display with its bounds', () => {
    const p = decidePlacement(input({ settings: pick({ kind: 'external' }) }));
    expect(p).toMatchObject({ target: 'display', displayIndex: 1, fellBack: false });
    expect(p.bounds).toEqual(projector.bounds);
  });

  it('external with two externals picks the first one; display N picks that one', () => {
    const ds = [builtin, projector, second];
    expect(
      decidePlacement(input({ displays: ds, settings: pick({ kind: 'external' }) })).displayIndex,
    ).toBe(1);
    const p = decidePlacement(
      input({ displays: ds, settings: pick({ kind: 'display', index: 2 }) }),
    );
    expect(p.displayIndex).toBe(2);
    expect(p.bounds).toEqual(second.bounds);
  });

  it('external with no external display falls back beside (never over the editor)', () => {
    const p = decidePlacement(input({ displays: [builtin], settings: pick({ kind: 'external' }) }));
    expect(p).toMatchObject({ target: 'beside', fellBack: true });
  });

  it('the editor display is never covered, even when chosen by index', () => {
    const p = decidePlacement(input({ settings: pick({ kind: 'display', index: 0 }) }));
    expect(p).toMatchObject({ target: 'beside', fellBack: true });
  });

  it('a chosen display that disappeared falls back beside', () => {
    const set = pick({ kind: 'display', index: 1 });
    expect(decidePlacement(input({ settings: set })).target).toBe('display');
    const gone = decidePlacement(input({ displays: [builtin], settings: set }));
    expect(gone).toMatchObject({ target: 'beside', fellBack: true });
    expect(gone.bounds.x).toBeGreaterThanOrEqual(0);
  });

  it('external only display (the editor lives on it) falls back beside', () => {
    const ed = { x: 1600, y: 60, width: 1280, height: 800 };
    const p = decidePlacement(
      input({ displays: [projector], editor: ed, settings: pick({ kind: 'external' }) }),
    );
    expect(p).toMatchObject({ target: 'beside', fellBack: true });
  });

  it('always-on-top applies only while covering a display', () => {
    expect(decidePlacement(input({ settings: pick({ kind: 'external' }, true) })).alwaysOnTop).toBe(
      true,
    );
    expect(decidePlacement(input({ settings: pick({ kind: 'beside' }, true) })).alwaysOnTop).toBe(
      false,
    );
  });

  it('background mode: off-screen whatever the choice, never always-on-top', () => {
    for (const choice of [
      { kind: 'beside' },
      { kind: 'external' },
      { kind: 'display', index: 1 },
    ] as const) {
      const ds = [builtin, projector, second];
      const p = decidePlacement(
        input({ displays: ds, background: true, settings: pick(choice, true) }),
      );
      expect(p).toMatchObject({ target: 'offscreen', displayIndex: null, alwaysOnTop: false });
      expect(
        isOffscreen(
          p.bounds,
          ds.map((d) => d.bounds),
        ),
      ).toBe(true);
    }
  });
});

describe('displayChoices', () => {
  it('lists label + size, with a fallback name and no ids', () => {
    const c = displayChoices([builtin, disp(0, 100, 50, { label: ' ' })]);
    expect(c[0]).toEqual({ index: 0, label: 'Built-in', width: 1512, height: 982, primary: true });
    expect(c[1]?.label).toBe('Display');
    expect(Object.keys(c[0]!).sort()).toEqual(['height', 'index', 'label', 'primary', 'width']);
  });
});

describe('persistence', () => {
  it('round-trips and rejects junk to the default', () => {
    const s = pick({ kind: 'display', index: 2 }, true);
    expect(parsePlacementFile(serializePlacement(s))).toEqual(s);
    expect(parsePlacementFile('not json')).toEqual(DEFAULT_PLACEMENT);
    expect(
      parsePlacementFile('{"choice":{"kind":"display","index":-1},"alwaysOnTop":false}'),
    ).toEqual(DEFAULT_PLACEMENT);
    expect(serializePlacement(s)).not.toMatch(/"id"/);
  });
});

describe('createOutputPlacer', () => {
  const fake = (ds: PlaceDisplay[]) => {
    const handlers: Record<string, () => void> = {};
    const all = new Set<() => void>();
    let list = ds;
    const screen: PlacerScreen = {
      getAllDisplays: () => list.map((d, i) => ({ ...d, id: i + 1 })),
      getPrimaryDisplay: () => ({ id: 1 }),
      on: (ev, cb) => {
        handlers[ev] = cb;
        all.add(cb);
      },
      off: (_ev, cb) => {
        all.delete(cb);
      },
    };
    let visible = false;
    let bounds = { x: 1400, y: 100, width: 1280, height: 800 };
    const win = {
      isDestroyed: () => false,
      isVisible: () => visible,
      getBounds: () => bounds,
      setWindowButtonVisibility: vi.fn(),
      setBounds: vi.fn((b: typeof bounds) => {
        bounds = b;
      }),
      showInactive: vi.fn(() => {
        visible = true;
      }),
      hide: vi.fn(() => {
        visible = false;
      }),
      setAlwaysOnTop: vi.fn(),
      setVisibleOnAllWorkspaces: vi.fn(),
    };
    return {
      screen,
      win,
      handlers,
      /** Fire a display event at every listener still subscribed. */
      emit: () => [...all].forEach((cb) => cb()),
      setDisplays: (n: PlaceDisplay[]) => {
        list = n;
      },
    };
  };

  it('foreground: covers the chosen display, re-places on unplug (fallback) and replug', () => {
    const f = fake([builtin, projector]);
    const placer = createOutputPlacer({
      getWindow: () => f.win,
      getEditorBounds: () => editorOnBuiltin,
      screen: f.screen,
      background: false,
      size: SIZE,
    });
    const st = placer.set(pick({ kind: 'external' }, true));
    expect(st).toMatchObject({ target: 'display', displayIndex: 1 });
    expect(f.win.setBounds).toHaveBeenLastCalledWith(projector.bounds);
    expect(f.win.setAlwaysOnTop).toHaveBeenLastCalledWith(true, 'screen-saver');
    expect(f.win.setVisibleOnAllWorkspaces).toHaveBeenLastCalledWith(true, {
      visibleOnFullScreen: true,
    });
    // P404: choosing a placement shows the (hidden at start) output window there, once
    expect(f.win.showInactive).toHaveBeenCalledTimes(1);
    expect(st.visible).toBe(true);

    f.setDisplays([builtin]);
    f.handlers['display-removed']!();
    expect(placer.state()).toMatchObject({ target: 'beside', fellBack: true });
    expect(f.win.setAlwaysOnTop).toHaveBeenLastCalledWith(false, undefined);

    f.setDisplays([builtin, projector]);
    f.handlers['display-added']!();
    expect(placer.state()).toMatchObject({ target: 'display', displayIndex: 1 });
  });

  it('a disposed placer stops listening to display events and acts no more (output window recreated)', () => {
    const f = fake([builtin, projector]);
    const mk = (settings: PlacementSettings) =>
      createOutputPlacer({
        getWindow: () => f.win,
        getEditorBounds: () => editorOnBuiltin,
        screen: f.screen,
        background: false,
        size: SIZE,
        initial: settings,
      });
    const stale = mk(pick({ kind: 'external' }, true));
    const fresh = mk(DEFAULT_PLACEMENT);
    stale.dispose();
    f.win.setBounds.mockClear();
    f.emit();
    // only the new placer acted: one setBounds, and not the stale one's projector cover
    expect(f.win.setBounds).toHaveBeenCalledTimes(1);
    expect(f.win.setBounds).not.toHaveBeenCalledWith(projector.bounds);
    expect(fresh.state().target).toBe('beside');
    // a disposed placer ignores direct calls too
    f.win.setBounds.mockClear();
    stale.place(true);
    stale.noteBounds({ x: 1, y: 1, width: 10, height: 10 });
    expect(f.win.setBounds).not.toHaveBeenCalled();
  });

  it('place(true) shows an inactive window once', () => {
    const f = fake([builtin, projector]);
    const placer = createOutputPlacer({
      getWindow: () => f.win,
      getEditorBounds: () => editorOnBuiltin,
      screen: f.screen,
      background: false,
      size: SIZE,
    });
    placer.place(true);
    placer.place(true);
    expect(f.win.showInactive).toHaveBeenCalledTimes(1);
  });

  it('background: the command is accepted (choice kept) but the window stays off-screen', () => {
    const f = fake([builtin, projector]);
    const placer = createOutputPlacer({
      getWindow: () => f.win,
      getEditorBounds: () => null,
      screen: f.screen,
      background: true,
      size: SIZE,
    });
    const st = placer.set(pick({ kind: 'display', index: 1 }, true));
    expect(st).toMatchObject({ target: 'offscreen', background: true });
    expect(st.settings.choice).toEqual({ kind: 'display', index: 1 });
    const b = f.win.setBounds.mock.calls.at(-1)![0] as {
      x: number;
      y: number;
      width: number;
      height: number;
    };
    expect(isOffscreen(b, [builtin.bounds, projector.bounds])).toBe(true);
    expect(f.win.setAlwaysOnTop).toHaveBeenLastCalledWith(false, undefined);
    // a display change keeps it off-screen
    f.setDisplays([builtin, projector, second]);
    f.handlers['display-added']!();
    const b2 = f.win.setBounds.mock.calls.at(-1)![0] as typeof b;
    expect(isOffscreen(b2, [builtin.bounds, projector.bounds, second.bounds])).toBe(true);
  });
});

describe('manual fullscreen toggle (T423)', () => {
  const ds = [builtin, projector];
  const W = { x: 1600, y: 120, width: 1000, height: 600 }; // dragged onto the projector
  const R = { x: 200, y: 100, width: 900, height: 500 };

  it('decideToggle: windowed -> fullscreen on the display the window centre is on', () => {
    expect(
      decideToggle({ fullscreenNow: false, windowBounds: W, displays: ds, background: false }),
    ).toEqual({ mode: 'fullscreen', displayIndex: 1 });
    expect(
      decideToggle({ fullscreenNow: false, windowBounds: R, displays: ds, background: false }),
    ).toEqual({ mode: 'fullscreen', displayIndex: 0 });
  });
  it('decideToggle: fullscreen -> windowed; no window / off every display -> no change', () => {
    expect(
      decideToggle({ fullscreenNow: true, windowBounds: W, displays: ds, background: false }),
    ).toEqual({ mode: 'windowed', displayIndex: null });
    expect(
      decideToggle({ fullscreenNow: false, windowBounds: null, displays: ds, background: false }),
    ).toBeNull();
    expect(
      decideToggle({
        fullscreenNow: false,
        windowBounds: { x: 9000, y: 0, width: 100, height: 100 },
        displays: ds,
        background: false,
      }),
    ).toBeNull();
  });
  it('decideToggle: background flips a logical state over the primary display', () => {
    const t = (fullscreenNow: boolean) =>
      decideToggle({ fullscreenNow, windowBounds: null, displays: ds, background: true });
    expect(t(false)).toEqual({ mode: 'fullscreen', displayIndex: 0 });
    expect(t(true)).toEqual({ mode: 'windowed', displayIndex: null });
  });

  it('decidePlacement: manual fullscreen covers its display; windowed reuses saved bounds', () => {
    const fs = decidePlacement(input({ manual: { mode: 'fullscreen', displayIndex: 1 } }));
    expect(fs).toMatchObject({ target: 'display', displayIndex: 1 });
    expect(fs.bounds).toEqual(projector.bounds);
    const win = decidePlacement(
      input({
        settings: { ...pick({ kind: 'external' }), windowed: W },
        manual: { mode: 'windowed', displayIndex: null },
      }),
    );
    expect(win).toMatchObject({ target: 'beside', fellBack: false });
    expect(win.bounds).toEqual(W);
  });
  it('decidePlacement: windowed without saved bounds, or saved bounds off every display -> beside the editor', () => {
    const none = decidePlacement(input({ manual: { mode: 'windowed', displayIndex: null } }));
    const stale = decidePlacement(
      input({
        settings: { ...DEFAULT_PLACEMENT, windowed: { x: 9000, y: 0, width: 500, height: 300 } },
      }),
    );
    expect(none.bounds).toEqual(stale.bounds);
  });
  it('decidePlacement: a persisted windowed rect far larger than the displays is ignored', () => {
    const huge = decidePlacement(
      input({
        settings: { ...DEFAULT_PLACEMENT, windowed: { x: 0, y: 0, width: 1e9, height: 1e9 } },
      }),
    );
    expect(huge.bounds).toEqual(decidePlacement(input({})).bounds);
    // a big-but-plausible rect (within 2x the largest display) is still honoured
    const ok = { x: 0, y: 0, width: 1512 * 2, height: 982 };
    const big = decidePlacement(input({ settings: { ...DEFAULT_PLACEMENT, windowed: ok } }));
    expect(big.bounds).toEqual(ok);
  });
  it('decidePlacement: manual fullscreen on an unplugged display falls back beside and is dropped', () => {
    const p = decidePlacement(
      input({ displays: [builtin], manual: { mode: 'fullscreen', displayIndex: 1 } }),
    );
    expect(p).toMatchObject({ target: 'beside', fellBack: true, manualDropped: true });
  });
  it('decidePlacement: a fallback never reuses saved windowed bounds', () => {
    const p = decidePlacement(
      input({
        displays: [builtin],
        settings: { ...pick({ kind: 'external' }), windowed: R },
      }),
    );
    expect(p).toMatchObject({ target: 'beside', fellBack: true });
    expect(p.bounds).not.toEqual(R);
  });
  it('nextWindowedBounds: only a real windowed move counts', () => {
    const plan = decidePlacement(input({}));
    expect(nextWindowedBounds(plan, plan.bounds, plan.bounds, undefined)).toBeNull();
    expect(nextWindowedBounds(plan, plan.bounds, W, undefined)).toEqual(W);
    expect(nextWindowedBounds(plan, plan.bounds, W, W)).toBeNull();
    const cover = decidePlacement(input({ settings: pick({ kind: 'external' }) }));
    expect(nextWindowedBounds(cover, cover.bounds, W, undefined)).toBeNull();
  });

  const make = (
    f: ReturnType<typeof placerFake>,
    o: { background?: boolean; settings?: PlacementSettings } = {},
  ) => {
    const saved: PlacementSettings[] = [];
    const placer = createOutputPlacer({
      getWindow: () => f.win,
      getEditorBounds: () => (o.background ? null : editorOnBuiltin),
      screen: f.screen,
      background: o.background ?? false,
      size: SIZE,
      trafficLights: !o.background,
      initial: o.settings,
      onSettings: (s) => saved.push(s),
    });
    return { placer, saved };
  };
  const placerFake = (list: PlaceDisplay[]) => {
    const handlers: Record<string, () => void> = {};
    let cur = list;
    let bounds = { x: 1700, y: 100, width: 1000, height: 600 };
    const win = {
      isDestroyed: () => false,
      isVisible: () => true,
      getBounds: () => bounds,
      setWindowButtonVisibility: vi.fn(),
      setBounds: vi.fn((b: typeof bounds) => {
        bounds = b;
      }),
      showInactive: vi.fn(),
      hide: vi.fn(),
      setAlwaysOnTop: vi.fn(),
      setVisibleOnAllWorkspaces: vi.fn(),
    };
    const screen: PlacerScreen = {
      getAllDisplays: () => cur.map((d, i) => ({ ...d, id: i + 1 })),
      getPrimaryDisplay: () => ({ id: 1 }),
      on: (ev, cb) => {
        handlers[ev] = cb;
      },
      off: () => {},
    };
    return {
      win,
      screen,
      handlers,
      setDisplays: (n: PlaceDisplay[]) => (cur = n),
      move: (b: typeof bounds) => (bounds = b),
    };
  };

  it("placer: windowed -> toggle covers the window's display, toggle again restores the exact bounds", () => {
    const f = placerFake([builtin, projector]);
    const { placer, saved } = make(f);
    placer.place(false); // beside
    f.move(W); // the user dragged it onto the projector
    placer.noteBounds(W);
    expect(saved.at(-1)!.windowed).toEqual(W);

    const st = placer.toggleFullscreen();
    expect(st).toMatchObject({
      target: 'display',
      displayIndex: 1,
      manual: 'fullscreen',
      fullscreen: true,
    });
    expect(f.win.setBounds).toHaveBeenLastCalledWith(projector.bounds);
    expect(f.win.setWindowButtonVisibility).toHaveBeenLastCalledWith(false);

    const back = placer.toggleFullscreen();
    expect(back).toMatchObject({ target: 'beside', manual: 'windowed', fullscreen: false });
    expect(f.win.setBounds).toHaveBeenLastCalledWith(W);
    expect(f.win.setWindowButtonVisibility).toHaveBeenLastCalledWith(true);
  });
  it('placer: placed on a display by choice, the toggle returns to windowed; picking again re-covers', () => {
    const f = placerFake([builtin, projector]);
    const { placer } = make(f);
    placer.set(pick({ kind: 'external' }));
    expect(placer.state()).toMatchObject({ target: 'display', manual: 'auto' });
    expect(placer.toggleFullscreen()).toMatchObject({ target: 'beside', manual: 'windowed' });
    // the windowed window sits beside the editor (display 0), so that is the display it covers now
    expect(placer.toggleFullscreen()).toMatchObject({ target: 'display', displayIndex: 0 });
    placer.toggleFullscreen(); // windowed again
    // picking a different placement ends the override; the same choice with a flag does not
    expect(placer.set({ ...pick({ kind: 'external' }, true) })).toMatchObject({ target: 'beside' });
    expect(placer.set(pick({ kind: 'display', index: 1 }))).toMatchObject({
      target: 'display',
      manual: 'auto',
    });
  });
  it('placer: unplugging the display of a manual fullscreen falls back beside and stays windowed', () => {
    const f = placerFake([builtin, projector]);
    const { placer } = make(f);
    placer.noteBounds(W);
    placer.toggleFullscreen();
    f.setDisplays([builtin]);
    f.handlers['display-removed']!();
    expect(placer.state()).toMatchObject({ target: 'beside', fellBack: true, manual: 'windowed' });
    f.setDisplays([builtin, projector]);
    f.handlers['display-added']!();
    expect(placer.state()).toMatchObject({ target: 'beside', manual: 'windowed' });
  });
  it("placer: the editor's stale copy of the settings never overwrites the windowed bounds", () => {
    const f = placerFake([builtin, projector]);
    const { placer } = make(f);
    placer.place(false);
    placer.noteBounds(W);
    const st = placer.set(DEFAULT_PLACEMENT);
    expect(st.settings.windowed).toEqual(W);
  });
  it('placer: background mode flips the logical state but the window stays off-screen', () => {
    const f = placerFake([builtin, projector]);
    const { placer, saved } = make(f, { background: true });
    placer.place(false);
    const check = (st: ReturnType<typeof placer.state>) => {
      expect(st.target).toBe('offscreen');
      const b = f.win.setBounds.mock.calls.at(-1)![0] as Rect;
      expect(isOffscreen(b, [builtin.bounds, projector.bounds])).toBe(true);
      expect(f.win.setAlwaysOnTop).toHaveBeenLastCalledWith(false, undefined);
    };
    const on = placer.toggleFullscreen();
    check(on);
    expect(on).toMatchObject({ manual: 'fullscreen', fullscreen: true, background: true });
    const off = placer.toggleFullscreen();
    check(off);
    expect(off).toMatchObject({ manual: 'windowed', fullscreen: false });
    placer.noteBounds(W); // a (bogus) move event in background mode is ignored
    expect(saved.every((s) => s.windowed === undefined)).toBe(true);
    expect(f.win.showInactive).not.toHaveBeenCalled(); // shown already (this fake is visible)
  });
  it('P404: show / hide; the toggle and a new choice show a hidden window (it starts hidden)', () => {
    let visible = false;
    let bounds = { x: 0, y: 0, width: 1280, height: 800 };
    const win = {
      isDestroyed: () => false,
      isVisible: () => visible,
      getBounds: () => bounds,
      setBounds: (b: typeof bounds) => void (bounds = b),
      showInactive: vi.fn(() => void (visible = true)),
      hide: vi.fn(() => void (visible = false)),
      setAlwaysOnTop: () => {},
      setVisibleOnAllWorkspaces: () => {},
    };
    const ds = [builtin, projector];
    const f = {
      win,
      screen: {
        getAllDisplays: () => ds.map((d, i) => ({ ...d, id: i + 1 })),
        getPrimaryDisplay: () => ({ id: 1 }),
        on: () => {},
        off: () => {},
      } as PlacerScreen,
    };
    const changes: boolean[] = [];
    const placer = createOutputPlacer({
      getWindow: () => f.win,
      getEditorBounds: () => editorOnBuiltin,
      screen: f.screen,
      background: true,
      size: SIZE,
      onChange: (st) => changes.push(st.visible),
    });
    expect(placer.place(false).visible).toBe(false); // the start: placed, not shown
    expect(placer.show().visible).toBe(true);
    expect(f.win.showInactive).toHaveBeenCalledTimes(1);
    expect(isOffscreen(f.win.getBounds(), [builtin.bounds, projector.bounds])).toBe(true);
    expect(placer.hide().visible).toBe(false);
    expect(f.win.hide).toHaveBeenCalledTimes(1);
    expect(placer.state().visible).toBe(false);
    expect(placer.toggleFullscreen().visible).toBe(true);
    placer.hide();
    // the on-top checkbox alone does not show it; a new choice does
    expect(placer.set({ choice: { kind: 'beside' }, alwaysOnTop: true }).visible).toBe(false);
    expect(placer.set({ choice: { kind: 'external' }, alwaysOnTop: true }).visible).toBe(true);
    expect(changes).toEqual([false, true, false, true, false, false, true]);
  });
  it('AUTO is the no-override default', () => {
    expect(AUTO).toEqual({ mode: 'auto', displayIndex: null });
  });
});
