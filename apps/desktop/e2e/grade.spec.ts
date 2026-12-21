// T409 (decision 0011 #8, #13, #15, #18): the grade stage and the full fragment-shader pass on the
// real app. Everything goes through the engine-side apply path (compile -> RevisionGate -> host
// pipeline swap), the debug tap reads the live host graph (`scene`, `graded`), and built-in grade
// values are checked against the CPU references in render-graph `standard` grade-math.
//
//  - full pass as scene source draws a known colour; the grade() slot edit changes `graded`;
//  - an edit with an error shows its GLSL line and the last good pipeline keeps drawing;
//  - the full pass sees its own previous frame (accumulation) and its NaN output is guarded;
//  - a Tint-rejecting full-pass edit reports the right GLSL line (probe `if_sample`);
//  - post placement + add blend, built-in Recolor / Blackout / Vignette / CA / LUT;
//  - apply latency of both modes (median / p95 over 20 applies; logged for A7).
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './fixtures';
import {
  attributeOverVsyncs,
  classifyVsyncs,
  intervalsOfTicks,
  tickAfter,
  type TickInterval,
} from '../../../scripts/vsync.mjs';
import {
  cdpTraceStart,
  cdpTraceStop,
  describeOutside,
  explainForLog,
  traceStart,
  traceStop,
} from './frame-attribution';
import { clearSelection, openSettings, withLayout } from './ui';
import type { Page } from '@playwright/test';
import { linearToSrgb, srgbToLinear } from '@render-riff/gpu-pass';
import {
  DEFAULT_FULL_PASS_GLSL,
  DEFAULT_GRADE_GLSL,
  recolor,
} from '@render-riff/render-graph/standard';
import { PROBES, errorLine } from './tint-probes';

const GRADE = 'post.grade';
const FULL = 'post.fullpass';
const VIEW = 'stage1';

const setPost = (page: Page, v: Record<string, unknown> | null) =>
  page.evaluate((x) => window.__renderRiffTest!.graph.setPost(x as never), v);
const sample = (
  page: Page,
  name: string,
  region?: { x: number; y: number; width: number; height: number },
) =>
  page.evaluate(([v, n, r]) => window.__renderRiffTest!.graph.sample(v, n, r), [
    VIEW,
    name,
    region,
  ] as const);
const apply = (page: Page, id: string, text: string) =>
  page.evaluate(([i, t]) => window.__renderRiffTest!.userPass.apply(i, t), [id, text] as const);
/** `apply` with its start on the page's wall clock (the clock of `timing.ticks`; CS05). */
const applyTimed = (page: Page, id: string, text: string) =>
  page.evaluate(
    async ([i, t]) => {
      const startedAt = performance.timeOrigin + performance.now();
      const r = await window.__renderRiffTest!.userPass.apply(i, t);
      return { ...r, startedAt };
    },
    [id, text] as const,
  );
const frames = async (page: Page, n = 4) => {
  const f0 = await page.evaluate(() => window.__renderRiffTest!.engineStats().frames);
  await expect
    .poll(() => page.evaluate(() => window.__renderRiffTest!.engineStats().frames))
    .toBeGreaterThanOrEqual(f0 + n);
};
const near = (got: ArrayLike<number>, want: ArrayLike<number>, tol: number, what: string) => {
  for (let i = 0; i < want.length; i++)
    expect(
      Math.abs(got[i]! - want[i]!),
      `${what} ch ${i}: got ${got[i]} want ${want[i]}`,
    ).toBeLessThanOrEqual(tol);
};
const colorShader = (r: number, g: number, b: number) =>
  `void main() {\n    outColor = vec4(${r}, ${g}, ${b}, 1.0);\n}\n`;

test.describe.configure({ mode: 'serial' });

test.beforeEach(async ({ hook }) => {
  // linear display: no bloom, tonemap none, everything off
  await setPost(hook.page, null);
  await setPost(hook.page, { 'bloom.enabled': false, 'tonemap.mode': 'none' });
  await apply(hook.page, GRADE, DEFAULT_GRADE_GLSL);
  await apply(hook.page, FULL, DEFAULT_FULL_PASS_GLSL);
  await frames(hook.page);
});

// The app is shared by every spec of the worker: leave the post chain as found.
test.afterEach(async ({ hook }) => {
  await setPost(hook.page, null);
  await apply(hook.page, GRADE, DEFAULT_GRADE_GLSL);
  await apply(hook.page, FULL, DEFAULT_FULL_PASS_GLSL);
});

test('full pass as scene source draws a known colour; the grade() slot edit changes the output', async ({
  hook,
}) => {
  const { page } = hook;
  await setPost(page, { 'fullpass.enabled': true, 'fullpass.mode': 'scene' });
  const r = await apply(page, FULL, colorShader(0.25, 0.5, 0.75));
  expect(r.status).toBe('applied');
  await frames(page);
  const scene = await sample(page, 'scene');
  near(scene.mean, [0.25, 0.5, 0.75], 1e-3, 'scene');
  const base = await sample(page, 'graded');
  near(base.mean, [0.25, 0.5, 0.75], 2e-3, 'graded (identity slot)');

  const e1 = await apply(
    page,
    GRADE,
    'vec3 grade(vec3 color, vec2 uv) {\n    return color.bgr;\n}\n',
  );
  expect(e1.status).toBe('applied');
  await frames(page);
  near((await sample(page, 'graded')).mean, [0.75, 0.5, 0.25], 2e-3, 'graded (bgr slot)');

  // uses a param: rrParam(0) = grade.user0
  const e2 = await apply(
    page,
    GRADE,
    'vec3 grade(vec3 color, vec2 uv) {\n    return color * rrParam(0);\n}\n',
  );
  expect(e2.status).toBe('applied');
  await setPost(page, { 'grade.user0': 0.5 });
  await frames(page);
  near((await sample(page, 'graded')).mean, [0.125, 0.25, 0.375], 2e-3, 'graded (param slot)');
});

test('an edit with an error shows the GLSL line and the last good slot keeps drawing', async ({
  hook,
}) => {
  const { page } = hook;
  await setPost(page, { 'fullpass.enabled': true, 'fullpass.mode': 'scene' });
  await apply(page, FULL, colorShader(0.4, 0.4, 0.4));
  const good = 'vec3 grade(vec3 color, vec2 uv) {\n    return color * 0.5;\n}\n';
  expect((await apply(page, GRADE, good)).status).toBe('applied');
  await frames(page);
  near((await sample(page, 'graded')).mean, [0.2, 0.2, 0.2], 2e-3, 'good slot');

  // naga rejects: undeclared identifier on line 2
  const bad = 'vec3 grade(vec3 color, vec2 uv) {\n    return nope * 0.5;\n}\n';
  const r = await apply(page, GRADE, bad);
  expect(r.status).toBe('compile-failed');
  const d = r.diagnostics![0]!;
  expect(d.path).toBe('sketches/post/grade.glsl');
  expect(bad.slice(d.range!.from, d.range!.to)).toBe('nope');
  expect(bad.slice(0, d.range!.from).split('\n').length).toBe(2);
  await frames(page);
  near((await sample(page, 'graded')).mean, [0.2, 0.2, 0.2], 2e-3, 'last good after the error');

  // a slot may not call texture() / derivatives: the template lint names the line too
  const lint =
    'vec3 grade(vec3 color, vec2 uv) {\n    float a = dFdx(uv.x);\n    return color * a;\n}\n';
  const l = await apply(page, GRADE, lint);
  expect(l.status).toBe('compile-failed');
  expect(lint.slice(0, l.diagnostics![0]!.range!.from).split('\n').length).toBe(2);

  // fixing it clears the diagnostics and goes live
  const fixed = await apply(page, GRADE, good.replace('0.5', '0.25'));
  expect(fixed.status).toBe('applied');
  expect(fixed.diagnostics).toEqual([]);
  await frames(page);
  near((await sample(page, 'graded')).mean, [0.1, 0.1, 0.1], 2e-3, 'fixed slot');
});

test('the full pass sees its own previous frame (accumulates) and a NaN output is guarded', async ({
  hook,
}) => {
  const { page } = hook;
  await setPost(page, { 'fullpass.enabled': true, 'fullpass.mode': 'scene' });
  // x' = 0.5 x + 0.25 -> converges to 0.5 from 0
  const acc =
    'void main() {\n    outColor = vec4(rrPrevLod(vUv, 0.0).rgb * 0.5 + vec3(0.25), 1.0);\n}\n';
  expect((await apply(page, FULL, acc)).status).toBe('applied');
  await frames(page, 40);
  const settled = (await sample(page, 'scene')).mean;
  near(settled, [0.5, 0.5, 0.5], 2e-3, 'accumulated');
  // it really is the previous frame, not a constant: switch to x' = 0.9 x (decays toward 0)
  const decay = 'void main() {\n    outColor = vec4(rrPrevLod(vUv, 0.0).rgb * 0.9, 1.0);\n}\n';
  await apply(page, FULL, decay);
  await frames(page, 10);
  const dec = (await sample(page, 'scene')).mean;
  expect(dec[0]).toBeLessThan(0.5);
  expect(dec[0]).toBeGreaterThan(0.05);

  // NaN / Inf out of the shader: guarded, so scene stays finite (and the feedback does not stick)
  const nan =
    'void main() {\n    float z = rrParam(0);\n    outColor = vec4(z / z, 1.0 / z, 0.5, 1.0);\n}\n';
  expect((await apply(page, FULL, nan)).status).toBe('applied');
  await frames(page);
  const s = await sample(page, 'scene');
  expect(s.finite).toBe(true);
  expect((await sample(page, 'graded')).finite).toBe(true);
});

test('a Tint-rejecting full-pass edit reports the right GLSL line and keeps the last good pass', async ({
  hook,
}) => {
  const { page } = hook;
  await setPost(page, { 'fullpass.enabled': true, 'fullpass.mode': 'scene' });
  await apply(page, FULL, colorShader(0.3, 0.3, 0.3));
  await frames(page);
  const probe = PROBES.find((p) => p.name === 'if_sample')!;
  const r = await apply(page, FULL, probe.glsl);
  expect(r.status).toBe('gpu-failed');
  const d = r.diagnostics!.find((x) => x.stage === 'WebGPU')!;
  expect(d.range, JSON.stringify(r.diagnostics)).not.toBeNull();
  expect(probe.glsl.slice(0, d.range!.from).split('\n').length).toBe(errorLine(probe.glsl));
  await frames(page);
  near((await sample(page, 'scene')).mean, [0.3, 0.3, 0.3], 1e-3, 'last good full pass');
  // the documented workaround builds
  const ok = PROBES.find((p) => p.name === 'if_sample_lod' || p.name === 'if_sample_helper')!;
  expect((await apply(page, FULL, ok.glsl)).status).toBe('applied');
});

test('post placement + add blend + own resolution scale', async ({ hook }) => {
  const { page } = hook;
  const before = (await sample(page, 'graded')).mean;
  await setPost(page, {
    'fullpass.enabled': true,
    'fullpass.mode': 'post',
    'fullpass.blend': 'add',
  });
  expect((await apply(page, FULL, colorShader(0.1, 0.1, 0.1))).status).toBe('applied');
  await frames(page);
  const added = (await sample(page, 'graded')).mean;
  // tonemap none: tonemapped = clamp(scene); the pass adds 0.1 to it; grade is the identity.
  // (the scene moves a little between the two reads: particles)
  expect(added[0]! - before[0]!).toBeGreaterThan(0.07);
  expect(added[0]! - before[0]!).toBeLessThan(0.13);

  // replace at a quarter of the resolution: a gradient survives the upsampling
  await setPost(page, { 'fullpass.blend': 'replace', 'fullpass.scale': 0.25 });
  const grad = 'void main() {\n    outColor = vec4(vUv, 0.0, 1.0);\n}\n';
  expect((await apply(page, FULL, grad)).status).toBe('applied');
  await frames(page);
  near((await sample(page, 'graded')).mean, [0.5, 0.5, 0], 0.02, 'gradient mean at 1/4 scale');
  const corner = await sample(page, 'graded', { x: 1900, y: 1060, width: 4, height: 4 });
  expect(corner.mean[0]).toBeGreaterThan(0.9);
  expect(corner.mean[1]).toBeGreaterThan(0.9);
});

test('built-in grade: Blackout, Recolor, Vignette, CA match the CPU references', async ({
  hook,
}) => {
  const { page } = hook;
  await setPost(page, { 'fullpass.enabled': true, 'fullpass.mode': 'scene' });
  await apply(page, FULL, colorShader(0.5, 0.5, 0.5));
  await frames(page);

  await setPost(page, { 'grade.blackout': 1 });
  await frames(page);
  near((await sample(page, 'graded')).mean, [0, 0, 0], 1e-3, 'blackout 1');
  await setPost(page, { 'grade.blackout': 0.25 });
  await frames(page);
  near((await sample(page, 'graded')).mean, [0.375, 0.375, 0.375], 2e-3, 'blackout 0.25');
  await setPost(page, { 'grade.blackout': 0 });

  const dark = [0, 0, 1] as const;
  const mid = [1, 0, 0] as const;
  const light = [1, 1, 0] as const;
  await setPost(page, {
    'grade.recolor.enabled': true,
    'grade.recolor.amount': 1,
    'grade.recolor.dark': dark,
    'grade.recolor.mid': mid,
    'grade.recolor.light': light,
  });
  await frames(page);
  near(
    (await sample(page, 'graded')).mean,
    recolor([0.5, 0.5, 0.5], { enabled: true, amount: 1, dark, mid, light }),
    2e-3,
    'recolor',
  );
  await setPost(page, { 'grade.recolor.enabled': false });

  // vignette: the corner goes dark, the centre stays
  await setPost(page, { 'grade.vignette.intensity': 1, 'grade.vignette.smoothness': 0.6 });
  await frames(page);
  const corner = await sample(page, 'graded', { x: 0, y: 0, width: 2, height: 2 });
  const centre = await sample(page, 'graded', { x: 958, y: 538, width: 4, height: 4 });
  expect(corner.mean[0]).toBeLessThan(0.02);
  near(centre.mean, [0.5, 0.5, 0.5], 2e-3, 'vignette centre');
  await setPost(page, { 'grade.vignette.intensity': 0 });

  // chromatic aberration at an edge: white left half, black right half; constant split 0.05
  await apply(page, FULL, 'void main() {\n    outColor = vec4(vec3(step(vUv.x, 0.5)), 1.0);\n}\n');
  await setPost(page, { 'grade.ca.amount': 0.05, 'grade.ca.radial': 0 });
  await frames(page);
  // x = 0.48 * 1920: R is read at +0.05 (black), B at -0.05 (white), G in place (white)
  const px = await sample(page, 'graded', { x: 921, y: 500, width: 1, height: 1 });
  near(px.mean, [0, 1, 1], 0.02, 'CA at the edge');
  await setPost(page, { 'grade.ca.amount': 0 });
});

test('LUT: a .cube file loaded from the HUD path field is applied by strength', async ({
  hook,
}) => {
  const { page, editor } = hook;
  // U06: the LUT path field is in the Inspector (Production); P401: in the volume's section
  await withLayout(editor, 'production', async () => {
    mkdirSync(join(hook.sketchRoot, 'post'), { recursive: true });
    // inverts every channel (display-encoded): out = 1 - in
    const rows: string[] = [];
    for (let b = 0; b < 2; b++)
      for (let g = 0; g < 2; g++)
        for (let r = 0; r < 2; r++) rows.push(`${1 - r} ${1 - g} ${1 - b}`);
    writeFileSync(join(hook.sketchRoot, 'post/invert.cube'), `LUT_3D_SIZE 2\n${rows.join('\n')}\n`);
    await setPost(page, { 'fullpass.enabled': true, 'fullpass.mode': 'scene' });
    await apply(page, FULL, colorShader(0.25, 0.5, 0.75));
    // P401: the LUT file is the Post Process Volume's (a scene edit): select the volume
    await openSettings(editor);
    await editor.getByTestId('inspector-post-volume-select').click();
    const input = editor.getByTestId('inspector-post-grade-lut-path');
    await input.fill('post/invert.cube');
    await input.press('Enter');
    await input.blur();
    // the field shows the authored path (the scene's: survives an editor reload)
    await expect(input).toHaveValue('post/invert.cube', { timeout: 20_000 });
    await setPost(page, { 'grade.lut.strength': 1 });
    await expect
      .poll(async () => (await sample(page, 'graded')).mean[0]!, { timeout: 20_000 })
      .toBeLessThan(0.22); // 0.25 without the LUT
    const want = [0.25, 0.5, 0.75].map((c) => srgbToLinear(1 - linearToSrgb(c)));
    near((await sample(page, 'graded')).mean, want, 0.01, 'inverted LUT');
    await setPost(page, { 'grade.lut.strength': 0.5 });
    await frames(page);
    const half = [0.25, 0.5, 0.75].map((c, i) => 0.5 * c + 0.5 * want[i]!);
    near((await sample(page, 'graded')).mean, half, 0.01, 'LUT strength 0.5');

    // a bad path reports an error and does not break the picture
    await input.fill('post/missing.cube');
    await input.press('Enter');
    await expect(editor.getByTestId('inspector-post-grade-lut-error')).toBeVisible({
      timeout: 20_000,
    });
    await setPost(page, { 'grade.lut.strength': 0 });
    await input.fill('');
    await input.press('Enter');
    await clearSelection(editor); // P401: the shared app's inspector without the volume
  });
});

function stats(v: number[]) {
  const s = [...v].sort((a, b) => a - b);
  return {
    median: s[Math.floor(s.length / 2)]!,
    p95: s[Math.min(s.length - 1, Math.ceil(s.length * 0.95) - 1)]!,
    min: s[0]!,
    max: s.at(-1)!,
  };
}

/**
 * A7 limits (plan): apply -> first frame with the new pipeline p95 <= N ms per slot kind (20 runs
 * each), and no host tick interval over 2 vsync while a pipeline swaps in. N = 250 ms (plan left N
 * open): measured p95 14.0 ms (grade) / 11.6 ms (full pass) on a quiet machine on 2026-11-28, 133 ms
 * (grade) right after a reboot with a 1-min load of 11-30; 250 ms keeps a loaded machine green and
 * still catches a compile / pipeline regression of an order of magnitude.
 */
const A7_P95_MS = { grade: 250, fullpass: 250 } as const;
/** Decision 0026: an apply's time runs from the apply to this many frames after the swap's first frame. */
const A7_AFTER_SWAP_FRAMES = 6;

test('T420: aa.fxaa smooths a diagonal edge of `encoded`; off leaves it binary and identical', async ({
  hook,
}) => {
  const { page } = hook;
  // a hard black / white diagonal in pixel units (x + y < 400), tonemap none, no bloom
  await setPost(page, { 'fullpass.enabled': true, 'fullpass.mode': 'scene' });
  const edge =
    'void main() {\n    float e = step(gl_FragCoord.x + gl_FragCoord.y, 400.0);\n    outColor = vec4(e, e, e, 1.0);\n}\n';
  expect((await apply(page, FULL, edge)).status).toBe('applied');
  const read = (x: number, y: number) =>
    page.evaluate(([v, r]) => window.__renderRiffTest!.graph.read(v, 'encoded', r), [
      VIEW,
      { x, y, width: 16, height: 16 },
    ] as const);
  const onEdge = (x = 192, y = 192) => read(x, y);
  const smoothTexels = (d: number[]) => d.filter((v) => v > 0.06 && v < 0.94).length;

  await setPost(page, { 'aa.fxaa': false });
  await frames(page);
  const off = await onEdge();
  expect(smoothTexels(off.data), 'FXAA off: a hard edge stays binary').toBe(0);
  const offFlat = await read(16, 16);

  await setPost(page, { 'aa.fxaa': true });
  await frames(page);
  const on = await onEdge();
  expect(smoothTexels(on.data), 'FXAA on: edge texels get intermediate values').toBeGreaterThan(4);
  // flat areas are untouched
  expect((await read(16, 16)).data).toEqual(offFlat.data);

  await setPost(page, { 'aa.fxaa': false });
  await frames(page);
  expect((await onEdge()).data, 'switching it off again restores the plain encode').toEqual(
    off.data,
  );
});

test('apply latency of both modes over 20 applies (A7) @perf', async ({ hook }) => {
  test.setTimeout(240_000);
  const { page } = hook;
  const lat: Record<string, number[]> = { grade: [], fullpass: [] };
  const phases: Record<string, Array<Record<string, number | null>>> = { grade: [], fullpass: [] };
  const swapIntervals: number[] = [];
  // CS05: the same intervals with their wall-clock times, and each apply's time (decision 0026)
  const swapTicks: TickInterval[] = [];
  const applyTimes: Array<[number, number]> = [];
  // A7I: applies whose swap + 6 frames were not inside their own tick sample (logged)
  const unboundedApplies: Array<{ kind: string; i: number; totalMs: number }> = [];
  const applyOf: Array<{ kind: string; i: number }> = [];
  // CS03: which apply each 2+ vsync interval belongs to (kind, index, phases, offset in its window)
  const slowSwaps: Array<Record<string, unknown>> = [];
  await setPost(page, { 'fullpass.enabled': true, 'fullpass.mode': 'scene' });
  await frames(page, 30);
  // CS06: the output's frame trace over the whole test (what the process did in each drop; log only)
  await traceStart(page);
  const cdp = await cdpTraceStart(page);
  // host ticks sampled around each apply (300 ms: the apply takes ~15 ms, so the window covers the swap and the first frames after it)
  const withIntervals = async (
    kind: string,
    i: number,
    run: () => ReturnType<typeof applyTimed>,
  ) => {
    const tk = page.evaluate(() => window.__renderRiffTest!.timing.ticks(300));
    const r = await run();
    const ticks = await tk;
    const ivs = intervalsOfTicks(ticks);
    const xs = ivs.map((x) => x.ms);
    swapIntervals.push(...xs);
    swapTicks.push(...ivs);
    // the swap's first frame: totalMs runs from the press (just after startedAt) to it
    // A7I: when the swap + 6 frames fall past this 300 ms sample, tickAfter gives Infinity; the
    // apply then runs to the end of ITS OWN sample (the last tick), not over every later apply's
    // sample (that turned later applies' "outside" intervals into failures of this one).
    const end = tickAfter(ticks, r.startedAt + r.totalMs, A7_AFTER_SWAP_FRAMES);
    if (!Number.isFinite(end)) unboundedApplies.push({ kind, i, totalMs: r.totalMs });
    applyTimes.push([r.startedAt, Number.isFinite(end) ? end : (ticks.at(-1) ?? r.startedAt)]);
    applyOf.push({ kind, i });
    let at = 0;
    for (const x of xs) {
      if (x > 1.5 * 8.3)
        slowSwaps.push({
          kind,
          i,
          ms: +x.toFixed(1),
          at: +at.toFixed(0),
          totalMs: r.totalMs,
          phases: r.phases,
        });
      at += x;
    }
    return r;
  };
  for (let i = 0; i < 20; i++) {
    const g = await withIntervals('grade', i, () =>
      applyTimed(
        page,
        GRADE,
        `vec3 grade(vec3 color, vec2 uv) {\n    return color * ${(0.5 + i * 0.01).toFixed(2)};\n}\n`,
      ),
    );
    expect(g.status).toBe('applied');
    lat['grade']!.push(g.totalMs);
    phases['grade']!.push(g.phases);
    const f = await withIntervals('fullpass', i, () =>
      applyTimed(page, FULL, colorShader(0.2 + i * 0.01, 0.3, 0.4)),
    );
    expect(f.status).toBe('applied');
    lat['fullpass']!.push(f.totalMs);
    phases['fullpass']!.push(f.phases);
  }
  const trace = await traceStop(page);
  await cdpTraceStop(page, cdp, test.info().outputPath('a7.trace.json'));
  for (const [k, v] of Object.entries(lat)) {
    const s = stats(v);
    console.log(
      `[t409] apply latency ${k}: median ${s.median.toFixed(1)} ms, p95 ${s.p95.toFixed(1)} ms (min ${s.min.toFixed(1)}, max ${s.max.toFixed(1)}, n ${v.length})`,
    );
  }
  for (const [k, v] of Object.entries(phases)) {
    const med = (key: string) => stats(v.map((p) => p[key] ?? 0)).median.toFixed(1);
    console.log(
      `[t409] apply phases ${k} (median ms): compile ${med('compileRoundTrip')} (wasm ${med('convertMs')}), module ${med('moduleMs')}, info ${med('compilationInfoMs')}, pipeline ${med('pipelineMs')}, engine total ${med('engineMs')}, swap wait ${med('swapWaitMs')}`,
    );
  }
  // "Over 2 vsync" counts the vsyncs an interval spans, not its raw ms (F407): rAF timestamps
  // jitter around the vsync, so a 2-vsync interval (one missed vsync) can read above 2 * median.
  // Measured on 2026-11-29 (120 Hz, 35 A7 runs, ~50,000 intervals): one-vsync intervals 6.0 .. 10.99
  // ms around the 8.30 ms median (+-2.3 ms); the single missed vsync seen read 17.0 ms (> 16.6 =
  // 2 * median, failed `x > 2 * vsync`, about 1 run in 35). A 2-vsync interval reads <= ~18.9 ms,
  // a 3-vsync one >= ~22.6 ms: 2.5 vsync separates them. Intervals of 2 vsync are logged.
  const { vsync, over, twoVsync } = classifyVsyncs(swapIntervals, stats(swapIntervals).median);
  console.log(
    `[t409] A7 swap intervals: n ${swapIntervals.length}, vsync ${vsync.toFixed(2)} ms, max ${Math.max(...swapIntervals).toFixed(1)} ms, 2 vsync ${twoVsync.length} ${JSON.stringify(twoVsync.map((x) => +x.toFixed(1)))}, over 2 vsync ${over.length} ${JSON.stringify(over.map((x) => +x.toFixed(1)))}`,
  );
  console.log(`[t409] A7 slow swap intervals (2+ vsync at 8.3 ms) ${JSON.stringify(slowSwaps)}`);
  console.log(
    `[t409] A7 applies past their tick sample (end = last tick of the sample) ${JSON.stringify(unboundedApplies)}`,
  );
  expect(lat['grade']!.length).toBe(20);
  expect(lat['fullpass']!.length).toBe(20);
  expect(stats(lat['grade']!).p95).toBeLessThanOrEqual(A7_P95_MS.grade);
  expect(stats(lat['fullpass']!).p95).toBeLessThanOrEqual(A7_P95_MS.fullpass);
  // decision 0026: an interval spanning 3+ vsyncs fails only when it overlaps an apply's time
  // (the apply to 6 frames after its swap's first frame); the others are logged (CS06)
  const { failing, outside } = attributeOverVsyncs(swapTicks, applyTimes, vsync);
  const label = (xs: typeof failing) =>
    xs.map((x) => {
      const a = x.action === null ? null : applyOf[x.action]!;
      const t0 = x.action === null ? x.start : applyTimes[x.action]![0];
      return { ...describeOutside([x], t0)[0], kind: a?.kind, i: a?.i };
    });
  console.log(
    `[t409] A7 over 2 vsync: in an apply ${failing.length}, outside ${outside.length} ${JSON.stringify(label(outside))} (at = ms after the apply started)`,
  );
  console.log(
    `[t409] A7 frame trace (CS06): ${JSON.stringify(explainForLog(trace, [...failing, ...outside], vsync, trace.ticks[0]?.t ?? 0))}`,
  );
  expect(
    label(failing),
    `host tick intervals spanning more than 2 vsync (${vsync.toFixed(2)} ms) from an apply to ${A7_AFTER_SWAP_FRAMES} frames after its swap (ms)`,
  ).toEqual([]);
});
