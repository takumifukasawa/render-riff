// @vitest-environment jsdom
// V01: the layout save is debounced, and flushed when the page goes away (quit / reload) so the
// last change within the debounce is not lost.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultUiLayoutState, type UiLayoutState } from '../../../shared/ui-layout';
import type { UiLayoutApi } from '../../../shared/preload-api';
import { paletteArgOf } from '../commands/args-schema';
import { execCommand } from '../commands/registry';
import { getWindowCommands } from '../commands/window-commands';
import { createLayoutSaver, flushLayoutSaver, scheduleLayoutSaver } from './layout-saver';
import { useUiLayout } from './useUiLayout';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('layout saver (V01)', () => {
  it('debounces: only the last state is saved, after the delay', () => {
    const save = vi.fn();
    const s = createLayoutSaver(save, 250);
    scheduleLayoutSaver(s, 1);
    vi.advanceTimersByTime(100);
    scheduleLayoutSaver(s, 2);
    vi.advanceTimersByTime(249);
    expect(save).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(2);
  });

  it('flush saves the pending state at once, once; nothing pending: no save', () => {
    const save = vi.fn();
    const s = createLayoutSaver(save, 250);
    flushLayoutSaver(s);
    expect(save).not.toHaveBeenCalled();
    scheduleLayoutSaver(s, 3);
    flushLayoutSaver(s);
    expect(save).toHaveBeenCalledWith(3);
    vi.advanceTimersByTime(1000);
    flushLayoutSaver(s);
    expect(save).toHaveBeenCalledTimes(1);
  });
});

describe('useUiLayout (V01)', () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it('a change is saved on pagehide without waiting for the debounce', async () => {
    const save = vi.fn<(s: UiLayoutState) => Promise<void>>(() => Promise.resolve());
    const api: UiLayoutApi = {
      load: () => Promise.resolve(defaultUiLayoutState()),
      save,
      onFlush: () => () => {},
    };
    let toggle: () => void = () => {};
    function Probe() {
      const ui = useUiLayout(api);
      toggle = ui.toggle;
      return null;
    }
    await act(async () => root.render(createElement(Probe)));
    await act(async () => {}); // the load resolves
    act(() => toggle());
    expect(save).not.toHaveBeenCalled();
    act(() => {
      window.dispatchEvent(new Event('pagehide'));
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0]![0].active).not.toBe(defaultUiLayoutState().active);
    act(() => vi.advanceTimersByTime(1000));
    expect(save).toHaveBeenCalledTimes(1); // not saved twice
  });

  it('MD1: main asks before it quits: a change made just now is saved at once, once', async () => {
    const save = vi.fn<(s: UiLayoutState) => Promise<void>>(() => Promise.resolve());
    let flush: (() => void) | null = null;
    const api: UiLayoutApi = {
      load: () => Promise.resolve(defaultUiLayoutState()),
      save,
      onFlush: (f) => {
        flush = f;
        return () => (flush = null);
      },
    };
    let toggle: () => void = () => {};
    function Probe() {
      toggle = useUiLayout(api).toggle;
      return null;
    }
    await act(async () => root.render(createElement(Probe)));
    flush!(); // nothing changed: nothing written
    expect(save).not.toHaveBeenCalled();
    act(() => {
      toggle();
      flush!(); // before React rendered the change
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0]![0].active).not.toBe(defaultUiLayoutState().active);
    act(() => vi.advanceTimersByTime(1000));
    expect(save).toHaveBeenCalledTimes(1);
    act(() => root.render(null));
    expect(flush).toBeNull();
  });

  it('WS01: command layout.set switches to the named layout (absolute: again = no change)', async () => {
    const save = vi.fn<(s: UiLayoutState) => Promise<void>>(() => Promise.resolve());
    const api: UiLayoutApi = {
      load: () => Promise.resolve(defaultUiLayoutState()),
      save,
      onFlush: () => () => {},
    };
    let active = '';
    function Probe() {
      active = useUiLayout(api).state?.active ?? '';
      return null;
    }
    await act(async () => root.render(createElement(Probe)));
    await act(async () => {});
    expect(active).toBe('production');
    const set = (name: unknown) =>
      act(() => void execCommand(getWindowCommands(), 'layout.set', { name }));
    set('show');
    expect(active).toBe('show');
    set('show');
    expect(active).toBe('show');
    set('nope');
    expect(active).toBe('show');
    set('production');
    expect(active).toBe('production');
    const cmd = getWindowCommands().commands.get('layout.set')!;
    expect(paletteArgOf(cmd.args)?.values).toEqual(['production', 'show']);
  });
});
