import type { InterfaceOrientation } from '@render-riff/frame-format';
import { describe, expect, it } from 'vitest';
import {
  demoCameraPose,
  makeDemoFrame,
} from '../../../../../../../packages/frame-format/tools/demo-clip';
import { orientationUvTransform } from '../../../../shared/orientation';
import {
  OrientationResolver,
  PoseOrientationTracker,
  gravityInCamera,
  nearestOrientation,
  withResolvedOrientation,
} from './pose-orientation';

type V3 = [number, number, number];
const cross = (a: V3, b: V3): V3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

/**
 * cameraToWorld of a camera looking along world -Z (pitched by `pitchDeg`, + = up) and rolled so the
 * SENSOR image up (camera +y) is world up rotated by `rollDeg` about the optical axis. Roll 0 =
 * landscapeRight (gravity (0, -1) in camera); roll -90 = portrait (sensor +x points down).
 */
function pose(rollDeg: number, pitchDeg = -20, yawDeg = 0): number[] {
  const p = (pitchDeg * Math.PI) / 180;
  const y = (yawDeg * Math.PI) / 180;
  const fwd: V3 = [-Math.sin(y) * Math.cos(p), Math.sin(p), -Math.cos(y) * Math.cos(p)];
  const right0: V3 = [Math.cos(y), 0, -Math.sin(y)];
  const up0 = cross(right0, fwd);
  const r = (rollDeg * Math.PI) / 180;
  // rotate (right0, up0) about the optical axis by roll
  const sx: V3 = [0, 1, 2].map((i) => Math.cos(r) * right0[i]! + Math.sin(r) * up0[i]!) as V3;
  const sy: V3 = [0, 1, 2].map((i) => -Math.sin(r) * right0[i]! + Math.cos(r) * up0[i]!) as V3;
  const back: V3 = [-fwd[0], -fwd[1], -fwd[2]];
  // prettier-ignore
  return [...sx, 0, ...sy, 0, ...back, 0, 0.1, 1.3, 0.2, 1];
}

const ROLL: Record<InterfaceOrientation, number> = {
  landscapeRight: 0,
  portrait: -90,
  landscapeLeft: 180,
  portraitUpsideDown: 90,
};

describe('gravityInCamera / nearestOrientation', () => {
  it.each(Object.entries(ROLL) as [InterfaceOrientation, number][])(
    '%s from its roll (also with yaw / pitch)',
    (o, roll) => {
      for (const [pitch, yaw] of [
        [0, 10], // [0, 0] at roll 0 is the exact identity = 'unusable' (see below)
        [-20, 0],
        [-40, 35],
        [25, -120],
      ] as const) {
        const g = gravityInCamera(pose(roll, pitch, yaw))!;
        expect(nearestOrientation(g[0], g[1])).toBe(o);
        expect(new PoseOrientationTracker().update(pose(roll, pitch, yaw))).toBe(o);
      }
    },
  );

  it('agrees with the demo clip generator for every orientation (sensor basis as ARKit reports)', () => {
    for (const o of Object.keys(ROLL) as InterfaceOrientation[]) {
      for (const t of [0, 2.5, 7.1]) {
        expect(new PoseOrientationTracker().update(demoCameraPose(t, o).cameraToWorld)).toBe(o);
      }
    }
  });

  it('NaN / wrong length / identity / degenerate poses are unusable', () => {
    const id = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    expect(gravityInCamera(undefined)).toBeNull();
    expect(gravityInCamera([1, 2, 3])).toBeNull();
    expect(gravityInCamera(id)).toBeNull();
    expect(gravityInCamera([...id.slice(0, 12), 0.3, 1.2, -0.5, 1])).toBeNull(); // translated identity
    const nan = pose(0);
    nan[5] = NaN;
    expect(gravityInCamera(nan)).toBeNull();
    expect(gravityInCamera(new Array<number>(16).fill(0))).toBeNull();
    expect(new PoseOrientationTracker().update(id)).toBeNull();
  });
});

describe('PoseOrientationTracker hysteresis', () => {
  it('a roll just past the 45 degree boundary does not switch; deep inside the next one does, after N frames', () => {
    const t = new PoseOrientationTracker({ marginDeg: 30, stableFrames: 5 });
    expect(t.update(pose(180))).toBe('landscapeLeft');
    // 50 / 70 degrees towards portraitUpsideDown (roll 90): nearest flips at 45 but stays put
    for (let i = 0; i < 50; i++) expect(t.update(pose(180 - 50))).toBe('landscapeLeft');
    for (let i = 0; i < 50; i++) expect(t.update(pose(180 - 70))).toBe('landscapeLeft');
    // 80 degrees (> 45 + 30): switches only after 5 stable frames
    for (let i = 0; i < 4; i++) expect(t.update(pose(100))).toBe('landscapeLeft');
    expect(t.update(pose(100))).toBe('portraitUpsideDown');
    // and back needs the same margin on the other side
    for (let i = 0; i < 50; i++) expect(t.update(pose(90 + 70))).toBe('portraitUpsideDown');
  });

  it('a 180 degree flip (landscapeLeft <-> landscapeRight) switches after N frames', () => {
    const t = new PoseOrientationTracker({ stableFrames: 3 });
    expect(t.update(pose(0))).toBe('landscapeRight');
    t.update(pose(180));
    t.update(pose(180));
    expect(t.update(pose(180))).toBe('landscapeLeft');
  });

  it('noisy roll around the boundary never flips', () => {
    const t = new PoseOrientationTracker();
    let seed = 7;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    t.update(pose(180));
    for (let i = 0; i < 2000; i++) {
      // landscapeLeft held at a 45 degree tilt with +-25 degree jitter (crosses into portrait often)
      expect(t.update(pose(180 - 45 + (rnd() - 0.5) * 50, -20 + (rnd() - 0.5) * 20))).toBe(
        'landscapeLeft',
      );
    }
  });

  it('an interrupted run restarts the stability count', () => {
    const t = new PoseOrientationTracker({ stableFrames: 3 });
    t.update(pose(0));
    t.update(pose(180));
    t.update(pose(180));
    t.update(pose(10)); // back
    t.update(pose(180));
    expect(t.update(pose(180))).toBe('landscapeRight');
    expect(t.update(pose(180))).toBe('landscapeLeft');
  });

  it('looking straight down keeps the current value (roll is undefined)', () => {
    const t = new PoseOrientationTracker({ stableFrames: 1 });
    expect(t.update(pose(180))).toBe('landscapeLeft');
    expect(t.update(pose(0, -89))).toBe('landscapeLeft');
    expect(new PoseOrientationTracker().update(pose(0, -89))).toBeNull();
  });
});

describe('OrientationResolver (pose wins, metadata is the fallback)', () => {
  const ID = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

  it('metadata is used while there is no usable pose; null when neither (4-way)', () => {
    const r = new OrientationResolver({ log: () => {}, mode: 'auto4' });
    expect(r.resolve({ cameraToWorld: ID, orientation: 'landscapeLeft' })).toEqual({
      orientation: 'landscapeLeft',
      source: 'metadata',
    });
    expect(r.resolve({ cameraToWorld: ID })).toEqual({ orientation: null, source: null });
    expect(r.resolve({ cameraToWorld: pose(0) })).toEqual({
      orientation: 'landscapeRight',
      source: 'pose',
    });
  });

  it('pose wins over disagreeing metadata; the disagreement is logged once (rate-limited)', () => {
    const logs: string[] = [];
    let now = 0;
    const r = new OrientationResolver({ log: (m) => logs.push(m), now: () => now });
    for (let i = 0; i < 100; i++, now += 33) {
      expect(r.resolve({ cameraToWorld: pose(180), orientation: 'portrait' })).toEqual({
        orientation: 'landscapeLeft',
        source: 'pose',
      });
    }
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('portrait');
    expect(logs[0]).toContain('landscapeLeft');
    // a different disagreement soon after is held back by the rate limit, logged once it passes
    r.resolve({ cameraToWorld: pose(180), orientation: 'landscapeRight' });
    expect(logs).toHaveLength(1);
    now += 10_000;
    r.resolve({ cameraToWorld: pose(180), orientation: 'landscapeRight' });
    expect(logs).toHaveLength(2);
    // agreement logs nothing
    now += 20_000;
    r.resolve({ cameraToWorld: pose(180), orientation: 'landscapeLeft' });
    expect(logs).toHaveLength(2);
  });

  it('demo clip variant: metadata says portrait, pose is landscapeLeft -> displayed as landscapeLeft', () => {
    const r = new OrientationResolver({ log: () => {} });
    for (let k = 0; k < 4; k++) {
      const { meta } = makeDemoFrame(k + 1, k * 2.4, {
        orientation: 'landscapeLeft',
        metaOrientation: 'portrait',
        rgbWidth: 32,
        rgbHeight: 24,
        depthWidth: 8,
        depthHeight: 6,
      });
      expect(meta.orientation).toBe('portrait');
      const last = r.resolve(meta);
      expect(last).toEqual({ orientation: 'landscapeLeft', source: 'pose' });
      // the uv transform the view applies follows the pose, not the metadata / displayTransform
      const uv = orientationUvTransform(withResolvedOrientation(meta, last));
      expect(uv).toEqual(orientationUvTransform({ orientation: 'landscapeLeft' }));
      expect(uv).not.toEqual(orientationUvTransform({ orientation: 'portrait' }));
    }
  });
});

describe('OrientationResolver: a fresh stream decides at once (T315)', () => {
  const mk = () => new OrientationResolver({ log: () => {} });
  const m = (roll: number, extra: object = {}) => ({
    cameraToWorld: pose(roll),
    orientation: 'portrait' as InterfaceOrientation,
    ...extra,
  });

  it('first frame: landscape pose with portrait metadata -> landscape pose, source pose', () => {
    const r = mk().resolve(m(180, { frameId: 0 }), { source: 'recorded', receivedAt: 0 });
    expect(r).toEqual({ orientation: 'landscapeLeft', source: 'pose' });
  });

  it('a settled value still needs hysteresis to flip within one stream', () => {
    const r = mk();
    r.resolve(m(0, { frameId: 0 }), { source: 'recorded', receivedAt: 0 });
    const o = r.resolve(m(180, { frameId: 1 }), { source: 'recorded', receivedAt: 33 });
    expect(o.orientation).toBe('landscapeRight');
  });

  it.each([
    ['source change (live -> recorded)', { frameId: 5 }, { source: 'recorded', receivedAt: 33 }],
    ['new sessionId', { frameId: 5, sessionId: 'b' }, { source: 'live', receivedAt: 33 }],
    [
      'frameId goes backwards (restart / seek / loop wrap)',
      { frameId: 0 },
      { source: 'live', receivedAt: 33 },
    ],
    [
      'silence longer than the gap (stop -> play)',
      { frameId: 5 },
      { source: 'live', receivedAt: 5000 },
    ],
  ])('%s resets: the next stream first pose wins immediately', (_n, extra, ctx) => {
    const r = mk();
    r.resolve(m(0, { frameId: 4, sessionId: 'a' }), { source: 'live', receivedAt: 0 });
    const o = r.resolve(m(180, extra), ctx);
    expect(o.orientation).toBe('landscapeLeft');
  });

  it('explicit reset clears the settled value', () => {
    const r = mk();
    r.resolve(m(0, { frameId: 4 }), { source: 'live', receivedAt: 0 });
    r.reset();
    expect(r.resolve(m(180, { frameId: 5 }), { source: 'live', receivedAt: 33 }).orientation).toBe(
      'landscapeLeft',
    );
  });
});

describe('orientation modes (T316)', () => {
  const ID = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const mk = (mode?: 'landscape' | 'lock' | 'auto4') =>
    new OrientationResolver({ log: () => {}, stableFrames: 3, mode });
  const ctx = (n: number) => ({ source: 'live', receivedAt: n * 33 });
  const res = (r: OrientationResolver, roll: number, n: number, extra = {}) =>
    r.resolve({ cameraToWorld: pose(roll), frameId: n, ...extra }, ctx(n));

  it('landscape is the default mode', () => {
    expect(new OrientationResolver().mode).toBe('landscape');
  });

  it('landscape: portrait / upside-down poses never show; the current landscape side is kept', () => {
    const r = mk();
    expect(res(r, 0, 0).orientation).toBe('landscapeRight');
    for (let i = 1; i < 20; i++) expect(res(r, -90, i).orientation).toBe('landscapeRight');
    for (let i = 20; i < 40; i++) expect(res(r, 90, i).orientation).toBe('landscapeRight');
    const s = mk();
    expect(res(s, 180, 0).orientation).toBe('landscapeLeft');
    for (let i = 1; i < 20; i++) expect(res(s, -90, i).orientation).toBe('landscapeLeft');
  });

  it('landscape: the first value on a portrait pose is the nearer landscape side', () => {
    // roll -80: gravity tilts a little toward landscapeRight's side (gy < 0); roll -100: toward left.
    expect(res(mk(), -80, 0).orientation).toBe('landscapeRight');
    expect(res(mk(), -100, 0).orientation).toBe('landscapeLeft');
    expect(res(mk(), 80, 0).orientation).toBe('landscapeRight');
    expect(res(mk(), 100, 0).orientation).toBe('landscapeLeft');
  });

  it('landscape: left <-> right still flips, with hysteresis', () => {
    const r = mk();
    expect(res(r, 0, 0).orientation).toBe('landscapeRight');
    expect(res(r, 180, 1).orientation).toBe('landscapeRight');
    expect(res(r, 180, 2).orientation).toBe('landscapeRight');
    expect(res(r, 180, 3).orientation).toBe('landscapeLeft');
  });

  it('landscape: no pose falls back to landscape metadata, then landscapeLeft; portrait metadata is ignored', () => {
    const r = mk();
    expect(r.resolve({ cameraToWorld: ID, orientation: 'landscapeRight' })).toEqual({
      orientation: 'landscapeRight',
      source: 'metadata',
    });
    expect(r.resolve({ cameraToWorld: ID, orientation: 'portrait' })).toEqual({
      orientation: 'landscapeLeft',
      source: 'default',
    });
    expect(mk().resolve({ cameraToWorld: ID }).orientation).toBe('landscapeLeft');
  });

  it('landscape: a fresh stream decides at once (nearer landscape side)', () => {
    const r = mk();
    expect(res(r, 0, 10).orientation).toBe('landscapeRight');
    expect(res(r, 180, 0).orientation).toBe('landscapeLeft'); // frameId went backwards
  });

  it('auto4: all four orientations', () => {
    const r = mk('auto4');
    expect(res(r, -90, 0).orientation).toBe('portrait');
    const s = mk('auto4');
    expect(res(s, 90, 0).orientation).toBe('portraitUpsideDown');
  });

  it('lock: freezes the value current at the moment of locking, across poses and a fresh stream', () => {
    const r = mk();
    expect(res(r, 0, 0).orientation).toBe('landscapeRight');
    r.mode = 'lock';
    for (let i = 1; i < 10; i++) {
      expect(res(r, 180, i)).toEqual({ orientation: 'landscapeRight', source: 'locked' });
    }
    // fresh stream (frameId backwards, another source, a long silence) and an explicit reset
    expect(
      r.resolve({ cameraToWorld: pose(180), frameId: 0 }, { source: 'recorded', receivedAt: 1e6 })
        .orientation,
    ).toBe('landscapeRight');
    r.reset();
    expect(res(r, 180, 0).orientation).toBe('landscapeRight');
    // unlocking decides afresh from the pose
    r.mode = 'landscape';
    expect(res(r, 180, 1).orientation).toBe('landscapeLeft');
  });

  it('lock before any frame: landscapeLeft, whatever the pose says', () => {
    const r = mk();
    r.mode = 'lock';
    expect(res(r, 0, 0)).toEqual({ orientation: 'landscapeLeft', source: 'locked' });
    expect(mk('lock').resolve({ cameraToWorld: pose(0) }).orientation).toBe('landscapeLeft');
  });

  it('lock keeps a 4-way value that was showing (portrait locked stays portrait)', () => {
    const r = mk('auto4');
    expect(res(r, -90, 0).orientation).toBe('portrait');
    r.mode = 'lock';
    expect(res(r, 0, 1).orientation).toBe('portrait');
  });

  it('switching 4-way -> landscape drops a portrait value at once', () => {
    const r = mk('auto4');
    expect(res(r, -80, 0).orientation).toBe('portrait');
    r.mode = 'landscape';
    expect(res(r, -80, 1).orientation).toBe('landscapeRight');
  });
});
