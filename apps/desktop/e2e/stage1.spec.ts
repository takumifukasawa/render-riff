// Stage-1 acceptance items 1-6 (docs/spec/lidar-livecoding.md), against the built app with
// real WebGPU. Scenarios mirror src/renderer/src/live/dev-selftest.ts.
import {
  BASE_GLSL,
  FAST_GLSL,
  FLOATS,
  SMOOTHSTEP_GLSL,
  TYPE_ERROR_GLSL,
  UNDEFINED_VAR_GLSL,
  expect,
  test,
  type Hook,
  type Outcome,
} from './fixtures';

function maxPosDelta(a: number[], b: number[]): number {
  let m = 0;
  for (let i = 0; i + 2 < a.length; i += FLOATS) {
    for (let k = 0; k < 3; k++) m = Math.max(m, Math.abs(a[i + k]! - b[i + k]!));
  }
  return m;
}

/** Mean |dpos| per frame over `frames` frames, from the first 8 particles. */
async function speed(hook: Hook, frames: number): Promise<number> {
  const f0 = (await hook.stats()).frames;
  const a = await hook.particles(8);
  await hook.waitFrames(frames);
  const b = await hook.particles(8);
  const f1 = (await hook.stats()).frames;
  let sum = 0;
  for (let i = 0; i < a.length; i += FLOATS) {
    for (let k = 0; k < 3; k++) sum += Math.abs(a[i + k]! - b[i + k]!);
  }
  return sum / (a.length / FLOATS) / 3 / Math.max(1, f1 - f0);
}

test.describe.configure({ mode: 'serial' });
// A fresh app, not the shared one: the particle readbacks below depend on how long BASE_GLSL has
// already run (it overflows to NaN after ~200 s; F406, fixtures.ts), and the shared app has been
// running it since earlier specs applied it.
test.use({ app: 'stage1' });

// Every test starts from a known-good applied pipeline.
test.beforeEach(async ({ hook }) => {
  const r = await hook.apply(BASE_GLSL);
  expect(r.status).toBe('applied');
  await hook.waitFrames(5);
});

test('1. edit acceleration while running keeps particle state and changes the motion (Meta+Enter)', async ({
  hook,
}) => {
  const { editor: page } = hook;
  await hook.waitFrames(20);
  const slow = await speed(hook, 30);
  const revBefore = (await hook.stats()).computeRevision;

  // Real keyboard input: replace the editor text, then Meta+Enter.
  await page.locator('.cm-content').click();
  await page.keyboard.press('Meta+a');
  await page.keyboard.insertText(FAST_GLSL);
  // Frame-indexed samples (not wall-clock). The apply round trip takes a load-dependent number of
  // frames and particles legitimately move every frame (how fast depends on what earlier specs
  // left in the one app instance: momentum from a previous FAST apply decays slowly). Continuity =
  // the displacement across the apply is explained by the frames that elapsed at the particles'
  // own per-frame speed, measured before and after the apply.
  const maxRate = async (frames: number) => {
    const a0 = (await hook.stats()).frames;
    const pa = await hook.particles(8);
    await hook.waitFrames(frames);
    const pb = await hook.particles(8);
    const a1 = (await hook.stats()).frames;
    return maxPosDelta(pa, pb) / Math.max(1, a1 - a0);
  };
  const rateBefore = await maxRate(10);
  // Guard with a cause: non-finite state here is inherited, not made by the apply (F406).
  expect(
    (await hook.particles(8)).every(Number.isFinite),
    'particle state is already non-finite before the apply (BASE_GLSL ran too long in this app)',
  ).toBe(true);
  const f0 = (await hook.stats()).frames;
  const before = await hook.particles(8);
  await page.keyboard.press('Meta+Enter');
  await expect
    .poll(async () => (await hook.stats()).computeRevision, { timeout: 20_000 })
    .not.toBe(revBefore);
  const after = await hook.particles(8);
  const f1 = (await hook.stats()).frames;
  await hook.waitFrames(5);
  const rateAfter = await maxRate(10);

  const gap = Math.max(1, f1 - f0 + 2); // +2: sampling is not atomic with the frame counter
  const jump = maxPosDelta(before, after);
  const allowed = 0.05 + 1.2 * Math.max(rateBefore, rateAfter) * gap;
  expect(
    jump,
    `jump ${jump} rate ${rateBefore} -> ${rateAfter} per frame, gap ${gap} frames`,
  ).toBeLessThan(allowed);
  // A re-seed puts every particle back in the seed shell (radius <= 1.5): particles that were
  // far out must not all be inside it afterwards.
  const radius = (p: number[]) => {
    let m = 0;
    for (let i = 0; i + 2 < p.length; i += FLOATS)
      m = Math.max(m, Math.hypot(p[i]!, p[i + 1]!, p[i + 2]!));
    return m;
  };
  if (radius(before) > 3) expect(radius(after)).toBeGreaterThan(1.5);
  expect(await hook.diagnostics()).toEqual([]);

  // Motion changed: the stronger swirl without drag moves particles faster.
  await hook.waitFrames(20);
  const fast = await speed(hook, 30);
  expect(fast).toBeGreaterThan(slow * 1.3);
});

test.describe('2. Naga errors underline the right fragment range', () => {
  test('undefined variable', async ({ hook }) => {
    const r = await hook.apply(UNDEFINED_VAR_GLSL);
    expect(r.status).toBe('compile-failed');
    const d = r.diagnostics!;
    expect(d.length).toBeGreaterThan(0);
    expect(d[0]!.range).not.toBeNull();
    const from = d[0]!.range!.from;
    expect(UNDEFINED_VAR_GLSL.slice(from, d[0]!.range!.to)).toBe('vel');
    await expect.poll(() => hook.underlines()).toContain('vel');
  });

  test('type error', async ({ hook }) => {
    const r = await hook.apply(TYPE_ERROR_GLSL);
    expect(r.status).toBe('compile-failed');
    const d = r.diagnostics!;
    expect(d.length).toBeGreaterThan(0);
    const range = d[0]!.range;
    expect(range).not.toBeNull();
    // The underlined span lies inside the offending statement, not elsewhere.
    const stmtFrom = TYPE_ERROR_GLSL.indexOf('float f = swirl;');
    expect(range!.from).toBeGreaterThanOrEqual(stmtFrom);
    expect(range!.to).toBeLessThanOrEqual(stmtFrom + 'float f = swirl;'.length);
    await expect.poll(async () => (await hook.underlines()).length).toBeGreaterThan(0);
  });
});

test.describe('3. WebGPU-sourced positioned diagnostics map to the GLSL range', () => {
  test('3a. NATURAL WebGPU-only error (smoothstep equal edges; naga accepts, Tint rejects)', async ({
    hook,
  }) => {
    const r = await hook.apply(SMOOTHSTEP_GLSL);
    expect(r.substitution).toBeNull();
    expect(r.status).toBe('gpu-failed');
    const d = r.diagnostics![0]!;
    expect(d.stage).toBe('WebGPU');
    expect(d.range).not.toBeNull();
    expect(SMOOTHSTEP_GLSL.slice(d.range!.from, d.range!.to)).toBe(
      'vec3(smoothstep(1.0, 1.0, 0.5))',
    );
    await expect.poll(() => hook.underlines()).toContain('vec3(smoothstep(1.0, 1.0, 0.5))');
  });

  test('3b. SUBSTITUTION TEST (WGSL mutated by the test harness: undefined-identifier)', async ({
    hook,
  }) => {
    const r = await hook.apply(BASE_GLSL, { substitution: 'undefined-identifier' });
    expect(r.substitution).toBe('undefined-identifier');
    expect(r.status).toBe('gpu-failed');
    const d = r.diagnostics![0]!;
    expect(d.stage).toBe('WebGPU');
    expect(d.range).not.toBeNull();
    // The range is a bare identifier of the user's fragment.
    expect(BASE_GLSL.slice(d.range!.from, d.range!.to)).toMatch(/^[A-Za-z_][A-Za-z0-9_]*$/);
    await expect.poll(async () => (await hook.underlines()).length).toBeGreaterThan(0);
  });
});

test('4. positionless pipeline error shows a panel entry (path/stage/message) and no underline', async ({
  hook,
}) => {
  const r = await hook.apply(BASE_GLSL, { substitution: 'no-entry-point' });
  expect(r.status).toBe('gpu-failed');
  const d = r.diagnostics!;
  expect(d.length).toBeGreaterThan(0);
  expect(d[0]!.range).toBeNull();
  expect(d[0]!.stage).toBe('Pipeline');
  expect(d[0]!.path).toContain('acceleration.glsl');
  expect(d[0]!.message.length).toBeGreaterThan(0);
  // Panel row is rendered with path, stage and message; the editor has no underline. U08: the
  // details open on demand over the dock (the error line is one fixed line)
  await hook.editor.getByTestId('error-strip-details').click();
  const row = hook.editor.locator('li', { hasText: '(no source position)' });
  await expect(row).toBeVisible();
  await expect(row).toContainText('Pipeline');
  await expect(row).toContainText('acceleration.glsl');
  await expect(row).toContainText(d[0]!.message.slice(0, 20));
  expect(await hook.underlines()).toEqual([]);
  await hook.editor.getByTestId('error-strip-details').click(); // closed again, as found
  await expect(row).toHaveCount(0);
});

test.describe('5. out-of-order / overlapping applies surface only the latest revision', () => {
  test('older bad apply then newer good apply: nothing shown', async ({ hook }) => {
    const [a, b] = await hook.applyOverlapping(UNDEFINED_VAR_GLSL, FAST_GLSL);
    expect(b.revision).toBeGreaterThan(a.revision);
    expect(a.status).toBe('stale');
    expect(a.diagnostics).toBeNull();
    expect(b.status).toBe('applied');
    expect(await hook.diagnostics()).toEqual([]);
    await expect.poll(() => hook.underlines()).toEqual([]);
  });

  test('older good apply then newer bad apply: only the newer error shows', async ({ hook }) => {
    const good = (await hook.stats()).computeRevision;
    expect(good).not.toBeNull();
    const [a, b] = await hook.applyOverlapping(FAST_GLSL, UNDEFINED_VAR_GLSL);
    expect(a.status).toBe('stale');
    expect(b.status).toBe('compile-failed');
    const shown = await hook.diagnostics();
    expect(shown.length).toBe(b.diagnostics!.length);
    await expect.poll(() => hook.underlines()).toContain('vel');
    await hook.waitFrames(5);
    expect((await hook.stats()).computeRevision).toBe(good);

    // Same, but the newer bad revision is issued while the older good one is already
    // building in the engine: the superseded build must not be swapped in either.
    const [a2, b2] = await hook.page.evaluate(
      ([first, second]) => {
        const h = window.__renderRiffTest!;
        let pb: Promise<unknown> = Promise.resolve();
        const pa = h.apply(first, { afterEngineCall: () => void (pb = h.apply(second)) });
        return pa.then(async (ra) => [ra, await pb]) as Promise<[Outcome, Outcome]>;
      },
      [FAST_GLSL, UNDEFINED_VAR_GLSL] as const,
    );
    expect(a2.status).toBe('stale');
    expect(b2.status).toBe('compile-failed');
    await hook.waitFrames(5);
    expect((await hook.stats()).computeRevision).toBe(good);
    await expect.poll(() => hook.underlines()).toContain('vel');
  });
});

test('6. during an error the previous pipeline keeps rendering', async ({ hook }) => {
  const good = await hook.stats();
  expect(good.computeRevision).not.toBeNull();

  for (const bad of [
    () => hook.apply(UNDEFINED_VAR_GLSL),
    () => hook.apply(SMOOTHSTEP_GLSL),
    () => hook.apply(BASE_GLSL, { substitution: 'no-entry-point' }),
  ]) {
    const before = await hook.stats();
    const r = await bad();
    expect(r.status).not.toBe('applied');
    await hook.waitFrames(30);
    const after = await hook.stats();
    expect(after.computeRevision).toBe(before.computeRevision);
    expect(after.frames).toBeGreaterThan(before.frames + 25);
    // The sim is alive: particles still move under the previous pipeline.
    expect(await speed(hook, 20)).toBeGreaterThan(0);
  }
});
