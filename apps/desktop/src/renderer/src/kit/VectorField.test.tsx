// @vitest-environment jsdom
// VectorField (vernia-ui inside, K6 of DG6): the kit contract per vector. A drag of one axis is one
// start / end pair carrying the axis index; a locked change moves several components in ONE drag /
// ONE submit; Escape cancels and is claimed; test ids `<id>-<axis>` follow the fields.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { escapeClaimed } from './escape-claims';
import { VectorField, type VectorFieldProps } from './VectorField';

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

function mount(extra: Partial<VectorFieldProps> = {}) {
  const log: string[] = [];
  let value = extra.value ?? [1, 2, 4];
  const props = (): VectorFieldProps => ({
    axes: ['x', 'y', 'z'],
    step: 0.01,
    precision: 3,
    label: 'Scale',
    testId: 'v',
    onDragStart: (i) => void log.push(`start(${i})`),
    onDrag: (n, i) => {
      log.push(`drag(${i}:${n.join(',')})`);
      value = n;
      render();
    },
    onDragEnd: () => void log.push('end'),
    onDragCancel: () => void log.push('cancel'),
    onSubmit: (n, i) => {
      log.push(`submit(${i}:${n.join(',')})`);
      value = n;
      render();
    },
    ...extra,
    value,
  });
  const render = () => root.render(createElement(VectorField, props()));
  act(render);
  const el = (axis: string) => host.querySelector<HTMLElement>(`[data-testid="v-${axis}"]`)!;
  const fire = (t: HTMLElement, e: Event) => act(() => void t.dispatchEvent(e));
  const drag = (axis: string, to: number) => {
    fire(el(axis), pointer('pointerdown', 0));
    fire(el(axis), pointer('pointermove', to / 2));
    fire(el(axis), pointer('pointermove', to));
  };
  return { el, log, fire, drag, value: () => value };
}

describe('VectorField: the kit contract over vernia-ui', () => {
  it('each field carries `<testId>-<axis>` and its value', () => {
    const { el } = mount();
    expect(['x', 'y', 'z'].map((a) => el(a).getAttribute('aria-valuenow'))).toEqual([
      '1',
      '2',
      '4',
    ]);
    expect(el('x').getAttribute('role')).toBe('spinbutton');
  });

  it('a drag of one axis: start(index), drags with the whole vector, one end', () => {
    const { el, log, fire, drag } = mount();
    drag('y', 30);
    expect(escapeClaimed()).toBe(true);
    fire(el('y'), pointer('pointerup', 30));
    expect(log[0]).toBe('start(1)');
    expect(log.at(-1)).toBe('end');
    expect(log.filter((l) => l.startsWith('start'))).toHaveLength(1);
    expect(log.slice(1, -1).every((l) => /^drag\(1:1,[\d.]+,4\)$/.test(l))).toBe(true);
    expect(escapeClaimed()).toBe(false);
  });

  it('Escape mid-drag: one cancel, the start value restored', () => {
    const { el, log, fire, drag, value } = mount();
    drag('x', 30);
    fire(el('x'), key('Escape'));
    expect(log.filter((l) => l === 'cancel')).toHaveLength(1);
    expect(log).not.toContain('end');
    expect(value()).toEqual([1, 2, 4]);
  });

  it('a locked drag moves all components in one drag (one start, one end)', () => {
    const { el, log, fire, drag, value } = mount({ lock: true });
    drag('x', 30);
    fire(el('x'), pointer('pointerup', 30));
    const [x, y, z] = value();
    expect(x).not.toBe(1);
    expect(y! / x!).toBeCloseTo(2, 5);
    expect(z! / x!).toBeCloseTo(4, 5);
    expect(log.filter((l) => l.startsWith('start'))).toEqual(['start(0)']);
    expect(log.filter((l) => l === 'end')).toHaveLength(1);
  });

  it('a locked key step is one submit carrying the whole vector', () => {
    const { el, log, fire } = mount({ lock: true });
    fire(el('x'), key('ArrowUp'));
    expect(log).toHaveLength(1);
    expect(log[0]).toMatch(/^submit\(0:1\.1,2\.2,4\.4\)$/);
  });

  it('keys without a lock: one submit of one axis; read-only edits nothing', () => {
    const a = mount();
    a.fire(a.el('z'), key('ArrowUp'));
    expect(a.log).toEqual(['submit(2:1,2,4.1)']);
    act(() => root.unmount());
    root = createRoot(host);
    const b = mount({ disabled: true });
    b.fire(b.el('z'), key('ArrowUp'));
    expect(b.log).toEqual([]);
  });

  it('a lost pointer capture: onDragLost when given (Record mode), else onDragEnd (R412)', () => {
    const a = mount({ onDragLost: () => void a.log.push('lost') });
    a.drag('x', 30);
    a.fire(a.el('x'), pointer('lostpointercapture', 30));
    expect(a.log.filter((l) => l === 'lost')).toHaveLength(1);
    expect(a.log).not.toContain('end');
    expect(escapeClaimed()).toBe(false);
    act(() => root.unmount());
    root = createRoot(host);
    const b = mount();
    b.drag('x', 30);
    b.fire(b.el('x'), pointer('lostpointercapture', 30));
    expect(b.log.filter((l) => l === 'end')).toHaveLength(1);
    expect(b.log).not.toContain('lost');
  });

  it('unmounting mid-drag releases the Escape claim and closes no transaction twice', () => {
    const { log, drag } = mount();
    drag('x', 30);
    expect(escapeClaimed()).toBe(true);
    act(() => root.unmount());
    expect(escapeClaimed()).toBe(false);
    // vernia-ui closes the open drag on unmount: exactly one end, no cancel
    expect(log.filter((l) => l === 'end')).toHaveLength(1);
    expect(log).not.toContain('cancel');
    root = createRoot(host); // afterEach unmounts again
  });

  it('a locked drag + Escape: one cancel, no end, every component back at its start value', () => {
    const { el, log, fire, drag, value } = mount({ lock: true });
    drag('x', 30);
    expect(value()[0]).not.toBe(1);
    fire(el('x'), key('Escape'));
    expect(log.filter((l) => l.startsWith('start'))).toEqual(['start(0)']);
    expect(log.filter((l) => l === 'cancel')).toHaveLength(1);
    expect(log).not.toContain('end');
    expect(value()).toEqual([1, 2, 4]);
    expect(escapeClaimed()).toBe(false);
  });
});
