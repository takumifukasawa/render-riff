import { describe, expect, it } from 'vitest';
import {
  createBoundedQueue,
  pushBoundedQueue,
  shiftBoundedQueue,
  lengthBoundedQueue,
  toArrayBoundedQueue,
  droppableCountBoundedQueue,
  clearBoundedQueue,
  dropFirstBoundedQueue,
} from './queue';

type Item = { kind: 'frame' | 'control'; id: number };
const frame = (id: number): Item => ({ kind: 'frame', id });
const control = (id: number): Item => ({ kind: 'control', id });

function q(cap: number) {
  return createBoundedQueue<Item>(cap, (x) => x.kind === 'frame');
}

describe('BoundedQueue', () => {
  it('keeps FIFO order while under capacity', () => {
    const b = q(3);
    pushBoundedQueue(b, frame(1));
    pushBoundedQueue(b, frame(2));
    expect(shiftBoundedQueue(b)).toEqual(frame(1));
    expect(shiftBoundedQueue(b)).toEqual(frame(2));
    expect(shiftBoundedQueue(b)).toBeUndefined();
  });

  it('drops the oldest frames when full and reports what it dropped', () => {
    const b = q(2);
    expect(pushBoundedQueue(b, frame(1))).toEqual([]);
    expect(pushBoundedQueue(b, frame(2))).toEqual([]);
    expect(pushBoundedQueue(b, frame(3))).toEqual([frame(1)]);
    expect(pushBoundedQueue(b, frame(4))).toEqual([frame(2)]);
    expect(b.dropped).toBe(2);
    expect(lengthBoundedQueue(b)).toBe(2);
    expect([shiftBoundedQueue(b), shiftBoundedQueue(b)]).toEqual([frame(3), frame(4)]);
  });

  it('never drops control messages and keeps their position', () => {
    const b = q(1);
    pushBoundedQueue(b, frame(1));
    pushBoundedQueue(b, control(100));
    pushBoundedQueue(b, frame(2)); // frame 1 goes, control stays
    pushBoundedQueue(b, control(101));
    pushBoundedQueue(b, frame(3)); // frame 2 goes
    expect(b.dropped).toBe(2);
    expect(toArrayBoundedQueue(b)).toEqual([control(100), control(101), frame(3)]);
  });

  it('control messages do not count toward the frame capacity', () => {
    const b = q(2);
    for (let i = 0; i < 50; i++) pushBoundedQueue(b, control(i));
    pushBoundedQueue(b, frame(1));
    pushBoundedQueue(b, frame(2));
    expect(b.dropped).toBe(0);
    expect(lengthBoundedQueue(b)).toBe(52);
    expect(droppableCountBoundedQueue(b)).toBe(2);
  });

  it('stays bounded over a long burst (memory does not pile up)', () => {
    const b = q(3);
    for (let i = 0; i < 10_000; i++) pushBoundedQueue(b, frame(i));
    expect(lengthBoundedQueue(b)).toBe(3);
    expect(b.dropped).toBe(9_997);
    expect(toArrayBoundedQueue(b).map((x) => x.id)).toEqual([9_997, 9_998, 9_999]);
  });

  it('clear() empties without counting drops', () => {
    const b = q(3);
    pushBoundedQueue(b, frame(1));
    pushBoundedQueue(b, control(2));
    clearBoundedQueue(b);
    expect(lengthBoundedQueue(b)).toBe(0);
    expect(droppableCountBoundedQueue(b)).toBe(0);
    expect(b.dropped).toBe(0);
  });

  it('rejects a non-positive capacity', () => {
    expect(() => q(0)).toThrow();
  });

  it('dropFirst removes the first match and keeps the droppable count right', () => {
    const b = q(4);
    pushBoundedQueue(b, frame(1));
    pushBoundedQueue(b, control(2));
    pushBoundedQueue(b, control(3));
    expect(dropFirstBoundedQueue(b, (i) => i.kind === 'control')).toBe(true);
    expect(toArrayBoundedQueue(b).map((i) => i.id)).toEqual([1, 3]);
    expect(dropFirstBoundedQueue(b, (i) => i.kind === 'frame')).toBe(true);
    expect(droppableCountBoundedQueue(b)).toBe(0);
    expect(dropFirstBoundedQueue(b, (i) => i.id === 9)).toBe(false);
    expect(b.dropped).toBe(0);
  });
});
