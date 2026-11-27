import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import {
  bytesSource,
  decodeFramePayload,
  openClip,
  readClipFrame,
  sectionAsFloat32,
} from './index';
import {
  DEMO_FOCAL,
  DEMO_MARKER,
  demoCameraPose,
  demoHand,
  demoPointAhead,
  distanceToHuman,
  generateDemoClip,
} from '../tools/demo-clip';

const SMALL = { seconds: 1, fps: 5, rgbWidth: 64, rgbHeight: 48, depthWidth: 32, depthHeight: 24 };

describe('demo clip', () => {
  it('is byte-deterministic and a valid clip', async () => {
    const a = await generateDemoClip(SMALL);
    const b = await generateDemoClip(SMALL);
    expect(createHash('sha256').update(a).digest('hex')).toBe(
      createHash('sha256').update(b).digest('hex'),
    );
    const clip = await openClip(bytesSource(a));
    expect(clip.count).toBe(5);
    expect(clip.recovered).toBe(false);
    expect(clip.entries.map((e) => e.frameId)).toEqual([1, 2, 3, 4, 5]);
  });

  it('carries orientation metadata and consistent depth / pose geometry', async () => {
    const clip = await openClip(bytesSource(await generateDemoClip({ ...SMALL, seconds: 2 })));
    const f = decodeFramePayload((await readClipFrame(clip, 0)).payload);
    expect(f.meta.orientation).toBe('landscapeLeft');
    // The marker's world point projects (through the sensor camera) onto a depth sample whose
    // value is the analytic z-depth to it.
    const pose = demoCameraPose(0);
    const rel = DEMO_MARKER.center.map((v, i) => v - pose.position[i]!);
    const x = rel[0]! * pose.sx[0] + rel[1]! * pose.sx[1] + rel[2]! * pose.sx[2];
    const y = rel[0]! * pose.sy[0] + rel[1]! * pose.sy[1] + rel[2]! * pose.sy[2];
    const z = -(rel[0]! * pose.back[0] + rel[1]! * pose.back[1] + rel[2]! * pose.back[2]);
    expect(z).toBeGreaterThan(0.5);
    const fx = 64 * DEMO_FOCAL;
    const u = (32 + (fx * x) / z) / 64;
    const v = (24 - (fx * y) / z) / 48;
    expect(u).toBeGreaterThan(0);
    expect(u).toBeLessThan(1);
    expect(v).toBeGreaterThan(0);
    expect(v).toBeLessThan(1);
    const depth = f.sections.find((s) => s.name === 'depth')!;
    const d = sectionAsFloat32(depth);
    const px = Math.floor(u * 32);
    const py = Math.floor(v * 24);
    expect(Math.abs(d[py * 32 + px]! - z)).toBeLessThan(0.15);
  });

  it('pans, loops and has a hand and a person mask', () => {
    expect(demoCameraPose(0).yaw).toBeCloseTo(0);
    expect(demoCameraPose(10).yaw).toBeCloseTo(0);
    expect(Math.abs(demoCameraPose(2.5).yaw)).toBeCloseTo(0.4);
    expect(demoHand(1)).toBeNull();
    expect(demoHand(5)!.distance).toBeCloseTo(0.45);
    expect(demoHand(15)!.distance).toBeCloseTo(0.45);
    // the hand at t = 5 is between the camera and a cube one metre ahead
    const ahead = demoPointAhead(5, 1);
    const hand = demoHand(5)!;
    expect(Math.hypot(...ahead.map((v, i) => v - hand.center[i]!))).toBeGreaterThan(0.4);
    expect(distanceToHuman(hand.center, 5)).toBeCloseTo(hand.radius);
    expect(distanceToHuman([0.6, 0.9, -1.8], 0)).toBeCloseTo(0.25);
  });
});
