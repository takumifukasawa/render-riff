// @vitest-environment jsdom
// NumberField (vernia-ui inside, K2 of DG6) maps vernia-ui's NumberField (onChange + onDragStart /
// onDragEnd) onto the kit callbacks: one transaction per drag / per typed entry, Escape cancels and
// is claimed (FX1), a lost capture ends the drag (R412) or goes to onDragLost (Record mode, 0031 D6).
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { escapeClaimed } from './escape-claims';
import { NumberField, type NumberFieldProps } from './NumberField';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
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
const key = (k: string) =>
  new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true });

/** The kit owner's log: callback names in order (onDrag / onSubmit with their value). */
function mount(extra: Partial<NumberFieldProps> = {}) {
  const log: string[] = [];
  const at =
    (name: string) =>
    (v?: number): void =>
      void log.push(v === undefined ? name : `${name}(${v})`);
  let value = extra.value ?? 1;
  const props = (): NumberFieldProps => ({
    step: 0.01,
    precision: 3,
    label: 'Position x',
    testId: 'f',
    onDragStart: at('start'),
    onDrag: (v) => {
      at('drag')(v);
      value = v;
      render();
    },
    onDragEnd: at('end'),
    onDragCancel: at('cancel'),
    onSubmit: (v) => {
      at('submit')(v);
      value = v;
      render();
    },
    ...extra,
    value,
  });
  const render = () => root.render(createElement(NumberField, props()));
  act(render);
  const el = () => host.querySelector<HTMLElement>('[data-testid="f"]')!;
  const fire = (target: HTMLElement, e: Event) => act(() => void target.dispatchEvent(e));
  const drag = (to: number) => {
    fire(el(), pointer('pointerdown', 0));
    fire(el(), pointer('pointermove', to / 2));
    fire(el(), pointer('pointermove', to));
  };
  return { el, log, fire, drag, value: () => value };
}

describe('NumberField: the kit contract over vernia-ui', () => {
  it('the test id, value and read-only state sit on the spinbutton', () => {
    const { el } = mount({ value: 2.5 });
    expect(el().getAttribute('role')).toBe('spinbutton');
    expect(el().getAttribute('aria-valuenow')).toBe('2.5');
    expect(el().getAttribute('aria-disabled')).not.toBe('true');
    // the theme root is <html> (main.tsx, kit/vernia-theme.ts), not the field's wrapper
    expect(el().closest('.rr-vernia')?.classList.contains('vn')).toBe(false);
    act(() => root.unmount());
    root = createRoot(host);
    expect(mount({ disabled: true }).el().getAttribute('aria-disabled')).toBe('true');
  });

  it('a drag: start, drag..., end (released)', () => {
    const { el, log, fire, drag } = mount();
    drag(30);
    expect(escapeClaimed()).toBe(true); // Escape is the drag's cancel, not a deselect (FX1)
    fire(el(), pointer('pointerup', 30));
    expect(log[0]).toBe('start');
    expect(log.at(-1)).toBe('end');
    const drags = log.slice(1, -1);
    expect(drags.length).toBeGreaterThan(0);
    expect(drags.every((l) => l.startsWith('drag('))).toBe(true);
    expect(escapeClaimed()).toBe(false);
  });

  it('Escape mid-drag: the owner gets the start value and one cancel', () => {
    const { el, log, fire, drag, value } = mount({ value: 1 });
    drag(30);
    expect(value()).not.toBe(1);
    fire(el(), key('Escape'));
    expect(log.filter((l) => l === 'cancel')).toHaveLength(1);
    expect(log.at(-1)).toBe('cancel');
    expect(log.at(-2)).toBe('drag(1)');
    expect(log).not.toContain('end');
    expect(value()).toBe(1);
  });

  it('a lost pointer capture: onDragLost when given (Record mode), else onDragEnd (R412)', () => {
    const lost = vi.fn();
    const a = mount({ onDragLost: lost });
    a.drag(30);
    a.fire(a.el(), pointer('lostpointercapture', 30));
    expect(lost).toHaveBeenCalledTimes(1);
    expect(a.log).not.toContain('end');
    act(() => root.unmount());
    root = createRoot(host);
    const b = mount();
    b.drag(30);
    b.fire(b.el(), pointer('lostpointercapture', 30));
    expect(b.log.at(-1)).toBe('end');
  });

  it('keys and a typed value are one submit each (no drag callbacks)', () => {
    const { el, log, fire } = mount({ value: 1 });
    fire(el(), key('ArrowUp'));
    expect(log).toEqual(['submit(1.1)']);
    // a click without a move types; the test id follows the input
    fire(el(), pointer('pointerdown', 0));
    fire(el(), pointer('pointerup', 0));
    const input = el() as HTMLInputElement;
    expect(input.tagName).toBe('INPUT');
    expect(input.getAttribute('data-typing')).toBe('true');
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      set.call(input, '7');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    fire(input, key('Enter'));
    expect(log).toEqual(['submit(1.1)', 'submit(7)']);
    expect(el().getAttribute('role')).toBe('spinbutton');
    // the same value typed again is not an edit (as the kit field)
    fire(el(), key('Enter'));
    fire(el(), key('Enter'));
    expect(log).toHaveLength(2);
  });

  it('the lostpointercapture that follows a normal pointerup changes nothing (R412)', () => {
    const { el, log, fire, drag } = mount();
    drag(30);
    fire(el(), pointer('pointerup', 30));
    fire(el(), pointer('lostpointercapture', 30));
    expect(log.filter((l) => l === 'end')).toHaveLength(1);
    expect(log).not.toContain('cancel');
  });

  it('unchanged-value submits are dropped; nothing edits while read-only', () => {
    const { el, log, fire } = mount({ value: 1, disabled: true });
    fire(el(), key('ArrowUp'));
    expect(log).toEqual([]);
  });
});

describe('NumberField: reset (defaultValue + onReset)', () => {
  const dbl = () => new MouseEvent('dblclick', { bubbles: true, cancelable: true });
  /** A real double-click: two clicks (the first opens the text), then `dblclick`. */
  const doubleClick = (f: ReturnType<typeof mount>) => {
    f.fire(f.el(), pointer('pointerdown', 0));
    f.fire(f.el(), pointer('pointerup', 0));
    expect(f.el().tagName).toBe('INPUT');
    f.fire(f.el(), dbl());
  };
  const withReset = (extra: Partial<NumberFieldProps> = {}) => {
    const onReset = vi.fn();
    return { onReset, ...mount({ value: 1, defaultValue: 3, onReset, ...extra }) };
  };

  it('double-click, Backspace and Delete call onReset alone; typing stays closed', () => {
    const f = withReset();
    doubleClick(f);
    expect(f.el().getAttribute('role')).toBe('spinbutton');
    f.fire(f.el(), key('Backspace'));
    f.fire(f.el(), key('Delete'));
    expect(f.onReset).toHaveBeenCalledTimes(3);
    expect(f.log).toEqual([]);
  });

  it('an edit that lands on the default is a submit, after a reset too', () => {
    const f = withReset({ defaultValue: 1.1 });
    f.fire(f.el(), key('Backspace'));
    f.fire(f.el(), key('ArrowUp'));
    expect(f.onReset).toHaveBeenCalledTimes(1);
    expect(f.log).toEqual(['submit(1.1)']);
  });

  it('while typing Backspace / Delete are the text’s; a drag is unchanged', () => {
    const f = withReset();
    f.fire(f.el(), key('Enter'));
    f.fire(f.el(), key('Backspace'));
    f.fire(f.el(), key('Delete'));
    expect(f.el().tagName).toBe('INPUT');
    f.fire(f.el(), key('Escape'));
    f.drag(30);
    f.fire(f.el(), key('Backspace'));
    f.fire(f.el(), pointer('pointerup', 30));
    expect(f.log[0]).toBe('start');
    expect(f.log.at(-1)).toBe('end');
    expect(f.onReset).not.toHaveBeenCalled();
  });

  it('nothing when the value is the default, when disabled, or without a default', () => {
    for (const extra of [{ defaultValue: 1 }, { disabled: true }, { defaultValue: undefined }]) {
      const f = withReset(extra);
      f.fire(f.el(), key('Backspace'));
      f.fire(f.el(), dbl());
      expect([f.onReset.mock.calls.length, f.log]).toEqual([0, []]);
      act(() => root.unmount());
      root = createRoot(host);
    }
  });

  it('without onReset the default is submitted', () => {
    const f = mount({ value: 1, defaultValue: 3 });
    f.fire(f.el(), key('Delete'));
    expect(f.log).toEqual(['submit(3)']);
  });
});

describe('NumberField: tip', () => {
  it('shows the tip through the kit Tooltip (data-tip on the wrapper); none without it', () => {
    const { el } = mount({ tip: 'Offset from the origin' });
    expect(el().closest('.rr-vernia')?.getAttribute('data-tip')).toBe('Offset from the origin');
    act(() => root.unmount());
    root = createRoot(host);
    const plain = mount();
    expect(plain.el().closest('.rr-vernia')?.hasAttribute('data-tip')).toBe(false);
  });
});
