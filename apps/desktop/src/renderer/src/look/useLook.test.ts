// @vitest-environment jsdom
import { createElement, act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { execCommand } from '../commands/registry';
import { getWindowCommands, useKeymap } from '../commands/window-commands';
import { Stage } from '../layout/Stage';
import { DEFAULT_LOOK, type Look } from '../../../shared/project-look';
import { PRESETS, presetToCssVars } from './presets';
import { SAVE_DELAY_MS, useLook } from './useLook';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Probe() {
  useKeymap('editor'); // the editor window's dispatcher (App.tsx)
  const look = useLook();
  return createElement(Stage, {
    mode: look.mode,
    visual: createElement('i'),
    editor: createElement('b'),
  });
}

const key = (init: KeyboardEventInit) =>
  act(() => {
    window.dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }),
    );
  });

describe('useLook (commands, keys through the editor keymap)', () => {
  afterEach(() => {
    vi.useRealTimers();
    delete (window as { api?: unknown }).api;
    document.body.innerHTML = '';
    document.documentElement.removeAttribute('style');
    localStorage.clear();
  });

  it('Cmd/Ctrl+Shift+L toggles layout; Cmd/Ctrl+N switches preset live', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    act(() => root.render(createElement(Probe)));
    const layout = () => host.querySelector('[data-layout]')?.getAttribute('data-layout');
    expect(layout()).toBe('overlay');
    key({ key: 'L', metaKey: true, shiftKey: true });
    expect(layout()).toBe('split');
    key({ key: 'l', ctrlKey: true, shiftKey: true });
    expect(layout()).toBe('overlay');

    key({ key: '2', metaKey: true });
    const second = PRESETS[1];
    expect(second).toBeDefined();
    if (!second) return;
    expect(document.documentElement.style.getPropertyValue('--vj-font-size')).toBe(
      presetToCssVars(second)['--vj-font-size'],
    );
    // the keys work while the code editor (a contenteditable) has focus: capture phase
    const cm = document.createElement('div');
    cm.contentEditable = 'true';
    document.body.append(cm);
    const swallow = (e: Event) => e.stopPropagation();
    cm.addEventListener('keydown', swallow);
    act(() => {
      cm.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'L',
          metaKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(layout()).toBe('split');
    act(() => root.unmount());
  });

  it('V02: look.preset also takes { id } (the inspector picker runs the same command as the keys)', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    act(() => root.render(createElement(Probe)));
    const third = PRESETS[2]!;
    let ran = false;
    act(() => {
      ran = execCommand(getWindowCommands(), 'look.preset', { id: third.id });
    });
    expect(ran).toBe(true);
    expect(document.documentElement.style.getPropertyValue('--vj-font-size')).toBe(
      presetToCssVars(third)['--vj-font-size'],
    );
    // an unknown id is a disabled command (nothing runs)
    expect(execCommand(getWindowCommands(), 'look.preset', { id: 'nope' })).toBe(false);
    act(() => root.unmount());
  });
});

describe("useLook: the look is the project's (UI06)", () => {
  const fontSize = () => document.documentElement.style.getPropertyValue('--vj-font-size');
  type Hook = ReturnType<typeof useLook>;
  let hook: Hook | null = null;
  let mounted: ReturnType<typeof createRoot> | null = null;
  function Grab() {
    const h = useLook();
    useEffect(() => {
      hook = h;
    });
    return null;
  }
  const mount = (stored: Look | null) => {
    const saved: Look[] = [];
    (window as unknown as { api: unknown }).api = {
      project: {
        look: {
          get: () => Promise.resolve(stored ?? { ...DEFAULT_LOOK }),
          set: (l: Look) => {
            saved.push(l);
            return Promise.resolve({ look: l, problem: null });
          },
        },
      },
    };
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    act(() => root.render(createElement(Grab)));
    mounted = root;
    return { saved, root };
  };
  const settle = () => act(async () => {});

  afterEach(() => {
    vi.useRealTimers();
    act(() => mounted?.unmount());
    mounted = null;
    delete (window as { api?: unknown }).api;
    document.documentElement.removeAttribute('style');
    document.body.innerHTML = '';
    hook = null;
  });

  it('a project with no stored look shows Dense (12 px)', async () => {
    mount(null);
    await settle();
    expect(fontSize()).toBe('12px');
    expect(hook?.look).toEqual(DEFAULT_LOOK);
    expect(hook?.presetId).toBe('project');
  });

  it('shows the stored look of the project', async () => {
    mount({ ...DEFAULT_LOOK, fontSize: 30 });
    await settle();
    expect(fontSize()).toBe('30px');
  });

  it('an edit shows at once and is saved once, after the delay', async () => {
    vi.useFakeTimers();
    const { saved } = mount(null);
    await settle();
    act(() => hook?.editLook({ fontSize: 20 }));
    act(() => hook?.editLook({ fontSize: 21 }));
    expect(fontSize()).toBe('21px');
    expect(saved).toHaveLength(0);
    await act(async () => {
      vi.advanceTimersByTime(SAVE_DELAY_MS + 1);
    });
    expect(saved).toEqual([{ ...DEFAULT_LOOK, fontSize: 21 }]);
  });

  it('a pending edit is saved when the editor goes away', async () => {
    vi.useFakeTimers();
    const { saved, root } = mount(null);
    await settle();
    act(() => hook?.editLook({ opacity: 0.5 }));
    act(() => root.unmount());
    mounted = null;
    expect(saved).toEqual([{ ...DEFAULT_LOOK, opacity: 0.5 }]);
  });

  it('Start from copies the preset values into the project look and saves them', async () => {
    vi.useFakeTimers();
    const { saved } = mount(null);
    await settle();
    act(() => hook?.startFrom('glow'));
    expect(hook?.look.fg).toBe('#d6fff0');
    expect(fontSize()).toBe('20px');
    await act(async () => {
      vi.advanceTimersByTime(SAVE_DELAY_MS + 1);
    });
    expect(saved[0]).toMatchObject({ fg: '#d6fff0', fontSize: 20, textShadow: 'glow' });
  });

  it('a preset command is a show cue: shown, never saved; "project" and edits drop it', async () => {
    vi.useFakeTimers();
    const { saved } = mount({ ...DEFAULT_LOOK, fontSize: 30 });
    await settle();
    act(() => {
      execCommand(getWindowCommands(), 'look.preset', { id: 'clear' });
    });
    expect(fontSize()).toBe('16px');
    expect(hook?.presetId).toBe('clear');
    await act(async () => {
      vi.advanceTimersByTime(SAVE_DELAY_MS * 4);
    });
    expect(saved).toHaveLength(0);
    act(() => {
      execCommand(getWindowCommands(), 'look.preset', { id: 'project' });
    });
    expect(fontSize()).toBe('30px');
    act(() => {
      execCommand(getWindowCommands(), 'look.preset', { id: 'glow' });
    });
    act(() => hook?.editLook({ fontSize: 31 }));
    expect(hook?.presetId).toBe('project');
    expect(fontSize()).toBe('31px');
  });
});
