// T407 (decision 0011 #15 - #18; plan A2, A3): the post chain (bloom -> tonemap -> grade) with
// real WebGPU, through `graph.postProbe`: a 256x144 graph built like the host's (declareHostGraph)
// with fixed post settings and a known pattern written into `scene`; the debug tap reads back
// `tonemapped` (display-linear), `encoded` (sRGB) and the bloom mips. CPU references:
// @render-riff/render-graph/standard post-math (also covered by vitest).
import { expect, test } from './fixtures';
import { openSettings, withDeveloper, withLayout } from './ui';
import type { Page } from '@playwright/test';
import { linearToSrgb } from '@render-riff/gpu-pass';
import { tonemap, TONEMAP_MODES } from '@render-riff/render-graph/standard';
import { postWgsl } from './post-wgsl';
import type { PostHistoryStep, PostPassProbeSpec } from '../src/renderer/src/host/post-pass-probe';
import type { HostStats } from '../src/renderer/src/host/render-host';
import type { PostProbeResult, PostProbeSpec } from '../src/renderer/src/host/graph-test-hook';

const W = 256;
const H = 144;

const probe = (page: Page, spec: PostProbeSpec): Promise<PostProbeResult> =>
  page.evaluate((s) => window.__renderRiffTest!.graph.postProbe(s), spec);

/** R channel of `tonemapped` at (x, y). */
const at = (r: PostProbeResult, x: number, y: number, c = 0) => r.tonemapped[(y * W + x) * 4 + c]!;

/** Bloom-added energy per texel (R): `with` - `base`. */
function added(withBloom: PostProbeResult, base: PostProbeResult): Float64Array {
  const d = new Float64Array(W * H);
  for (let i = 0; i < W * H; i++) d[i] = withBloom.tonemapped[i * 4]! - base.tonemapped[i * 4]!;
  return d;
}

const total = (d: Float64Array) => d.reduce((a, b) => a + b, 0);

/** Radius around the impulse centre (128, 72) holding 90 % of the energy. */
function radius90(d: Float64Array): number {
  const items: Array<[number, number]> = [];
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++)
      items.push([Math.hypot(x + 0.5 - W / 2, y + 0.5 - H / 2), d[y * W + x]!]);
  items.sort((a, b) => a[0] - b[0]);
  const sum = items.reduce((a, [, e]) => a + e, 0);
  let acc = 0;
  for (const [r, e] of items) {
    acc += e;
    if (acc >= 0.9 * sum) return r;
  }
  return Infinity;
}

// exposure keeps the impulse and its bloom below 1, so tonemap `none` (clamp) stays linear
const IMPULSE = { kind: 'impulse', value: 8, size: 8 } as const;
const LINEAR = { mode: 'none', exposure: -5 } as const;

test.describe.configure({ mode: 'serial' });

test('A3: tonemap of 0 / 0.18 / 1 / 10 / 100 matches the CPU curves within 1/255 (every mode)', async ({
  hook,
}) => {
  const values = [0, 0.18, 1, 10, 100];
  const band = W / values.length;
  for (const mode of TONEMAP_MODES)
    for (const exposure of mode === 'aces' ? [0, -1.5] : [0]) {
      const r = await probe(hook.page, {
        pattern: { kind: 'patches', values },
        bloom: { enabled: false },
        tonemap: { mode, exposure },
      });
      const rows: string[] = [];
      values.forEach((v, i) => {
        const x = Math.floor(i * band + band / 2);
        const want = tonemap([v, v, v], mode, exposure);
        for (let c = 0; c < 3; c++) {
          const got = at(r, x, H / 2, c);
          expect(
            Math.abs(got - want[c]!),
            `${mode} ev ${exposure} ${v} ch ${c}`,
          ).toBeLessThanOrEqual(1 / 255);
          const byte = r.encoded[((H / 2) * W + x) * 4 + c]!;
          expect(Math.abs(byte - Math.round(linearToSrgb(want[c]!) * 255))).toBeLessThanOrEqual(1);
        }
        rows.push(`${v}->${at(r, x, H / 2).toFixed(4)} (cpu ${want[0].toFixed(4)})`);
      });
      console.log(`[post] A3 ${mode} ev ${exposure}: ${rows.join(', ')}`);
    }
});

test('A2 (i): below the bloom threshold the output equals the input (+-1/255)', async ({
  hook,
}) => {
  // default knee 0.5: nothing below threshold x (1 - knee) = 0.5 blooms; intensity x10 magnifies leaks
  const cases: Array<{ values: number[]; knee: number }> = [
    { values: [0, 0.1, 0.25, 0.4, 0.49], knee: 0.5 },
    { values: [0.5, 0.7, 0.9, 0.95, 0.99], knee: 0 },
  ];
  for (const { values, knee } of cases) {
    const r = await probe(hook.page, {
      pattern: { kind: 'patches', values },
      bloom: { enabled: true, threshold: 1, knee, intensity: 10, spread: 0.8 },
      tonemap: { mode: 'none', exposure: 0 },
    });
    const band = W / values.length;
    let maxDiff = 0;
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const v = values[Math.min(values.length - 1, Math.floor(x / band))]!;
        for (let c = 0; c < 3; c++) maxDiff = Math.max(maxDiff, Math.abs(at(r, x, y, c) - v));
      }
    console.log(`[post] A2(i) knee ${knee} maxDiff ${maxDiff.toExponential(2)} levels ${r.levels}`);
    expect(r.levels).toBe(7);
    expect(maxDiff).toBeLessThanOrEqual(1 / 255);
  }
});

test('A2 (ii): the 90 %-energy radius of an impulse grows monotonically with spread', async ({
  hook,
}) => {
  const base = await probe(hook.page, {
    pattern: IMPULSE,
    bloom: { enabled: false },
    tonemap: LINEAR,
  });
  const radii: number[] = [];
  for (const spread of [0.3, 0.6, 0.9]) {
    const r = await probe(hook.page, {
      pattern: IMPULSE,
      bloom: { enabled: true, intensity: 1, spread },
      tonemap: LINEAR,
    });
    expect(r.max['tonemapped']).toBeLessThan(1); // no clamp: linear
    const d = added(r, base);
    radii.push(radius90(d));
    console.log(
      `[post] A2(ii) spread ${spread} r90 ${radii.at(-1)!.toFixed(2)} energy ${total(d).toFixed(4)}`,
    );
  }
  expect(radii[0]!).toBeLessThan(radii[1]!);
  expect(radii[1]!).toBeLessThan(radii[2]!);
});

test('A2 (iii): the added energy is linear in intensity (+-2 %)', async ({ hook }) => {
  const base = await probe(hook.page, {
    pattern: IMPULSE,
    bloom: { enabled: false },
    tonemap: LINEAR,
  });
  const per: Array<[number, number]> = [];
  for (const intensity of [0.5, 1, 2, 4]) {
    const r = await probe(hook.page, {
      pattern: IMPULSE,
      bloom: { enabled: true, intensity, spread: 0.7 },
      tonemap: LINEAR,
    });
    expect(r.max['tonemapped']).toBeLessThan(1);
    per.push([intensity, total(added(r, base)) / intensity]);
  }
  const ref = per.find(([i]) => i === 1)![1];
  console.log(
    `[post] A2(iii) energy / intensity ${per.map(([i, e]) => `${i}:${e.toFixed(5)}`).join(' ')}`,
  );
  expect(ref).toBeGreaterThan(0);
  for (const [i, e] of per)
    expect(Math.abs(e / ref - 1), `intensity ${i}`).toBeLessThanOrEqual(0.02);
});

test('A2 (iv): NaN / Inf / huge input -> every post output finite (each tonemap mode)', async ({
  hook,
}) => {
  for (const mode of TONEMAP_MODES) {
    const r = await probe(hook.page, {
      pattern: { kind: 'nonfinite' },
      bloom: { enabled: true, intensity: 2, spread: 0.8 },
      tonemap: { mode, exposure: 0 },
    });
    console.log(`[post] A2(iv) ${mode} finite ${JSON.stringify(r.finite)}`);
    expect(Object.keys(r.finite)).toEqual(
      expect.arrayContaining([
        'tonemapped',
        'graded',
        'encoded',
        'bloom/0',
        'bloom/6',
        'bloomCombine/0',
      ]),
    );
    for (const [name, ok] of Object.entries(r.finite)) expect(ok, name).toBe(true);
    expect(r.max['tonemapped']).toBeLessThanOrEqual(1);
    expect(r.max['graded']).toBeLessThanOrEqual(1);
    // the 0.5 grey around the bad texels is still drawn (a NaN does not black out the frame;
    // the +Inf / 1e6 texels bloom, so it may only get brighter)
    const want = tonemap([0.5, 0.5, 0.5], mode)[0];
    expect(at(r, 200, 120)).toBeGreaterThanOrEqual(want - 0.01);
  }
});

test('timing: the post chain alone at 1080p and 4K, defaults vs bloom off + tonemap none (logged) @perf', async ({
  hook,
}) => {
  test.setTimeout(120_000);
  for (const [width, height] of [
    [1920, 1080],
    [3840, 2160],
  ] as const) {
    const t = await hook.page.evaluate((o) => window.__renderRiffTest!.graph.postTiming(o), {
      width,
      height,
      frames: 200,
    });
    console.log(
      `[post] timing ${width}x${height} submit->done ms: on median ${t.on.median.toFixed(3)} mean ${t.on.mean.toFixed(3)} | off median ${t.off.median.toFixed(3)} mean ${t.off.mean.toFixed(3)} | delta median ${(t.on.median - t.off.median).toFixed(3)}`,
    );
    if (t.gpuOn && t.gpuOff)
      console.log(
        `[post] timing ${width}x${height} GPU ms (timestamps, pattern end -> after grade): on median ${t.gpuOn.median.toFixed(3)} mean ${t.gpuOn.mean.toFixed(3)} | off median ${t.gpuOff.median.toFixed(3)} mean ${t.gpuOff.mean.toFixed(3)}`,
      );
    for (const v of [t.on.median, t.off.median]) expect(Number.isFinite(v)).toBe(true);
  }
});

// P401 / FP1: every post param is a field of the Post Process Volume (scene edits: p401.spec.ts).
test('HUD: every full pass param is a row of the Post Process Volume that authors it (R404, FP1)', async ({
  hook,
}) => {
  const { editor, page } = hook;
  const live = (id: string) =>
    page.evaluate((k) => window.__renderRiffTest!.graph.failure.postValues()[k], id);
  // U06: the Inspector is in Production
  await withLayout(editor, 'production', async () => {
    await openSettings(editor);
    await expect(editor.getByTestId('inspector-section-fullpass')).toHaveCount(0);
    await editor.getByTestId('inspector-post-volume-select').click();
    const row = (key: string) => editor.getByTestId(`inspector-post-fullpass-${key}`);
    for (const key of ['enabled', 'mode-scene', 'mode-post', 'blend-replace', 'blend-add'])
      await expect(row(key), key).toBeVisible();
    for (const key of ['scale', ...Array.from({ length: 8 }, (_, i) => `p${i}`)])
      await expect(row(key), key).toBeVisible();
    const type = async (key: string, text: string) => {
      await row(key).click();
      await editor.keyboard.press('ControlOrMeta+a');
      await editor.keyboard.type(text);
      await editor.keyboard.press('Enter');
    };
    const steps: [string, () => Promise<void>, () => Promise<void>, unknown, unknown][] = [
      ['p7', () => type('p7', '0.8'), () => type('p7', '0'), 0.8, 0],
      ['scale', () => type('scale', '0.25'), () => type('scale', '1'), 0.25, 1],
      ['mode', () => row('mode-post').click(), () => row('mode-scene').click(), 'post', 'scene'],
      [
        'blend',
        () => row('blend-add').click(),
        () => row('blend-replace').click(),
        'add',
        'replace',
      ],
      ['enabled', () => row('enabled').click(), () => row('enabled').click(), true, false],
    ];
    for (const [key, there, back, on, off] of steps) {
      await there();
      await expect.poll(() => live(`fullpass.${key}`), key).toBe(on);
      if (key === 'scale') await expect(row('scale')).toHaveAttribute('aria-valuetext', '0.25');
      await back();
      await expect.poll(() => live(`fullpass.${key}`), key).toBe(off);
    }
  });
});

test('per-pass GPU timings are measured, not all 0 ms (P02)', async ({ hook }) => {
  const { page } = hook;
  // P01 found every pass at 0.00 ms while the frame span worked. With timestamp-query at least
  // one pass of the host graph must read > 0 (the rolling means settle within a few seconds).
  let passes: Record<string, { gpuMs: number | null }> = {};
  await expect
    .poll(
      async () => {
        const t = await page.evaluate(() => window.__renderRiffTest!.graph.timings());
        if (!t || t.source !== 'gpu') return `source ${t?.source ?? 'none'}`;
        passes = t.passes;
        const max = Math.max(0, ...Object.values(t.passes).map((p) => p.gpuMs ?? 0));
        return max > 0 ? 'ok' : `max ${max} over ${Object.keys(t.passes).length} passes`;
      },
      { timeout: 20_000 },
    )
    .toBe('ok');
  console.log(
    `[post] P02 passGpuMs=${JSON.stringify(Object.fromEntries(Object.entries(passes).map(([k, v]) => [k, v.gpuMs])))}`,
  );
});

test('HUD: the GPU timings section shows the frame span and the passes (R404)', async ({
  hook,
}) => {
  const { editor } = hook;
  // U03: the timings are in the Developer panel (Production only)
  await withDeveloper(editor, async () => {
    await expect(editor.getByTestId('timings-head')).toContainText('frame span');
    await expect(editor.getByTestId('timings-passes').locator('li').first()).toBeVisible({
      timeout: 20_000,
    });
  });
});

// G5: user post passes. The probe graph checks the HDR path; the rest runs on the live graph's
// stage-1 view (WGSL given directly: no compiler, no files).
test('G5: 4.0 written at beforeBloom reaches bloom; the same pass at afterTonemap does not', async ({
  hook,
}) => {
  // a 16x16 block of 4.0 in the middle of a black image
  const wgsl = postWgsl(
    'if (all(abs(uv * frame.resolution - frame.resolution * 0.5) < vec2f(8.0))) { r = vec3f(4.0); }',
  );
  const run = (point: PostPassProbeSpec['point']) =>
    probe(hook.page, {
      pattern: { kind: 'patches', values: [0] },
      tonemap: { mode: 'none' },
      passes: [{ id: 'block', point, priority: 0, wgsl }],
    });
  const before = await run('beforeBloom');
  const after = await run('afterTonemap');
  console.log(
    `[post] G5 bloom before ${JSON.stringify(before.max)} after ${JSON.stringify(after.max)}`,
  );
  expect(before.max['bloom/0']).toBeGreaterThan(1);
  expect(at(before, W / 2 + 14, H / 2)).toBeGreaterThan(0.01); // the glow outside the block
  expect(at(before, W / 2, H / 2)).toBeCloseTo(1, 3); // tonemap `none` clamps
  expect(after.max['bloom/0']).toBe(0);
  expect(at(after, W / 2 + 14, H / 2)).toBe(0);
  expect(at(after, W / 2, H / 2)).toBeCloseTo(4, 2); // after the tonemap nothing clamps
});

// G5P1b: a pass that reads its previous output, frame by frame on a graph of its own.
test.describe('G5P1b: prev', () => {
  // the left half of the input leaves a trail that halves every frame
  const TRAIL = postWgsl('r = max(select(vec3f(0.0), c, uv.x < 0.5), prev(uv) * 0.5);');
  const ON: PostHistoryStep = { input: [0.8, 0.4, 0] };
  const DARK: PostHistoryStep = { input: [0, 0, 0] };
  const run = (page: Page, steps: PostHistoryStep[], o: Partial<PostPassProbeSpec> = {}) =>
    page.evaluate((a) => window.__renderRiffTest!.graph.postHistoryProbe(a.spec, a.steps), {
      spec: { id: 't', point: 'final' as const, priority: 0, wgsl: TRAIL, ...o },
      steps,
    });
  const red = (rows: number[][]) => rows.map((c) => c[0]!);
  const near = (got: number[], want: number[]) => {
    expect(got).toHaveLength(want.length);
    want.forEach((v, i) =>
      expect(Math.abs(got[i]! - v), `step ${i}: ${got.join(' ')}`).toBeLessThan(2e-3),
    );
  };

  test('a trail decays as computed, through a move and scale changes', async ({ hook }) => {
    const r = await run(hook.page, [
      DARK, // the first frame of a history sees the input as prev
      ON,
      DARK,
      { ...DARK, activeScale: 0.5 },
      { ...DARK, activeScale: 0.75 },
      { ...DARK, place: { point: 'beforeBloom', priority: 5 } },
    ]);
    console.log(`[post] G5P1b trail ${JSON.stringify(r)}`);
    near(red(r.left), [0, 0.8, 0.4, 0.2, 0.1, 0.05]);
    near(red(r.right), [0, 0, 0, 0, 0, 0]); // the edge stayed in the middle
    near(
      r.left.map((c) => c[1]!),
      [0, 0.4, 0.2, 0.1, 0.05, 0.025],
    );
    expect(r.sizes.map((s) => s.width)).toEqual([256, 256, 256, 128, 192, 256]);
    expect(r.bytes).toEqual(Array<number>(6).fill(256 * 144 * 8));
  });

  test('restarts from the input: a render-size change, and after it was off', async ({ hook }) => {
    // first frame: prev is the input, so 0.6 * 0.5 on the right half
    const GREY: PostHistoryStep = { input: [0.6, 0, 0] };
    const size = { width: 200, height: 100 };
    const r = await run(hook.page, [
      GREY,
      ON,
      { ...DARK, size },
      { ...GREY, size },
      { ...DARK, size, off: true },
      { ...DARK, size },
    ]);
    near(red(r.right), [0.3, 0.15, 0, 0, 0, 0]);
    near(red(r.left), [0.6, 0.8, 0, 0.6, 0, 0]);
    expect(r.bytes.slice(1, 3)).toEqual([256 * 144 * 8, 200 * 100 * 8]);
  });

  test('mix is in the history; NaN and Inf are not', async ({ hook }) => {
    const add = postWgsl('r = prev(uv) + vec3f(0.25);');
    const mixed = await run(hook.page, [DARK, DARK, DARK], { wgsl: add, mix: 0.5 });
    near(red(mixed.left), [0.125, 0.1875, 0.21875]);
    // bits computed at run time: WGSL refuses a constant NaN
    const bad = postWgsl(`r = prev(uv) + vec3f(0.25);
      if (c.r > 0.5) {
        r = vec3f(bitcast<f32>(0x7fc00000u + u32(p(0u))), bitcast<f32>(0x7f800000u + u32(p(0u))), -1.0);
      }`);
    const r = await run(hook.page, [{ input: [1, 0, 0] }, DARK], { wgsl: bad });
    console.log(`[post] G5P1b non-finite ${JSON.stringify(r.left)}`);
    expect(r.left[1]![0]).toBeCloseTo(0.25, 3);
    expect(Number.isFinite(r.left[1]![1])).toBe(true);
    expect(r.left[1]![1]).toBeGreaterThan(1000);
    expect(r.left[1]![2]).toBeCloseTo(-0.75, 3); // finite negatives stay
  });
});

test.describe('G5: user post passes on the live graph (stage-1 view)', () => {
  const add = (page: Page, ...specs: PostPassProbeSpec[]) =>
    page.evaluate((all) => {
      for (const s of all) window.__renderRiffTest!.graph.addPostPass(s);
    }, specs);
  const mean = async (page: Page, name: string) =>
    (await page.evaluate((n) => window.__renderRiffTest!.graph.sample('stage1', n), name)).mean;
  const passes = (page: Page) =>
    page.evaluate(() => window.__renderRiffTest!.graph.json()!.views[0]!.passes);
  const stats = (page: Page): Promise<HostStats> =>
    page.evaluate(() => window.__renderRiffTest!.graph.stats());
  const closeTo = (got: number[], want: number[]) =>
    want.forEach((v, c) =>
      expect(Math.abs(got[c]! - v), `ch ${c}: ${got[c]} vs ${v}`).toBeLessThan(2e-3),
    );
  const CONSTANT = postWgsl('r = vec3f(p(0u), p(1u), p(2u));');
  const ADD = postWgsl('r = c + vec3f(p(0u), p(1u), p(2u));');
  const TWICE = postWgsl('r = c * 2.0;');

  test.afterEach(async ({ hook }) => {
    await hook.page.evaluate(() => {
      const g = window.__renderRiffTest!.graph;
      g.failure.setPanic('off');
      g.failure.repairPasses();
      g.removePostPasses();
    });
  });

  test('a known colour at each point; priority order; mix', async ({ hook }) => {
    const { page } = hook;
    const plain = await passes(page);
    for (const [point, target] of [
      ['beforeBloom', 'scene'],
      ['afterTonemap', 'tonemapped'],
      ['final', 'graded'],
    ] as const) {
      // added last, runs first: (colour) x 2, then half way to 0
      await add(
        page,
        { id: 'half', point, priority: 2, wgsl: CONSTANT, params: [0, 0, 0], mix: 0.5 },
        { id: 'twice', point, priority: 1, wgsl: TWICE },
        { id: 'colour', point, priority: 0, wgsl: CONSTANT, params: [0.25, 0.5, 0.125] },
      );
      await hook.waitFrames(3);
      const list = await passes(page);
      const i = list.indexOf('post:colour');
      expect(list.slice(i, i + 3)).toEqual(['post:colour', 'post:twice', 'post:half']);
      closeTo(await mean(page, target), [0.25, 0.5, 0.125]);
      await page.evaluate(() => window.__renderRiffTest!.graph.removePostPasses());
    }
    await add(page, {
      id: 'c',
      point: 'final',
      priority: 0,
      wgsl: CONSTANT,
      params: [0.25, 0.5, 0.125],
    });
    await hook.waitFrames(3);
    // the encode shows it (sRGB; the canvas format may be bgra)
    const enc = (await mean(page, 'encoded')).slice(0, 3).sort();
    const want = [0.125, 0.25, 0.5].map((v) => linearToSrgb(v));
    enc.forEach((v, c) => expect(Math.abs(v - want[c]!)).toBeLessThan(1 / 255));
    await page.evaluate(() => window.__renderRiffTest!.graph.removePostPasses());
    await hook.waitFrames(3);
    expect(await passes(page)).toEqual(plain);
  });

  test('one that throws is skipped alone; panic bypass removes all of them', async ({ hook }) => {
    const { page } = hook;
    await add(
      page,
      { id: 'bad', point: 'beforeBloom', priority: 0, wgsl: CONSTANT, params: [1, 1, 1] },
      { id: 'black', point: 'final', priority: 0, wgsl: CONSTANT },
      { id: 'good', point: 'final', priority: 1, wgsl: ADD, params: [0, 0.5, 0] },
    );
    await hook.waitFrames(3);
    closeTo(await mean(page, 'scene'), [1, 1, 1]);
    await page.evaluate(() => window.__renderRiffTest!.graph.failure.breakPass('post:bad'));
    await expect.poll(async () => (await stats(page)).failedPasses).toEqual(['post:bad']);
    await hook.waitFrames(5);
    expect((await stats(page)).postFallback).toBe(false);
    const list = await passes(page);
    expect(list).not.toContain('post:bad');
    expect(list).toEqual(
      expect.arrayContaining(['bloom', 'tonemap', 'grade', 'post:black', 'post:good']),
    );
    closeTo(await mean(page, 'graded'), [0, 0.5, 0]); // not the fallback's scene
    expect((await mean(page, 'scene'))[0]).toBeLessThan(0.99); // the bad pass no longer draws

    await page.evaluate(() => window.__renderRiffTest!.graph.failure.setPanic('bypass'));
    await expect.poll(async () => (await stats(page)).panic).toBe('bypass');
    await hook.waitFrames(3);
    expect((await passes(page)).filter((n) => n.startsWith('post:'))).toEqual([]);
    expect(Math.abs((await mean(page, 'graded'))[1] - 0.5)).toBeGreaterThan(0.05); // the plain scene
  });

  test('G5P1b: prev on the live graph: timed, starts again after a bypass and a device loss', async ({
    hook,
  }) => {
    const { page } = hook;
    // rises to 1 and stays; the first frame of a history is the input (0.25) + 0.004
    const wgsl = postWgsl('r = min(prev(uv) + vec3f(0.004), vec3f(1.0));');
    await add(
      page,
      { id: 'dark', point: 'final', priority: 0, wgsl: CONSTANT, params: [0.25, 0.25, 0.25] },
      { id: 'rise', point: 'final', priority: 1, wgsl, prev: true },
    );
    const value = async () => (await mean(page, 'graded'))[0]!;
    const bytes = () => page.evaluate(() => window.__renderRiffTest!.graph.postHistoryBytes());
    await expect.poll(value, { timeout: 60_000 }).toBeGreaterThan(0.99);
    expect(await bytes()).toBeGreaterThan(0);
    const timings = await page.evaluate(() => window.__renderRiffTest!.graph.timings()!.passes);
    expect(Object.keys(timings)).toContain('stage1/post:rise');

    const setPanic = (mode: 'off' | 'bypass') =>
      page.evaluate((m) => window.__renderRiffTest!.graph.failure.setPanic(m), mode);
    await setPanic('bypass');
    await hook.waitFrames(3);
    await setPanic('off');
    await hook.waitFrames(2);
    expect(await value()).toBeLessThan(0.95);

    await expect.poll(value, { timeout: 60_000 }).toBeGreaterThan(0.99);
    const count = (await stats(page)).recovery.count;
    await page.evaluate(() => window.__renderRiffTest!.graph.failure.loseDevice());
    await expect
      .poll(async () => (await stats(page)).recovery.count, { timeout: 30_000 })
      .toBe(count + 1);
    await hook.waitFrames(2);
    expect(await value()).toBeLessThan(0.95);
    expect((await stats(page)).failedPasses).toEqual([]);
  });
});
