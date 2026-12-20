// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { getWindowCommands } from '../commands/window-commands';
import { registerOutputStartCommand } from './output-start';
import { StartOutputButton } from './StartOutputButton';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('OUT2: StartOutputButton', () => {
  it('shows "Start output" and runs output.start on click', () => {
    const show = vi.fn(() => Promise.resolve({}));
    vi.stubGlobal('api', { placement: { show } });
    (window as unknown as { api: unknown }).api = { placement: { show } };
    const off = registerOutputStartCommand(getWindowCommands());
    const el = document.createElement('div');
    const root = createRoot(el);
    act(() => root.render(createElement(StartOutputButton)));
    const b = el.querySelector('[data-testid="start-output"]') as HTMLButtonElement;
    expect(b.textContent).toBe('Start output');
    act(() => b.click());
    expect(show).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
    off();
  });
});
