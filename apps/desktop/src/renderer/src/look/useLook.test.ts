// @vitest-environment jsdom
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { Stage } from '../layout/Stage';
import { PRESETS, presetToCssVars } from './presets';
import { useLook } from './useLook';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Probe() {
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

describe('useLook (shortcuts wired to the DOM)', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    document.documentElement.removeAttribute('style');
    localStorage.clear();
  });

  it('Cmd/Ctrl+Shift+M toggles layout; Cmd/Ctrl+N switches preset live', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    act(() => root.render(createElement(Probe)));
    const layout = () => host.querySelector('[data-layout]')?.getAttribute('data-layout');
    expect(layout()).toBe('overlay');
    key({ key: 'M', metaKey: true, shiftKey: true });
    expect(layout()).toBe('split');
    key({ key: 'm', ctrlKey: true, shiftKey: true });
    expect(layout()).toBe('overlay');

    key({ key: '2', metaKey: true });
    const second = PRESETS[1];
    expect(second).toBeDefined();
    if (!second) return;
    expect(document.documentElement.style.getPropertyValue('--vj-font-size')).toBe(
      presetToCssVars(second)['--vj-font-size'],
    );
    expect(localStorage.getItem('vj.preset')).toBe(second.id);
    act(() => root.unmount());
  });
});
