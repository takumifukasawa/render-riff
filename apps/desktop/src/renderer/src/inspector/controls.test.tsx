// @vitest-environment jsdom
// R6: the inspector's Segmented (kit/vernia-ui radiogroup) passes the picked value to onPick,
// numbers round-trip, a click on the chosen one reports nothing, disabled blocks it; Toggle is a
// switch that calls onClick (callers write !on) and keeps testId / disabled.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Segmented, Toggle } from './controls';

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
});
const q = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;

describe('Segmented', () => {
  it('marks the value (aria-checked) and passes the picked option to onPick', () => {
    const onPick = vi.fn();
    act(() =>
      root.render(
        <Segmented
          options={['scene', 'post']}
          value="scene"
          onPick={onPick}
          testId={(v) => `pl-${v}`}
          title={(v) => `tip ${v}`}
        />,
      ),
    );
    expect(host.querySelector('[role="radiogroup"]')).not.toBeNull();
    expect(q('pl-scene').getAttribute('aria-checked')).toBe('true');
    expect(q('pl-post').getAttribute('aria-checked')).toBe('false');
    expect(q('pl-post').title).toBe('tip post');
    act(() => q('pl-scene').click());
    expect(onPick).not.toHaveBeenCalled();
    act(() => q('pl-post').click());
    expect(onPick).toHaveBeenCalledWith('post');
  });

  it('keeps number options as numbers; no value leaves all unchosen', () => {
    const onPick = vi.fn();
    act(() =>
      root.render(
        <Segmented
          options={[1, 2, 4]}
          value={undefined}
          onPick={onPick}
          label={(v) => `x${v}`}
          testId={(v) => `s-${v}`}
        />,
      ),
    );
    expect(q('s-2').textContent).toBe('x2');
    expect(host.querySelectorAll('[aria-checked="true"]').length).toBe(0);
    act(() => q('s-4').click());
    expect(onPick).toHaveBeenCalledWith(4);
  });

  it('disabled: no pick', () => {
    const onPick = vi.fn();
    act(() =>
      root.render(
        <Segmented options={['a', 'b']} value="a" onPick={onPick} testId={(v) => v} disabled />,
      ),
    );
    act(() => q('b').click());
    expect(onPick).not.toHaveBeenCalled();
  });
});

describe('Toggle', () => {
  it('is a switch: aria-checked mirrors on, a click calls onClick', () => {
    const onClick = vi.fn();
    act(() => root.render(<Toggle on={false} onClick={onClick} testId="t" title="Enabled" />));
    expect(q('t').getAttribute('role')).toBe('switch');
    expect(q('t').getAttribute('aria-checked')).toBe('false');
    act(() => q('t').click());
    expect(onClick).toHaveBeenCalledTimes(1);
    act(() => root.render(<Toggle on onClick={onClick} testId="t" />));
    expect(q('t').getAttribute('aria-checked')).toBe('true');
  });

  it('disabled: no click', () => {
    const onClick = vi.fn();
    act(() => root.render(<Toggle on onClick={onClick} testId="t" disabled />));
    act(() => q('t').click());
    expect(onClick).not.toHaveBeenCalled();
  });
});
