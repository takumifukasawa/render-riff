// T407 (decision 0011 #15 - #18; plan A2, A3): the post chain (bloom -> tonemap -> grade) with
// real WebGPU, through `graph.postProbe`: a 256x144 graph built like the host's (declareHostGraph)
// with fixed post settings and a known pattern written into `scene`; the debug tap reads back
// `tonemapped` (display-linear), `encoded` (sRGB) and the bloom mips. CPU references:
// @render-riff/render-graph/standard post-math (also covered by vitest).
import { expect, test } from './fixtures';
import { withDeveloper, withLayout } from './ui';
import type { Page } from '@playwright/test';
import { linearToSrgb } from '@render-riff/gpu-pass';
import { tonemap, TONEMAP_MODES } from '@render-riff/render-graph/standard';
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

test('timing: the post chain alone at 1080p and 4K, defaults vs bloom off + tonemap none (logged)', async ({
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

test('HUD: bloom on / off and the tonemap mode drive the host post params', async ({ hook }) => {
  const { editor } = hook;
  // U06: the post rows are in the Inspector (Production)
  await withLayout(editor, 'production', async () => {
    const bloom = editor.getByTestId('param-bloom-enabled');
    await expect(bloom).toHaveAttribute('aria-pressed', 'true');
    await bloom.click();
    await expect(bloom).toHaveAttribute('aria-pressed', 'false');
    await editor.getByTestId('param-tonemap-mode-neutral').click();
    await expect(editor.getByTestId('param-tonemap-mode-neutral')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(editor.getByTestId('param-tonemap-mode-aces')).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    await bloom.click();
    await editor.getByTestId('param-tonemap-mode-aces').click();
    await expect(bloom).toHaveAttribute('aria-pressed', 'true');
    await expect(editor.getByTestId('param-tonemap-mode-aces')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });
});

test('HUD: every post param is an inspector row (R404; U03: generated from the declarations)', async ({
  hook,
}) => {
  const { editor } = hook;
  // U06: the Inspector is in Production
  await withLayout(editor, 'production', async () => {
    const intensity = editor.getByTestId('param-bloom-intensity');
    await intensity.fill('3');
    await intensity.blur(); // drop the local drag value: the slider now shows what the engine reports
    await expect(intensity).toHaveValue('3');
    const tintG = editor.getByTestId('param-bloom-tint-g');
    await tintG.fill('0.52');
    await tintG.blur();
    await expect(tintG).toHaveValue('0.52');
    const user0 = editor.getByTestId('param-grade-user0');
    await user0.fill('0.4');
    await user0.blur();
    await expect(user0).toHaveValue('0.4');
    const p7 = editor.getByTestId('param-fullpass-p7');
    await p7.fill('0.8');
    await p7.blur();
    await expect(p7).toHaveValue('0.8');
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
