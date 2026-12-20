// @vitest-environment jsdom
// CE-kit (decision 0033 U1): the Dope | Curves toggle pair: one radiogroup, aria-checked on the current
// mode, a click on the other mode reports it, a click on the current one reports nothing.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TimelineModeToggle, TimelineUnitToggle } from './index';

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
  ] as const)('mode %s: aria-checked dope=%s curves=%s', (mode, d, c) => {
    act(() => root.render(<TimelineModeToggle mode={mode} onMode={() => {}} />));
    expect(host.querySelector('[role="radiogroup"]')?.getAttribute('aria-label')).toBe(
      'Timeline view',
    );
    expect(btn('dope').getAttribute('aria-checked')).toBe(d);
    expect(btn('curves').getAttribute('aria-checked')).toBe(c);
    expect(btn('dope').textContent).toBe('Dope');
    expect(btn('curves').textContent).toBe('Curves');
    expect(btn('dope').title).toBe('Dope sheet: clips and keys');
    expect(btn('curves').title).toBe('Curve editor: values over time');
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

// CA0 (decision 0037 §4.3): the Frames | Beats pair, same rules as Dope | Curves
describe('TimelineUnitToggle', () => {
  const unitBtn = (u: string) => host.querySelector<HTMLElement>(`[data-unit="${u}"]`)!;

  it('one radiogroup, aria-checked on the current unit; a click on the other unit reports it', () => {
    const on = vi.fn();
    act(() => root.render(<TimelineUnitToggle unit="frames" onUnit={on} />));
    expect(host.querySelector('[role="radiogroup"]')?.getAttribute('aria-label')).toBe('Time unit');
    expect(unitBtn('frames').getAttribute('aria-checked')).toBe('true');
    expect(unitBtn('beats').getAttribute('aria-checked')).toBe('false');
    expect(unitBtn('frames').textContent).toBe('Frames');
    expect(unitBtn('beats').textContent).toBe('Beats');
    act(() => unitBtn('frames').click());
    expect(on).not.toHaveBeenCalled();
    act(() => unitBtn('beats').click());
    expect(on).toHaveBeenCalledWith('beats');
  });

  it('disabled (no tempo): reports nothing', () => {
    const on = vi.fn();
    act(() =>
      root.render(
        <TimelineUnitToggle unit="frames" onUnit={on} disabled disabledTip="Set a tempo" />,
      ),
    );
    expect(unitBtn('beats').hasAttribute('disabled')).toBe(true);
    expect(unitBtn('beats').title).toBe('Set a tempo');
    act(() => unitBtn('beats').click());
    expect(on).not.toHaveBeenCalled();
  });
});
