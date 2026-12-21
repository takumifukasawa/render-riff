// EE4: what an easing edit changed (names kept vs renamed / deleted / added) and which tracks use
// the changed easings (the rebind of the output binds only those tracks).
import { describe, expect, it } from 'vitest';
import { changedEasingNames, trackUsesEasings } from './easing-custom';
import type { CustomEasing, TimelineTrack } from './types';

const e = (y: number): CustomEasing => ({
  keys: [
    { x: 0, y: 0, interpolation: 'linear' },
    { x: 0.5, y, interpolation: 'linear' },
    { x: 1, y: 1, interpolation: 'linear' },
  ],
});

describe('changedEasingNames', () => {
  const a = e(0.2);
  const b = e(0.7);
  it('lists the easings that are new objects when the names are the same', () => {
    expect(changedEasingNames({ a, b }, { a, b })).toEqual(new Set());
    expect(changedEasingNames({ a, b }, { a, b: e(0.1) })).toEqual(new Set(['b']));
    expect(changedEasingNames({ a, b }, { b: e(0.1), a })).toEqual(new Set(['b']));
    expect(changedEasingNames(undefined, undefined)).toEqual(new Set());
    expect(changedEasingNames(undefined, {})).toEqual(new Set());
  });
  it('is null when a name is renamed, deleted or added', () => {
    expect(changedEasingNames({ a, b }, { a, c: b })).toBeNull();
    expect(changedEasingNames({ a, b }, { a })).toBeNull();
    expect(changedEasingNames({ a }, { a, b })).toBeNull();
    expect(changedEasingNames(undefined, { a })).toBeNull();
    expect(changedEasingNames({ a }, undefined)).toBeNull();
  });
});

describe('trackUsesEasings', () => {
  const track = {
    id: 't',
    kind: 'property',
    binding: 'X',
    clips: [
      {
        id: 'c',
        start: 0,
        duration: 10,
        easeIn: { ticks: 2, ease: 'custom:in' },
        easeOut: { ticks: 2, ease: 'quadOut' },
        curves: [
          {
            property: 'transform.t',
            channel: 0,
            keys: [
              { tick: 0, value: 0, interpolation: 'ease', ease: 'custom:key' },
              { tick: 5, value: 1, interpolation: 'linear' },
            ],
          },
        ],
      },
      {
        id: 'd',
        start: 10,
        duration: 10,
        easeOut: { ticks: 2, ease: 'custom:out' },
        curves: [],
      },
    ],
  } as unknown as TimelineTrack;
  it('finds key eases and clip ease in / out references', () => {
    for (const n of ['in', 'key', 'out']) expect(trackUsesEasings(track, new Set([n]))).toBe(true);
    expect(trackUsesEasings(track, new Set(['quadOut', 'other']))).toBe(false);
    expect(trackUsesEasings(track, new Set())).toBe(false);
  });
  it('an event track uses none', () => {
    const ev = { id: 'e', kind: 'event', binding: 'X', markers: [] } as unknown as TimelineTrack;
    expect(trackUsesEasings(ev, new Set(['in']))).toBe(false);
  });
});
