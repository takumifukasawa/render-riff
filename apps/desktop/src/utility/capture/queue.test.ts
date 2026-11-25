import { describe, expect, it } from 'vitest';
import { BoundedQueue } from './queue';

type Item = { kind: 'frame' | 'control'; id: number };
const frame = (id: number): Item => ({ kind: 'frame', id });
const control = (id: number): Item => ({ kind: 'control', id });

function q(cap: number) {
  return new BoundedQueue<Item>(cap, (x) => x.kind === 'frame');
}

describe('BoundedQueue', () => {
  it('keeps FIFO order while under capacity', () => {
    const b = q(3);
    b.push(frame(1));
    b.push(frame(2));
    expect(b.shift()).toEqual(frame(1));
    expect(b.shift()).toEqual(frame(2));
    expect(b.shift()).toBeUndefined();
  });

  it('drops the oldest frames when full and reports what it dropped', () => {
    const b = q(2);
    expect(b.push(frame(1))).toEqual([]);
    expect(b.push(frame(2))).toEqual([]);
    expect(b.push(frame(3))).toEqual([frame(1)]);
    expect(b.push(frame(4))).toEqual([frame(2)]);
    expect(b.dropped).toBe(2);
    expect(b.length).toBe(2);
    expect([b.shift(), b.shift()]).toEqual([frame(3), frame(4)]);
  });

  it('never drops control messages and keeps their position', () => {
    const b = q(1);
    b.push(frame(1));
    b.push(control(100));
    b.push(frame(2)); // frame 1 goes, control stays
    b.push(control(101));
    b.push(frame(3)); // frame 2 goes
    expect(b.dropped).toBe(2);
    expect(b.toArray()).toEqual([control(100), control(101), frame(3)]);
  });

  it('control messages do not count toward the frame capacity', () => {
    const b = q(2);
    for (let i = 0; i < 50; i++) b.push(control(i));
    b.push(frame(1));
    b.push(frame(2));
    expect(b.dropped).toBe(0);
    expect(b.length).toBe(52);
    expect(b.droppableCount).toBe(2);
  });

  it('stays bounded over a long burst (memory does not pile up)', () => {
    const b = q(3);
    for (let i = 0; i < 10_000; i++) b.push(frame(i));
    expect(b.length).toBe(3);
    expect(b.dropped).toBe(9_997);
    expect(b.toArray().map((x) => x.id)).toEqual([9_997, 9_998, 9_999]);
  });

  it('clear() empties without counting drops', () => {
    const b = q(3);
    b.push(frame(1));
    b.push(control(2));
    b.clear();
    expect(b.length).toBe(0);
    expect(b.droppableCount).toBe(0);
    expect(b.dropped).toBe(0);
  });

  it('rejects a non-positive capacity', () => {
    expect(() => q(0)).toThrow();
  });
});
