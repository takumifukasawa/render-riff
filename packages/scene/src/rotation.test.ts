/**
 * V605 (decision 0024 B): Euler degrees (YXZ: R = Ry * Rx * Rz) <-> quaternion, the principal
 * triple, the singularity rule and the `near` choice. Property tests run on a seeded generator.
 */
import { describe, expect, it } from 'vitest';
import {
  eulerDegToQuat,
  fromQuat,
  quatToEulerDeg,
  rotationProblem,
  ROTATION_TIDY,
  tidyDeg,
  toQuat,
} from './rotation';
import { composeTRS } from './math';
import type { Quat, Vec3 } from './types';

/** Mulberry32: a small deterministic generator (the tests are reproducible). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomQuat(next: () => number): Quat {
  // uniform on the sphere (Shoemake)
  const u1 = next(),
    u2 = next() * 2 * Math.PI,
    u3 = next() * 2 * Math.PI;
  const a = Math.sqrt(1 - u1),
    b = Math.sqrt(u1);
  return [a * Math.sin(u2), a * Math.cos(u2), b * Math.sin(u3), b * Math.cos(u3)];
}

/** The same rotation (q and -q are one rotation). */
function expectSameRotation(a: readonly number[], b: readonly number[], eps = 1e-6): void {
  const dot = Math.abs(a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]! + a[3]! * b[3]!);
  expect(1 - dot).toBeLessThan(eps);
}

const ID: Vec3 = [0, 0, 0];
const ONE: Vec3 = [1, 1, 1];
/** R applied to v (via the scene's matrix builder). */
function apply(q: Quat, v: Vec3): Vec3 {
  const m = composeTRS(ID, q, ONE);
  return [
    m[0]! * v[0] + m[4]! * v[1] + m[8]! * v[2],
    m[1]! * v[0] + m[5]! * v[1] + m[9]! * v[2],
    m[2]! * v[0] + m[6]! * v[1] + m[10]! * v[2],
  ];
}
const close = (a: readonly number[], b: readonly number[], eps = 1e-6) =>
  a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, -Math.log10(eps)));

describe('eulerDegToQuat: YXZ (roll Z first, then pitch X, then yaw Y), right-handed', () => {
  it('identity', () => {
    expect(eulerDegToQuat([0, 0, 0])).toEqual([0, 0, 0, 1]);
  });
  it('+x looks up: -Z forward turns towards +Y', () => {
    close(apply(eulerDegToQuat([90, 0, 0]), [0, 0, -1]), [0, 1, 0]);
  });
  it('+y turns left: -Z forward turns towards -X', () => {
    close(apply(eulerDegToQuat([0, 90, 0]), [0, 0, -1]), [-1, 0, 0]);
  });
  it('+z rolls counter-clockwise seen from behind: +X turns towards +Y', () => {
    close(apply(eulerDegToQuat([0, 0, 90]), [1, 0, 0]), [0, 1, 0]);
  });
  it('the order is Z, then X, then Y (R = Ry * Rx * Rz)', () => {
    // roll 90 then pitch 90 then yaw 90 on +X: Rz: +X -> +Y; Rx(90): +Y -> +Z; Ry(90): +Z -> +X
    close(apply(eulerDegToQuat([90, 90, 90]), [1, 0, 0]), [1, 0, 0]);
    // the XYZ order would give another direction
    const q = eulerDegToQuat([30, 40, 50]);
    const qy = eulerDegToQuat([0, 40, 0]),
      qx = eulerDegToQuat([30, 0, 0]),
      qz = eulerDegToQuat([0, 0, 50]);
    const v: Vec3 = [0.3, -0.5, 0.8];
    close(apply(q, v), apply(qy, apply(qx, apply(qz, v))));
  });
});

describe('quatToEulerDeg: the principal triple', () => {
  it('known values come back as written', () => {
    for (const e of [
      [0, 0, 0],
      [30, 40, 50],
      [-45, 170, -120],
      [89, -179, 179],
      [0, 180, 0],
    ] as Vec3[])
      expect(quatToEulerDeg(eulerDegToQuat(e))).toEqual(e);
  });
  it('x in [-90, 90], y and z in (-180, 180]', () => {
    const next = rng(1);
    for (let i = 0; i < 2000; i++) {
      const [x, y, z] = quatToEulerDeg(randomQuat(next));
      expect(Math.abs(x)).toBeLessThanOrEqual(90);
      expect(y).toBeGreaterThan(-180);
      expect(y).toBeLessThanOrEqual(180);
      expect(z).toBeGreaterThan(-180);
      expect(z).toBeLessThanOrEqual(180);
    }
  });
  it('the other branch maps to the principal one ((180 - x, y + 180, z + 180) is the same rotation)', () => {
    expect(quatToEulerDeg(eulerDegToQuat([180 - 30, 40 + 180, 50 + 180]))).toEqual([30, 40, 50]);
  });
  it('property: quat -> euler -> quat is the same rotation', () => {
    const next = rng(2);
    for (let i = 0; i < 5000; i++) {
      const q = randomQuat(next);
      expectSameRotation(eulerDegToQuat(quatToEulerDeg(q)), q, 1e-10);
    }
  });
  it('accepts an unnormalized quaternion', () => {
    expect(quatToEulerDeg([0, 0, 0, 3])).toEqual([0, 0, 0]);
  });
  it('rounds to 1e-6 degrees (90, not 89.99999999999999) and writes no -0', () => {
    expect(ROTATION_TIDY).toBe(1e-6);
    const h = Math.SQRT1_2;
    expect(quatToEulerDeg([0, h, 0, h])).toEqual([0, 90, 0]);
    expect(Object.is(quatToEulerDeg([0, 0, 0, -1])[0], 0)).toBe(true);
    expect(tidyDeg(12.3456789)).toBe(12.345679);
    expect(Object.is(tidyDeg(-0.0000001), 0)).toBe(true);
  });
});

describe('quatToEulerDeg: the singularity (|pitch| = 90)', () => {
  it('z = 0, the roll folded into y (pitch +90: y - z; pitch -90: y + z)', () => {
    expect(quatToEulerDeg(eulerDegToQuat([90, 30, 20]))).toEqual([90, 10, 0]);
    expect(quatToEulerDeg(eulerDegToQuat([-90, 30, 20]))).toEqual([-90, 50, 0]);
    expect(quatToEulerDeg(eulerDegToQuat([90, 0, 0]))).toEqual([90, 0, 0]);
    expect(quatToEulerDeg(eulerDegToQuat([-90, 0, 0]))).toEqual([-90, 0, 0]);
  });
  it('property: at the singularity the result is the same rotation with z = 0', () => {
    const next = rng(3);
    for (let i = 0; i < 1000; i++) {
      const sign = next() < 0.5 ? -1 : 1;
      const q = eulerDegToQuat([sign * 90, next() * 720 - 360, next() * 720 - 360]);
      const e = quatToEulerDeg(q);
      expect(e[0]).toBe(sign * 90);
      expect(e[2]).toBe(0);
      expectSameRotation(eulerDegToQuat(e), q, 1e-10);
    }
  });
  it('just off the singularity keeps the roll', () => {
    const e = quatToEulerDeg(eulerDegToQuat([89.99, 30, 20]));
    close(e, [89.99, 30, 20], 1e-4);
  });
});

describe('quatToEulerDeg(q, near): the equivalent triple nearest near', () => {
  it('a value past 180 continues (181, not -179)', () => {
    expect(quatToEulerDeg(eulerDegToQuat([0, 181, 0]), [0, 179, 0])).toEqual([0, 181, 0]);
    expect(quatToEulerDeg(eulerDegToQuat([0, 181, 0]))).toEqual([0, -179, 0]);
  });
  it('multi-turn values stay near (720 + 10 next to 720)', () => {
    expect(quatToEulerDeg(eulerDegToQuat([10, 730, -5]), [0, 720, 0])).toEqual([10, 730, -5]);
  });
  it('the other branch when it is nearer (pitch past 90)', () => {
    // pitch 100 is (80, y + 180, z + 180) in principal form
    expect(quatToEulerDeg(eulerDegToQuat([100, 0, 0]))).toEqual([80, 180, 180]);
    expect(quatToEulerDeg(eulerDegToQuat([100, 0, 0]), [95, 0, 0])).toEqual([100, 0, 0]);
  });
  it('at the singularity near keeps its roll (the fold trades y for z)', () => {
    const e = quatToEulerDeg(eulerDegToQuat([90, 30, 20]), [89, 29, 21]);
    expect(e[0]).toBe(90);
    expect(e[2]).toBe(21);
    expect(e[1]).toBe(31);
  });
  it('property: near-continuity across +-180 (a sweep never jumps)', () => {
    const next = rng(4);
    for (let run = 0; run < 50; run++) {
      const axis = run % 3;
      let prev: Vec3 = [next() * 60 - 30, next() * 60 - 30, next() * 60 - 30];
      const start = [...prev];
      for (let step = 1; step <= 400; step++) {
        const want: Vec3 = [start[0]!, start[1]!, start[2]!];
        want[axis] = start[axis]! + step * (axis === 0 ? 0.4 : 2);
        if (axis === 0 && Math.abs(want[0]) > 85) break; // pitch: stop short of the singularity
        const got = quatToEulerDeg(eulerDegToQuat(want), prev);
        for (let k = 0; k < 3; k++) expect(Math.abs(got[k]! - prev[k]!)).toBeLessThan(3);
        close(got, want, 1e-4);
        prev = got;
      }
    }
  });
  it('property: the result is always the same rotation as q', () => {
    const next = rng(5);
    for (let i = 0; i < 2000; i++) {
      const q = randomQuat(next);
      const near: Vec3 = [next() * 2000 - 1000, next() * 2000 - 1000, next() * 2000 - 1000];
      expectSameRotation(eulerDegToQuat(quatToEulerDeg(q, near)), q, 1e-10);
    }
  });
});

describe('rotationProblem: what transform.r may hold', () => {
  it('three finite numbers with |v| <= 1e6', () => {
    expect(rotationProblem([0, 720, -1e6])).toBeNull();
    expect(rotationProblem([0, 0, 1e6 + 1])).toMatch(/1e6/);
    expect(rotationProblem([0, NaN, 0])).toMatch(/3 finite numbers/);
    expect(rotationProblem([0, 0])).toMatch(/3 finite numbers/);
    expect(rotationProblem('x')).toMatch(/3 finite numbers/);
  });
  it('a quaternion (4 numbers) names the conversion', () => {
    expect(rotationProblem([0, 0, 0, 1])).toBe(
      'rotation is Euler degrees (YXZ); convert a quaternion with fromQuat',
    );
  });
});

describe('script helpers fromQuat / toQuat', () => {
  it('fromQuat is the principal triple; toQuat the quaternion', () => {
    const h = Math.SQRT1_2;
    expect(fromQuat([0, h, 0, h])).toEqual([0, 90, 0]);
    expectSameRotation(toQuat([0, 90, 0]), [0, h, 0, h], 1e-12);
  });
});
