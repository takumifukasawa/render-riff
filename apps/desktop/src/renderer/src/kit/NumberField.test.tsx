// @vitest-environment jsdom
// R412: a number field's drag-scrub ends (keeps what was done, one transaction closed) when the
// pointer capture is taken away without a pointerup / pointercancel, as the gizmo does
// (scene-view-input.ts `onLost`); later moves edit nothing.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NumberField, type NumberFieldProps } from './NumberField';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  // jsdom has no pointer capture
  Element.prototype.setPointerCapture ??= () => {};
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const pointer = (type: string, clientX: number) => {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, button: 0 });
  Object.defineProperty(e, 'pointerId', { value: 1 });
  return e;
};

function mount(extra: Partial<NumberFieldProps> = {}) {
  const calls = {
    onDragStart: vi.fn(),
    onDrag: vi.fn(),
    onDragEnd: vi.fn(),
    onDragCancel: vi.fn(),
    onSubmit: vi.fn(),
  };
  const props: NumberFieldProps = {
    value: 0,
    step: 0.1,
    precision: 2,
    label: 'Position x',
    testId: 'f',
    ...calls,
    ...extra,
  };
  act(() => root.render(createElement(NumberField, props)));
  const el = host.querySelector<HTMLElement>('[data-testid="f"]')!;
  const fire = (e: Event) => act(() => void el.dispatchEvent(e));
  return { el, calls, fire };
}

describe('NumberField drag (R412)', () => {
  it('lostpointercapture mid-drag ends the drag once; later moves do nothing', () => {
    const { calls, fire } = mount();
    fire(pointer('pointerdown', 0));
    fire(pointer('pointermove', 20));
    fire(pointer('pointermove', 30));
    expect(calls.onDragStart).toHaveBeenCalledTimes(1);
    expect(calls.onDrag).toHaveBeenCalledTimes(2);
    fire(pointer('lostpointercapture', 30));
    expect(calls.onDragEnd).toHaveBeenCalledTimes(1);
    expect(calls.onDragCancel).not.toHaveBeenCalled();
    fire(pointer('pointermove', 60));
    fire(pointer('pointerup', 60));
    expect(calls.onDrag).toHaveBeenCalledTimes(2);
    expect(calls.onDragEnd).toHaveBeenCalledTimes(1);
  });

  it('with onDragLost (a record drag, 0031 D6) the lost capture goes there, not to onDragEnd', () => {
    const onDragLost = vi.fn();
    const { calls, fire } = mount({ onDragLost });
    fire(pointer('pointerdown', 0));
    fire(pointer('pointermove', 20));
    fire(pointer('lostpointercapture', 20));
    expect(onDragLost).toHaveBeenCalledTimes(1);
    expect(calls.onDragEnd).not.toHaveBeenCalled();
    fire(pointer('pointerup', 20));
    expect(calls.onDragEnd).not.toHaveBeenCalled();
  });

  it('the lostpointercapture that follows a normal pointerup changes nothing', () => {
    const { calls, fire } = mount();
    fire(pointer('pointerdown', 0));
    fire(pointer('pointermove', 20));
    fire(pointer('pointerup', 20));
    fire(pointer('lostpointercapture', 20));
    expect(calls.onDragEnd).toHaveBeenCalledTimes(1);
  });

  it('lost before the drag threshold: no drag, no typing', () => {
    const { el, calls, fire } = mount();
    fire(pointer('pointerdown', 0));
    fire(pointer('lostpointercapture', 0));
    fire(pointer('pointerup', 0));
    expect(calls.onDragStart).not.toHaveBeenCalled();
    expect(calls.onDragEnd).not.toHaveBeenCalled();
    expect(el.getAttribute('data-typing')).toBeNull();
    expect(host.querySelector('input')).toBeNull();
  });
});
