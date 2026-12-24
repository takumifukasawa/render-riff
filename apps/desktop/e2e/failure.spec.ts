// T410 (decision 0011 #15; plan A13): failure modes during a show, with real WebGPU.
//  - device lost -> recovery on a new device from the last-good sources, <= 2 s to the first frame
//  - panic action: key + protocol, bypass (plain scene) and blackout, toggle back restores
//  - fallback blit: a post pass that throws is disabled, the chain still leaves an image
//  - last-good persistence: an applied edit survives an app restart on the same user data dir
//  - A13: an edit that makes NaN does not break the frame
import { expect, lastGoodFileOf, launchApp, test, FAST_GLSL, BASE_GLSL } from './fixtures';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hook } from './fixtures';
import { withDeveloper, withLayout } from './ui';
import { PANIC_BLACKOUT_PLAYWRIGHT, PANIC_BYPASS_PLAYWRIGHT } from '../src/shared/panic-keys';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type { CanvasCompare } from '../src/renderer/src/host/graph-test-hook';
import type { HostStats } from '../src/renderer/src/host/render-host';

const FREE_FN = 'free-particles.acceleration';

const hostStats = (h: Hook): Promise<HostStats> =>
  h.page.evaluate(() => window.__renderRiffTest!.graph.failure.stats());
const passes = (h: Hook): Promise<string[]> =>
  h.page.evaluate(() => window.__renderRiffTest!.graph.json()!.views[0]!.passes);
const canvas = (h: Hook): Promise<CanvasCompare> =>
  h.page.evaluate(() => window.__renderRiffTest!.graph.compareCanvas('stage1', 'stage1'));
/** Debug-tap readback of a named float resource of the live host graph (stage1 view): mean + finite. */
const sampleResource = (h: Hook, name: string) =>
  h.page.evaluate((n) => window.__renderRiffTest!.graph.sample('stage1', n), name);
/** Apply through the same protocol request the editor uses (so last-good is saved). */
const applyFn = (h: Hook, text: string) =>
  h.editor.evaluate(([id, t]) => window.__renderRiffTest!.functions!.apply(id!, t!), [
    FREE_FN,
    text,
  ] as const);

test.describe.configure({ mode: 'serial' });

test('device lost: recovers on a new device with the last-good shader, <= 2 s to the first frame', async ({
  hook,
}) => {
  const out = await hook.apply(FAST_GLSL);
  expect(out.status).toBe('applied');
  const before = await hook.stats();
  expect(before.computeRevision).toBe(out.revision);
  const was = (await hostStats(hook)).recovery.count;

  // device.destroy() through the test hook; time from there to the first rendered frame
  const t0 = await hook.page.evaluate(() => {
    window.__renderRiffTest!.graph.failure.loseDevice();
    return performance.now();
  });
  await expect
    .poll(async () => (await hostStats(hook)).recovery.count, { timeout: 15_000 })
    .toBe(was + 1);
  const hs = await hostStats(hook);
  const wall = (await hook.page.evaluate(() => performance.now())) - t0;
  console.log(
    `[failure] device lost -> first frame: host ${hs.recovery.lastMs?.toFixed(0)} ms (poll wall ${wall.toFixed(0)} ms), reason ${hs.recovery.lastReason}`,
  );
  expect(hs.recovery.state).toBe('ok');
  expect(hs.recovery.lastMs!).toBeLessThanOrEqual(2000);

  // drawing resumed with the SAME last-good compute shader (revision kept) and the sim runs
  await hook.waitFrames(10);
  expect((await hook.stats()).computeRevision).toBe(out.revision);
  const a = await hook.particles(8);
  await hook.waitFrames(10);
  const b = await hook.particles(8);
  expect(b).not.toEqual(a);
  const c = await canvas(hook);
  expect(c.meanCanvas).toBeGreaterThan(0);
  // HUD status line (U03: in the Developer panel)
  await withDeveloper(hook.editor, () =>
    expect(hook.editor.getByTestId('failure-status')).toContainText('GPU recovered'),
  );
  // V02: a finished recovery is no header chip (it is a console line)
  await expect(hook.editor.getByTestId('chip-gpu')).toHaveCount(0);
  // a second loss recovers again (no restart needed, still the same shader)
  await hook.page.evaluate(() => window.__renderRiffTest!.graph.failure.loseDevice());
  await expect
    .poll(async () => (await hostStats(hook)).recovery.count, { timeout: 15_000 })
    .toBe(was + 2);
  await hook.waitFrames(5);
  expect((await hook.stats()).computeRevision).toBe(out.revision);
  // an apply after recovery works
  expect((await hook.apply(BASE_GLSL)).status).toBe('applied');
});

test('device lost with the stage-3 view open: the view is rebuilt on the new device and draws again', async ({
  hook,
}) => {
  const viewNames = () =>
    hook.page.evaluate(() => window.__renderRiffTest!.graph.json()!.views.map((v) => v.name));
  await hook.editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
  await expect.poll(viewNames, { timeout: 30_000 }).toContain('game');
  const was = (await hostStats(hook)).recovery.count;
  await hook.page.evaluate(() => window.__renderRiffTest!.graph.failure.loseDevice());
  await expect
    .poll(async () => (await hostStats(hook)).recovery.count, { timeout: 15_000 })
    .toBe(was + 1);
  // S1H: the stage-1 view rests under the open stage-3 view, on the new device too
  await expect.poll(viewNames, { timeout: 30_000 }).toContain('game');
  expect(await viewNames()).not.toContain('stage1');
  await hook.waitFrames(10);
  const hs = await hostStats(hook);
  expect(hs.failedPasses).toEqual([]);
  expect(hs.recovery.state).toBe('ok');
  // the stage-3 canvas is drawn on the new device (the view was re-created, not stale)
  const game = await hook.page.evaluate(() =>
    window.__renderRiffTest!.graph.compareCanvas('game', 'stage3'),
  );
  expect(Number.isFinite(game.meanCanvas)).toBe(true);
  // FU3: the stage-1 particles neither step nor draw while the stage-3 view is open, also on the
  // new device; closed, they are drawn there and move
  const resting = await hook.particles(8);
  await hook.waitFrames(10);
  expect(await hook.particles(8)).toEqual(resting);
  await hook.editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
  await expect.poll(viewNames, { timeout: 30_000 }).toEqual(['stage1']);
  await hook.waitFrames(10);
  expect((await canvas(hook)).meanCanvas).toBeGreaterThan(0);
  expect(await hook.particles(8)).not.toEqual(resting);
});

test('panic: bypass (key) draws the plain scene without post; the key again restores', async ({
  hook,
}) => {
  const full = await passes(hook);
  expect(full).toContain('bloom');
  await hook.editor.keyboard.press(PANIC_BYPASS_PLAYWRIGHT);
  await expect.poll(async () => (await hostStats(hook)).panic).toBe('bypass');
  await hook.waitFrames(3);
  const bypassed = await passes(hook);
  expect(bypassed).not.toContain('bloom');
  expect(bypassed).not.toContain('tonemap');
  expect(bypassed).not.toContain('grade');
  expect(bypassed).toEqual(expect.arrayContaining(['post-fallback', 'encode', 'present']));
  const c = await canvas(hook);
  expect(c.meanCanvas).toBeGreaterThan(0); // the plain scene, not black
  // U06: the latching panic buttons are the header's (both layouts)
  await expect(hook.editor.getByTestId('panic-bypass')).toHaveAttribute('aria-pressed', 'true');
  await hook.editor.keyboard.press(PANIC_BYPASS_PLAYWRIGHT);
  await expect.poll(async () => (await hostStats(hook)).panic).toBe('off');
  await hook.waitFrames(3);
  expect(await passes(hook)).toEqual(full);
});

test('panic: blackout (key) blacks the output while the simulation keeps running; toggle back restores', async ({
  hook,
}) => {
  expect((await canvas(hook)).meanCanvas).toBeGreaterThan(0);
  await hook.editor.keyboard.press(PANIC_BLACKOUT_PLAYWRIGHT);
  await expect.poll(async () => (await hostStats(hook)).panic).toBe('blackout');
  await hook.waitFrames(3);
  expect((await canvas(hook)).meanCanvas).toBe(0);
  const a = await hook.particles(8);
  await hook.waitFrames(10);
  expect(await hook.particles(8)).not.toEqual(a); // the simulation did not stop
  await hook.editor.keyboard.press(PANIC_BLACKOUT_PLAYWRIGHT);
  await expect.poll(async () => (await hostStats(hook)).panic).toBe('off');
  await hook.waitFrames(3);
  expect((await canvas(hook)).meanCanvas).toBeGreaterThan(0);
  // the header button and the param path do the same
  await hook.editor.getByTestId('panic-black').click();
  await expect.poll(async () => (await hostStats(hook)).panic).toBe('blackout');
  await hook.page.evaluate(() => window.__renderRiffTest!.graph.failure.setPanic('off'));
  await expect.poll(async () => (await hostStats(hook)).panic).toBe('off');
});

test('fallback blit: a post pass that throws is disabled and the chain still produces an image', async ({
  hook,
}) => {
  const base = await canvas(hook);
  expect(base.meanCanvas).toBeGreaterThan(0);
  await hook.page.evaluate(() => window.__renderRiffTest!.graph.failure.breakPass('grade'));
  await expect.poll(async () => (await hostStats(hook)).failedPasses).toEqual(['grade']);
  await hook.waitFrames(5);
  const hs = await hostStats(hook);
  expect(hs.postFallback).toBe(true);
  const c = await canvas(hook);
  expect(c.meanCanvas).toBeGreaterThan(0); // not black
  expect(c.sceneMax).toBeGreaterThan(0);
  expect(await passes(hook)).not.toContain('grade'); // disabled until reset
  await withDeveloper(hook.editor, () =>
    expect(hook.editor.getByTestId('failure-status')).toContainText('pass disabled: grade'),
  );
  // V02: the header says it in both layouts (Show has no Developer panel)
  const chip = hook.editor.getByTestId('header').getByTestId('chip-gpu');
  for (const name of ['show', 'production'] as const)
    await withLayout(hook.editor, name, async () => {
      // UI12: the chip may be shortened to "Pass disabled" in a narrow header; the tooltip has the full text
      await expect(chip, name).toHaveAttribute('data-tip', /^Pass disabled: grade/);
      await expect(chip, name).toHaveAttribute('data-tone', 'error');
      await expect(chip, name).toHaveAttribute('data-tip', /fallback blit/);
    });
  // repair + reset: the chain is back
  await hook.page.evaluate(() => window.__renderRiffTest!.graph.failure.repairPasses());
  await expect.poll(async () => (await hostStats(hook)).failedPasses).toEqual([]);
  await hook.waitFrames(3);
  expect((await hostStats(hook)).postFallback).toBe(false);
  expect(await passes(hook)).toContain('grade');
  await expect(chip).toHaveCount(0); // nothing wrong: no chip
});

test('A13: an edit that makes NaN does not break the frame (post guard, loop keeps running)', async () => {
  const app = await launchApp();
  try {
    const h = app.hook;
    // runtime NaN (0 / 0) in the acceleration: every particle's state becomes NaN
    const nan = `vec3 acceleration(vec3 position, vec3 velocity, float time) {
    float z = position.x - position.x;
    return vec3(z / z);
}
`;
    expect((await h.apply(nan)).status).toBe('applied');
    await h.waitFrames(30);
    const hs = await hostStats(h);
    expect(hs.failedPasses).toEqual([]);
    expect(hs.recovery.state).toBe('ok');
    const c = await canvas(h);
    expect(Number.isFinite(c.meanCanvas)).toBe(true);
    expect(Number.isFinite(c.encodeMaxDiff)).toBe(true);
    // float readbacks (debug tap): the guard keeps the post chain's float targets finite
    for (const name of ['scene', 'tonemapped', 'graded'])
      expect((await sampleResource(h, name)).finite, name).toBe(true);
    // the live graph's post output is finite where the scene itself holds NaN: probe the guard
    // with non-finite texels in `scene` (A2 (iv), post.spec) on the running host graph
    const p = await h.page.evaluate(() =>
      window.__renderRiffTest!.graph.postProbe({
        pattern: { kind: 'nonfinite' },
        bloom: { enabled: true },
        tonemap: { mode: 'aces', exposure: 0 },
      }),
    );
    for (const [name, ok] of Object.entries(p.finite)) expect(ok, name).toBe(true);
    // and a good edit brings the sim back after a restart of the state is not needed for the frame
    expect((await h.apply(BASE_GLSL)).status).toBe('applied');
    await h.waitFrames(5);
  } finally {
    await app.close();
  }
});

test('A13: a grade() that outputs NaN does not break the frame (float readback of graded, loop keeps running)', async () => {
  const app = await launchApp();
  try {
    const h = app.hook;
    await h.waitFrames(10);
    const base = await sampleResource(h, 'graded');
    expect(base.finite).toBe(true);
    // runtime NaN (0 / 0) in the user grade slot
    const nanGrade = `vec3 grade(vec3 color, vec2 uv) {
    float z = color.r - color.r;
    return vec3(z / z);
}
`;
    const r = await h.page.evaluate(
      (t) => window.__renderRiffTest!.userPass.apply('post.grade', t),
      nanGrade,
    );
    expect(r.status).toBe('applied');
    const f0 = (await h.stats()).frames;
    await h.waitFrames(15);
    expect((await h.stats()).frames).toBeGreaterThan(f0); // still running
    // a float resource read back from the live graph holds no NaN / Inf: the guard sits after the slot
    const graded = await sampleResource(h, 'graded');
    expect(graded.finite, 'graded finite').toBe(true);
    expect((await sampleResource(h, 'scene')).finite, 'scene finite').toBe(true);
    expect((await hostStats(h)).failedPasses).toEqual([]);
    // and a good grade brings the picture back
    const ok = await h.page.evaluate(
      (t) => window.__renderRiffTest!.userPass.apply('post.grade', t),
      'vec3 grade(vec3 color, vec2 uv) {\n    return color;\n}\n',
    );
    expect(ok.status).toBe('applied');
    await h.waitFrames(5);
    const back = await sampleResource(h, 'graded');
    expect(back.finite).toBe(true);
    expect(back.mean[0]! + back.mean[1]! + back.mean[2]!).toBeGreaterThan(0);
  } finally {
    await app.close();
  }
});

test('last-good persistence: an applied edit + params + the open stage-3 view come back after a restart on the same user data', async () => {
  // the test owns the dir (launchApp removes only a dir it created itself)
  const userData = mkdtempSync(join(tmpdir(), 'rr-e2e-lastgood-'));
  const first = await launchApp({ userData });
  try {
    const h = first.hook;
    const r = await applyFn(h, FAST_GLSL);
    expect(r.status).toBe('applied');
    // P402: a live post value (never restored) and a setting (the render resolution, kept)
    await h.page.evaluate(() => window.__renderRiffTest!.graph.setPost({ 'bloom.enabled': false }));
    await h.page.evaluate(() => window.__renderRiffTest!.graph.setResolution('720p'));
    // R413 (review 4b F1): the stage-3 view (it draws the scene) is open when the app quits
    await h.editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await h.page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    const file = lastGoodFileOf(userData, h.sketchRoot);
    // the apply saved at once; the changed param within ~1 s (HUD tick)
    await expect
      .poll(
        () =>
          existsSync(file)
            ? (JSON.parse(readFileSync(file, 'utf8')).params?.['render.resolution'] as unknown)
            : null,
        { timeout: 15_000 },
      )
      .toBe('720p');
    const doc = JSON.parse(readFileSync(file, 'utf8')) as {
      version: number;
      sources: Record<string, string>;
      params: Record<string, unknown>;
    };
    console.log(
      `[failure] last-good file ${file}: ${JSON.stringify({ ...doc, sources: Object.keys(doc.sources) })}`,
    );
    expect(doc.version).toBe(1);
    expect(doc.sources[FREE_FN]).toBe(FAST_GLSL);
    await expect
      .poll(() => (JSON.parse(readFileSync(file, 'utf8')) as { stage3Open?: boolean }).stage3Open)
      .toBe(true);
    expect((await hostStats(h)).panic).toBe('off'); // panic is never persisted
    expect(doc.params['panic.mode']).toBeUndefined();
    expect(doc.params['bloom.enabled']).toBeUndefined(); // P402: live values are not saved
  } finally {
    await first.close();
  }
  // restart on the same user data dir: a fresh app (default shader file) shows the saved edit
  const second = await launchApp({ userData });
  try {
    const h = second.hook;
    await h.page.evaluate(() => window.__renderRiffTest!.lastGood.restored());
    await expect
      .poll(async () => (await h.stats()).computeRevision, { timeout: 30_000 })
      .not.toBeNull();
    const post = await h.page.evaluate(() => window.__renderRiffTest!.graph.failure.postValues());
    expect(post['bloom.enabled']).toBe(true); // P402: the live value did not come back
    expect(post['tonemap.mode']).toBe('aces');
    // the setting did
    await expect
      .poll(() =>
        h.page.evaluate(
          () =>
            // S1H: the reopened stage-3 view is what is drawn (the stage-1 view rests under it)
            window.__renderRiffTest!.graph.json()!.views.find((v) => v.name === 'game')?.renderSize
              .width,
        ),
      )
      .toBe(1280);
    expect(second.hook.consoleLog.join('\n')).toContain('last-good restored: 1 sources');
    // the same picture: the stage-3 view is open again without anyone opening it
    await h.page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
  } finally {
    await second.close();
    rmSync(userData, { recursive: true, force: true });
  }
});

test('P402 / P403: app start begins from the scene authored values; an output reload resumes the live values; settings stay', async () => {
  test.setTimeout(240_000);
  const userData = mkdtempSync(join(tmpdir(), 'rr-e2e-p402-'));
  const setLive = (h: Hook, v: number) =>
    h.page.evaluate((x) => window.__renderRiffTest!.graph.setPost({ 'bloom.intensity': x }), v);
  const intensity = async (h: Hook) =>
    (await h.page.evaluate(() => window.__renderRiffTest!.graph.failure.postValues()))[
      'bloom.intensity'
    ];
  let authored: unknown;
  const first = await launchApp({ userData });
  try {
    const h = first.hook;
    await h.page.evaluate(() => window.__renderRiffTest!.lastGood.restored());
    authored = await intensity(h);
    await setLive(h, 7.5);
    expect(await intensity(h)).toBe(7.5);
    await h.page.evaluate(() => window.__renderRiffTest!.graph.setResolution('720p'));
    await h.editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await h.page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    const r = await applyFn(h, FAST_GLSL);
    expect(r.status).toBe('applied');
    // the output window reloads (main does it after a crash): P403 resumes the live value
    // (main's session memory; the app keeps running), the settings are kept
    await h.page.waitForTimeout(800); // the value reaches main within a HUD tick
    await h.page.reload();
    await h.page.waitForFunction(() => window.__renderRiffTest?.lastGood !== undefined, null, {
      timeout: 90_000,
    });
    await h.page.evaluate(() => window.__renderRiffTest!.lastGood.restored());
    await expect.poll(() => intensity(h), { timeout: 30_000 }).toBe(7.5);
    expect(authored).not.toBe(7.5);
    await expect
      .poll(() =>
        h.page.evaluate(
          () =>
            // S1H: the reopened stage-3 view is what is drawn (the stage-1 view rests under it)
            window.__renderRiffTest!.graph.json()!.views.find((v) => v.name === 'game')?.renderSize
              .width,
        ),
      )
      .toBe(1280);
    await h.page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    }); // the stage-3 open state is a setting
    // the restore must be stable (the crash-loop marker cleared) before the app quits
    await expect
      .poll(
        () =>
          (
            JSON.parse(readFileSync(lastGoodFileOf(userData, h.sketchRoot), 'utf8')) as {
              restoring?: true;
            }
          ).restoring,
        {
          timeout: 30_000,
        },
      )
      .toBeUndefined();
    // and a live move after the reload, then a restart: authored again
    await setLive(h, 6);
  } finally {
    await first.close();
  }
  const second = await launchApp({ userData });
  try {
    const h = second.hook;
    await h.page.evaluate(() => window.__renderRiffTest!.lastGood.restored());
    await expect.poll(() => intensity(h), { timeout: 30_000 }).toBe(authored);
    // the last good shader source is saved work: it came back
    expect(h.consoleLog.join('\n')).toContain('last-good restored: 1 sources');
  } finally {
    await second.close();
    rmSync(userData, { recursive: true, force: true });
  }
});
