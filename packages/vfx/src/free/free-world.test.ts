import { describe, expect, it } from 'vitest';
import { setParamAny } from '@render-riff/params';
import {
  createFreeWorld,
  freeWorldOffset,
  latchFreeWorld,
  reanchorFreeWorld,
  tickFreeWorld,
  writeFreeLaneMatrix,
  FREE_WORLD_PARAMS,
  type FreeWorld,
} from './free-world';

// Phone at (0, 1.4, 0.3) looking along -Z (identity rotation).
const phone = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1.4, 0.3, 1];
const cam = (x: number, z: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 1, z, 1];
const look = (w: FreeWorld, p: number[] | null, c: number[] | null = null) => {
  latchFreeWorld(w, { phone: p, camera: c });
  return freeWorldOffset(w);
};

describe('free world params (FU3: the ids of the old pass)', () => {
  it('keeps the ids, ranges, defaults and MIDI flags', () => {
    expect(FREE_WORLD_PARAMS.id).toBe('vfx.free-particles.world');
    expect(
      FREE_WORLD_PARAMS.params.map((d) => [
        d.id,
        d.type,
        d.default,
        'min' in d ? d.min : null,
        'max' in d ? d.max : null,
        d.midi,
      ]),
    ).toEqual([
      ['anchor', 'bool', true, null, null, true],
      ['x', 'float', 0, -20, 20, true],
      ['y', 'float', 0, -20, 20, true],
      ['z', 'float', 0, -20, 20, true],
      ['scale', 'float', 0.4, 0.01, 10, true],
    ]);
  });
});

describe('free world anchor (T309i, T319)', () => {
  it('latches 1.5 m in front of the first pose; offset adds; anchor off = absolute', () => {
    const w = createFreeWorld();
    expect(look(w, null)).toEqual([0, 0, 0]); // no pose yet
    expect(look(w, phone)).toEqual([0, 1.4, -1.2]);
    setParamAny(w.params, 'y', 0.5);
    expect(look(w, cam(5, 5))).toEqual([0, 1.9, -1.2]); // later poses do not move it
    setParamAny(w.params, 'anchor', false);
    expect(look(w, phone)).toEqual([0, 0.5, 0]);
  });

  it('the phone wins over the camera; without a phone the camera is used and kept', () => {
    expect(look(createFreeWorld(), phone, cam(2, 0))).toEqual([0, 1.4, -1.2]);
    const w = createFreeWorld();
    expect(look(w, null, cam(2, 0))).toEqual([2, 1, -1.5]);
    expect(look(w, phone, cam(9, 9))).toEqual([2, 1, -1.5]);
  });

  it('a camera anchor is latched again when the particles wake; a phone anchor is not', () => {
    const w = createFreeWorld();
    look(w, null, cam(2, 0));
    tickFreeWorld(w, 0, 2); // throttle 0 for > 1 s: asleep
    expect(look(w, null, cam(5, 0))).toEqual([2, 1, -1.5]);
    tickFreeWorld(w, 1, 0.016); // wakes
    expect(look(w, null, cam(5, 0))).toEqual([5, 1, -1.5]);
    const p = createFreeWorld();
    look(p, phone);
    tickFreeWorld(p, 0, 2);
    tickFreeWorld(p, 1, 0.016);
    expect(look(p, cam(5, 0))).toEqual([0, 1.4, -1.2]);
  });

  it('reanchor latches again at the next look', () => {
    const w = createFreeWorld();
    look(w, null, cam(2, 0));
    reanchorFreeWorld(w);
    expect(look(w, null, cam(7, 0))).toEqual([7, 1, -1.5]);
    reanchorFreeWorld(w);
    expect(look(w, phone, cam(7, 0))).toEqual([0, 1.4, -1.2]);
  });
});

describe('free lane matrix', () => {
  const at = (m: ArrayLike<number>, p: number[]) =>
    [0, 1, 2].map((r) => m[r]! * p[0]! + m[4 + r]! * p[1]! + m[8 + r]! * p[2]! + m[12 + r]!);

  it('an identity entity gives world = offset + scale x position (the old draw)', () => {
    const m = new Float32Array(16);
    writeFreeLaneMatrix(m, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], [1, 2, 3], 0.5);
    expect(at(m, [2, 4, 6])).toEqual([2, 4, 6]);
    expect([m[3], m[7], m[11], m[15]]).toEqual([0, 0, 0, 1]);
  });

  it('the entity matrix applies after the world params', () => {
    // entity: 90 degrees about Z, twice the size, moved to (10, 0, 0)
    const entity = [0, 2, 0, 0, -2, 0, 0, 0, 0, 0, 2, 0, 10, 0, 0, 1];
    const m: number[] = new Array(16).fill(0);
    writeFreeLaneMatrix(m, entity, [1, 0, 0], 0.5);
    const p = [2, 4, 6];
    expect(at(m, p)).toEqual(at(entity, [1 + 0.5 * 2, 0.5 * 4, 0.5 * 6]));
  });
});
