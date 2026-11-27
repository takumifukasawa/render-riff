import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_PLACEMENT, type PlacementSettings } from '../shared/output-placement';
import {
  createOutputPlacer,
  decidePlacement,
  displayChoices,
  parsePlacementFile,
  serializePlacement,
  type PlaceDisplay,
  type PlacementInput,
  type PlacerScreen,
} from './output-placement';
import { isOffscreen } from './window-options';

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
    let list = ds;
    const screen: PlacerScreen = {
      getAllDisplays: () => list.map((d, i) => ({ ...d, id: i + 1 })),
      getPrimaryDisplay: () => ({ id: 1 }),
      on: (ev, cb) => {
        handlers[ev] = cb;
      },
    };
    let visible = false;
    const win = {
      isDestroyed: () => false,
      isVisible: () => visible,
      setBounds: vi.fn(),
      showInactive: vi.fn(() => {
        visible = true;
      }),
      setAlwaysOnTop: vi.fn(),
      setVisibleOnAllWorkspaces: vi.fn(),
    };
    return {
      screen,
      win,
      handlers,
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
    expect(f.win.showInactive).not.toHaveBeenCalled(); // set() never shows by itself

    f.setDisplays([builtin]);
    f.handlers['display-removed']!();
    expect(placer.state()).toMatchObject({ target: 'beside', fellBack: true });
    expect(f.win.setAlwaysOnTop).toHaveBeenLastCalledWith(false, undefined);

    f.setDisplays([builtin, projector]);
    f.handlers['display-added']!();
    expect(placer.state()).toMatchObject({ target: 'display', displayIndex: 1 });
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
