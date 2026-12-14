// @vitest-environment jsdom
// CE-kit (decision 0033 U1): the Dope | Curves toggle pair: one group, aria-pressed on the current
// mode, a click on the other mode reports it, a click on the current one reports nothing.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TimelineModeToggle } from './index';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = '';
});
const btn = (m: string) => host.querySelector<HTMLElement>(`[data-mode="${m}"]`)!;

describe('TimelineModeToggle', () => {
  it.each([
    ['dope', 'true', 'false'],
    ['curves', 'false', 'true'],
  ] as const)('mode %s: aria-pressed dope=%s curves=%s', (mode, d, c) => {
    act(() => root.render(<TimelineModeToggle mode={mode} onMode={() => {}} />));
    expect(host.querySelector('[role="group"]')?.getAttribute('aria-label')).toBe('Timeline view');
    expect(btn('dope').getAttribute('aria-pressed')).toBe(d);
    expect(btn('curves').getAttribute('aria-pressed')).toBe(c);
    expect(btn('dope').textContent).toBe('Dope');
    expect(btn('curves').textContent).toBe('Curves');
  });

  it('a click on the other mode reports it; on the current mode nothing', () => {
    const on = vi.fn();
    act(() => root.render(<TimelineModeToggle mode="dope" onMode={on} />));
    act(() => btn('dope').click());
    expect(on).not.toHaveBeenCalled();
    act(() => btn('curves').click());
    expect(on).toHaveBeenCalledWith('curves');
  });

  it('a disabled pair does not report', () => {
    const on = vi.fn();
    act(() => root.render(<TimelineModeToggle mode="dope" onMode={on} disabled />));
    act(() => btn('curves').click());
    expect(on).not.toHaveBeenCalled();
  });
});
