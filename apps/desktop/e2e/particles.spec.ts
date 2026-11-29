// R416 (decision 0015 Q86): particles that blow up are re-seeded, `particles.reset` re-seeds all.
//  - an exploding acceleration (`position * 1e30`): every sampled particle is finite and back in
//    the spawn shell within a few frames, at exactly the spawn the host seeds (the template's
//    per-index rule = seedFreeParticles), and the Console shows ONE "particles re-seeded
//    (non-finite)" line (rate-limited)
//  - F406 fast-forward: an unbounded acceleration that reaches the bound in ~2 s (what BASE_GLSL
//    does in ~200 s) keeps every particle finite and inside the bound for seconds afterwards
//  - the palette's `particles.reset` puts every particle back at its spawn
import type { Page } from '@playwright/test';
import { seedFreeParticles } from '../../../packages/vfx/src/free/seed';
import { BASE_GLSL, FLOATS, expect, test, type Hook } from './fixtures';
import { activateTab, toLayout } from './ui';

test.describe.configure({ mode: 'serial' });
// Own app: the specs read particle state and leave diverging accelerations behind.
test.use({ app: 'particles' });

const N = 4096;
const BOUND = 2 ** 20;
const SPAWN = seedFreeParticles(N);

const accel = (body: string) =>
  `vec3 acceleration(vec3 position, vec3 velocity, float time) {\n    ${body}\n}\n`;
/** Overflows f32 in one step: every particle is re-seeded every frame. */
const EXPLODE_GLSL = accel('return position * 1e30;');
/** Grows ~e^(5.5 t): from the shell to the 2^20 m bound in ~2.5 s (BASE_GLSL needs ~200 s). */
const RUNAWAY_GLSL = accel('return position * 30.0;');
/** Velocity to 0 every step: particles hold their position (dt > 0 whenever a step runs). */
const FREEZE_GLSL = accel('return -velocity / deltaTime;');

async function apply(hook: Hook, glsl: string) {
  const r = await hook.apply(glsl);
  expect(r.status, JSON.stringify(r.diagnostics)).toBe('applied');
}

/** Largest |position - spawn| over the first N particles (Infinity when any is non-finite). */
async function offSpawn(hook: Hook): Promise<number> {
  const p = await hook.particles(N);
  let m = 0;
  for (let i = 0; i < N; i++)
    for (let k = 0; k < 3; k++) {
      const v = p[i * FLOATS + k]!;
      if (!Number.isFinite(v)) return Infinity;
      m = Math.max(m, Math.abs(v - SPAWN[i * FLOATS + k]!));
    }
  return m;
}

async function allInBound(hook: Hook): Promise<{ finite: boolean; max: number }> {
  const p = await hook.particles(N);
  let max = 0;
  for (let i = 0; i < N; i++)
    for (let k = 0; k < 3; k++) {
      const pos = p[i * FLOATS + k]!;
      const vel = p[i * FLOATS + 4 + k]!;
      if (!Number.isFinite(pos) || !Number.isFinite(vel)) return { finite: false, max: NaN };
      max = Math.max(max, Math.abs(pos));
    }
  return { finite: true, max };
}

const reseedLines = (editor: Page) =>
  editor.getByTestId('console-line').filter({ hasText: 'particles re-seeded (non-finite)' });

test('an exploding acceleration is re-seeded to the spawn within a few frames; one Console line', async ({
  hook,
}) => {
  await apply(hook, BASE_GLSL);
  await hook.waitFrames(5);
  await apply(hook, EXPLODE_GLSL);
  await hook.waitFrames(3);
  // every frame overflows and re-seeds: the state read is the spawn (GPU rule = host rule; the
  // GPU's sin / cos / pow differ from JS in the last bits only)
  await expect.poll(() => offSpawn(hook), { timeout: 5_000 }).toBeLessThan(1e-4);
  // the Console (editor window): one warn line, also after more seconds of re-seeding
  await toLayout(hook.editor, 'production');
  await activateTab(hook.editor, 'Console');
  await expect(reseedLines(hook.editor)).toHaveCount(1, { timeout: 5_000 });
  await expect(reseedLines(hook.editor).first()).toHaveAttribute('data-source', 'particles');
  await expect(reseedLines(hook.editor).first()).toHaveAttribute('data-level', 'warn');
  await hook.waitFrames(240); // ~2 s of re-seeding every frame, inside the 10 s window
  await expect(reseedLines(hook.editor)).toHaveCount(1);
});

test('F406 fast-forward: an unbounded acceleration past the bound keeps every particle finite', async ({
  hook,
}) => {
  await apply(hook, RUNAWAY_GLSL);
  // ~5 s: each particle reaches the bound (~2.5 s) and is re-seeded, some more than once
  await hook.waitFrames(600);
  const r = await allInBound(hook);
  expect(r.finite).toBe(true);
  expect(r.max).toBeLessThan(BOUND);
  await apply(hook, BASE_GLSL);
});

test('particles.reset from the palette puts every particle back at its spawn', async ({ hook }) => {
  const { editor } = hook;
  await apply(hook, BASE_GLSL);
  await hook.waitFrames(120);
  await apply(hook, FREEZE_GLSL);
  await hook.waitFrames(5);
  // moved away from the spawn (BASE swirled them for ~1 s), now held there
  expect(await offSpawn(hook)).toBeGreaterThan(0.05);
  await editor.locator('.cm-content').click();
  await editor.keyboard.press('Control+K');
  await expect(editor.getByTestId('palette-input')).toBeFocused();
  await editor.getByTestId('palette-input').fill('particles.reset');
  await expect(editor.getByTestId('palette-row').first()).toHaveAttribute(
    'data-id',
    'particles.reset',
  );
  await editor.keyboard.press('Enter');
  await expect(editor.getByTestId('palette')).toBeHidden();
  await expect.poll(() => offSpawn(hook), { timeout: 5_000 }).toBeLessThan(1e-4);
  await apply(hook, BASE_GLSL);
});
