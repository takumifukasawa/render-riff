// P01: the engine boots with acceleration-default (engine/index.ts), so it is what runs when the app
// is just left open. The previous default (spring + swirl + damping + a wave that only depended on
// x) pulled every particle onto ONE trajectory: after ~9 min the 1M particles landed on a handful
// of pixels and the additive draw into the same pixels stalled the GPU (frame span 6 ms -> 120 ms,
// 120 fps -> ~40 fps; with a stronger damped spring 6 ms -> 380 ms within 16 s, scripts/soak-ui.mjs
// and the P01 report). This test integrates the fragment on the CPU exactly like the template
// (crates/shader-compiler/src/template.rs: v += a * dt; p += v * dt; f32, dt = 1/120, the seed of
// packages/vfx seedFreeParticles) and checks that the cloud stays spread over a long run.
import { describe, expect, it } from 'vitest';
import { seedFreeParticles } from '@render-riff/vfx';
import defaultGlsl from './acceleration-default.glsl?raw';
// U09 (Q23): the committed sketch is what `npm run dev` loads, so it gets the same check.
import sketchGlsl from '../../../../../../sketches/default/acceleration.glsl?raw';

type Vec = [number, number, number];
type Accel = (p: Vec, v: Vec, t: number) => Vec;
const f = Math.fround;

/** The fragment in acceleration-default.glsl, term by term (pinned below against the file). */
const DEFAULT_BODY = [
  'vec3 toCenter = -position * 1.5;',
  'vec3 swirl = cross(vec3(0.0, 1.0, 0.0), position) * 1.2;',
  'vec3 flow = vec3(',
  'sin(position.y * 3.0 + time),',
  'sin(position.z * 3.0 + time * 1.3),',
  'sin(position.x * 3.0 + time * 0.7)',
  ');',
  'return toCenter + (swirl - velocity) * 0.6 + flow;',
];
const fixtureDefault: Accel = ([x, y, z], [vx, vy, vz], t) => {
  const flow: Vec = [
    Math.sin(f(y * 3 + t)),
    Math.sin(f(z * 3 + f(t * 1.3))),
    Math.sin(f(x * 3 + f(t * 0.7))),
  ];
  // cross((0,1,0), p) = (z, 0, -x)
  return [
    f(-x * 1.5 + (z * 1.2 - vx) * 0.6 + flow[0]),
    f(-y * 1.5 + (0 - vy) * 0.6 + flow[1]),
    f(-z * 1.5 + (-x * 1.2 - vz) * 0.6 + flow[2]),
  ];
};
/** The default before P01: collapses (kept to prove the check can see a collapse). */
const previousDefault: Accel = ([x, y, z], [vx, vy, vz], t) => [
  f(-x * 1.5 + (z * 1.2 - vx) * 0.6),
  f(-y * 1.5 + (0 - vy) * 0.6 + Math.sin(f(t + x * 2)) * 0.5),
  f(-z * 1.5 + (-x * 1.2 - vz) * 0.6),
];

/** The committed sketch before U09 (swirl - 0.1 * velocity): grows without bound in f32. */
const previousSketch: Accel = ([x, , z], [vx, vy, vz]) => [
  f(-z * 0.5 - vx * 0.1),
  f(0 - vy * 0.1),
  f(x * 0.5 - vz * 0.1),
];

/** The fragment lines of a sketch file (comments, signature and closing brace dropped). */
function fragmentBody(glsl: string): string[] {
  return glsl
    .split('\n')
    .map((l) => l.trim())
    .filter(
      (l) => l !== '' && !l.startsWith('//') && !l.startsWith('vec3 acceleration') && l !== '}',
    );
}

type Run = {
  /** Per sampled minute: share of particles on the most crowded pixel. */
  crowding: number[];
  /** Per sampled minute: whether every position and velocity is finite. */
  finite: boolean[];
};

/**
 * Runs `n` seeded particles for `minutes` of simulated time; returns, per sampled minute, the
 * share of particles on the most crowded pixel of the stage-1 orbit camera at 1920x1080
 * (packages/vfx/src/free/render.ts ORBIT_VS).
 */
function simulate(accel: Accel, n: number, minutes: number): Run {
  const seed = seedFreeParticles(n);
  const p: Vec[] = [];
  const v: Vec[] = [];
  for (let i = 0; i < n; i++) {
    p.push([seed[i * 8]!, seed[i * 8 + 1]!, seed[i * 8 + 2]!]);
    v.push([seed[i * 8 + 4]!, seed[i * 8 + 5]!, seed[i * 8 + 6]!]);
  }
  const dt = f(1 / 120);
  const out: number[] = [];
  const finite: boolean[] = [];
  const steps = minutes * 60 * 120;
  for (let s = 0; s <= steps; s++) {
    const t = f(s / 120);
    if (s % (60 * 120) === 0 && s > 0) {
      const a = t * 0.15;
      const c = Math.cos(a);
      const sn = Math.sin(a);
      const pixels = new Map<number, number>();
      for (const [x, y, z] of p) {
        const wx = x * c - z * sn;
        const depth = 3.5 - (x * sn + z * c);
        const px = Math.floor(((wx * 1.8) / (1920 / 1080) / depth) * 960 + 960);
        const py = Math.floor(((y * 1.8) / depth) * 540 + 540);
        const k = px * 8192 + py;
        pixels.set(k, (pixels.get(k) ?? 0) + 1);
      }
      out.push(Math.max(...pixels.values()) / n);
      finite.push(p.every((q, i) => [...q, ...v[i]!].every(Number.isFinite)));
    }
    for (let i = 0; i < n; i++) {
      const a = accel(p[i]!, v[i]!, t);
      const vi = v[i]!;
      const pi = p[i]!;
      for (let k = 0; k < 3; k++) {
        vi[k] = f(vi[k]! + f(a[k]! * dt));
        pi[k] = f(pi[k]! + f(vi[k]! * dt));
      }
    }
  }
  return { crowding: out, finite };
}

describe('acceleration-default keeps the particles spread (P01)', () => {
  it('is the fragment the CPU model integrates', () => {
    expect(fragmentBody(defaultGlsl)).toEqual(DEFAULT_BODY);
  });

  it('the check sees the previous default collapse within 15 min', () => {
    const c = simulate(previousDefault, 512, 15).crowding;
    expect(c.at(-1)).toBeGreaterThan(0.1);
  }, 120_000);

  it('the default never puts more than 5% of the particles on one pixel over 30 min', () => {
    const r = simulate(fixtureDefault, 512, 30);
    expect(Math.max(...r.crowding)).toBeLessThan(0.05);
    expect(r.finite.every(Boolean)).toBe(true);
  }, 120_000);
});

describe('sketches/default/acceleration.glsl keeps the particles spread (U09, Q23)', () => {
  it('is the fragment the CPU model integrates (the default above, 30 min spread + finite)', () => {
    expect(fragmentBody(sketchGlsl)).toEqual(DEFAULT_BODY);
  });

  it('the check sees the previous sketch blow up within 5 min', () => {
    const r = simulate(previousSketch, 512, 5);
    expect(r.finite.at(-1)).toBe(false);
  }, 120_000);
});
