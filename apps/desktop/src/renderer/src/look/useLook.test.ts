// @vitest-environment jsdom
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { execCommand } from '../commands/registry';
import { getWindowCommands, useKeymap } from '../commands/window-commands';
import { Stage } from '../layout/Stage';
import { PRESETS, presetToCssVars } from './presets';
import { useLook } from './useLook';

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
    expect(localStorage.getItem('vj.preset')).toBe(second.id);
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
    expect(localStorage.getItem('vj.preset')).toBe(third.id);
    // an unknown id is a disabled command (nothing runs)
    expect(execCommand(getWindowCommands(), 'look.preset', { id: 'nope' })).toBe(false);
    act(() => root.unmount());
  });
});
