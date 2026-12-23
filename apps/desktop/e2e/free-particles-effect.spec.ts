// FX-FP: the free particles (the Engine's `freeParticles` lane, scene lane `free-particles`) are a
// project effect like the built-ins: vfx.list lists them, the Inspector's Edit effect on the
// Particles entity opens them in the VFX panel (the project copy vfx/freeParticles.vfx.json is
// made then), a panel edit rebuilds the Engine's lane with its particles kept (no re-seed jump),
// and the panel's Mod+Z puts the file and the lane back. The panel header's Throttle drives the
// param of the selected entity's lane. VX1c: a second module file and an expression that reads a
// `Value` run in the Engine's lane too (the resting stage-1 view).
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ParamsListResult } from '../src/shared/api/methods-params';
import type { VfxApplyApiResult, VfxListResult } from '../src/shared/api/methods-vfx';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import { launchApiApp } from './api-client';
import { FLOATS, expect, test } from './fixtures';
import { seedSketchRoot } from './sketch-root';
import { activateTab, expectSelected } from './ui';

type Module = { id: string; module: string; params?: Record<string, unknown> };
type Effect = Record<'emitter' | 'initialize' | 'update' | 'render', Module[]>;

/** VX1c: a second module file of the effect: it writes its param into every particle's lifetime. */
const MARK = `/* rr-module
{
  "doc": "e2e: a mark in the lifetime (the free particles never die and are not drawn by it).",
  "reads": ["particle.velocity"],
  "writes": ["particle.velocity"],
  "params": {"mark": {"type": "float", "default": 1, "doc": "The mark (s)."}}
}
*/
void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime, float mark) {
    particle.velocity.w = mark;
}
`;
/** ... with a `Value` that its param's expression reads: the mark is 6. */
const MARK_OPS = [
  { op: 'insert', path: ['update'], value: { id: 'gain', module: 'Value', params: { value: 2 } } },
  {
    op: 'insert',
    path: ['update'],
    value: { id: 'mark', module: 'mark.glsl', params: { mark: { expr: 'local.gain * 3.0' } } },
  },
];

function maxPosDelta(a: number[], b: number[]): number {
  let m = 0;
  for (let i = 0; i + 2 < a.length; i += FLOATS)
    for (let k = 0; k < 3; k++) m = Math.max(m, Math.abs(a[i + k]! - b[i + k]!));
  return m;
}

test('FX-FP: Edit effect on the Particles entity opens freeParticles; a panel edit rebuilds the Engine lane (particles kept); Mod+Z', async () => {
  test.setTimeout(240_000);
  // the sample project has the file; this test is about a project without one
  const sketchRoot = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-e2e-free-effect-')));
  const file = join(sketchRoot, 'vfx', 'freeParticles.vfx.json');
  rmSync(file, { force: true });
  const { app, client } = await launchApiApp({ sketchRoot });
  const hook = app.hook;
  const { editor } = hook;
  const fileEffect = () => JSON.parse(readFileSync(file, 'utf8')) as Effect;
  const emissive = (e: Effect) => e.render.find((m) => m.id === 'out')?.params?.['emissive'];
  try {
    const list = await client.result<VfxListResult>('vfx.list', {});
    expect(list.effects.find((e) => e.name === 'freeParticles')).toMatchObject({
      status: 'builtin',
    });
    await expect
      .poll(async () => (await hook.stats()).frames, { timeout: 30_000 })
      .toBeGreaterThan(0);

    // Hierarchy > Particles > Inspector Edit effect
    await activateTab(editor, 'Hierarchy');
    await editor.getByTestId('hierarchy-row-particles').click();
    await expect(editor.getByTestId('inspector-particles-lane')).toHaveAttribute(
      'data-value',
      'free-particles',
      { timeout: 30_000 },
    );
    await expect(editor.getByTestId('inspector-particles-lane-why')).toHaveCount(0);
    const edit = editor.getByTestId('inspector-particles-edit');
    await expect(edit).toBeEnabled();
    await edit.click();
    const panel = editor.locator('[data-slot="vfx-stack"]');
    await expect(panel).toBeVisible();
    await expectSelected(editor, 'vfx-stack-effect', 'freeParticles');
    await expect(editor.getByTestId('vfx-stack-stages')).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => existsSync(file), { timeout: 10_000 }).toBe(true);
    expect(emissive(fileEffect())).toBeUndefined();

    // a panel edit: the Engine lane is rebuilt on it (new compute revision), particles kept
    const row = (id: string) => panel.locator(`[data-testid="vfx-module"][data-id="${id}"]`);
    await row('out').getByTestId('vfx-module-open').click();
    const num = row('out')
      .locator('.rr-vfx-param[data-param="emissive"]')
      .getByTestId('vfx-param-number');
    const rev0 = (await hook.stats()).computeRevision;
    const before = await hook.particles(8);
    const f0 = (await hook.stats()).frames;
    await num.click();
    await expect(num).toHaveAttribute('data-typing', 'true');
    await editor.keyboard.press('ControlOrMeta+a');
    await editor.keyboard.type('3');
    await editor.keyboard.press('Enter');
    await expect.poll(() => emissive(fileEffect()), { timeout: 20_000 }).toBe(3);
    await expect
      .poll(async () => (await hook.stats()).computeRevision, { timeout: 20_000 })
      .not.toBe(rev0);
    const after = await hook.particles(8);
    const f1 = (await hook.stats()).frames;
    // kept: the move across the rebuild is what the elapsed frames explain (a re-seed puts the
    // particles back in their spawn shell, far from where they were)
    const a0 = (await hook.stats()).frames;
    const pa = await hook.particles(8);
    await hook.waitFrames(10);
    const pb = await hook.particles(8);
    const rate = maxPosDelta(pa, pb) / Math.max(1, (await hook.stats()).frames - a0);
    const gap = Math.max(1, f1 - f0 + 2);
    expect(maxPosDelta(before, after)).toBeLessThan(0.05 + 1.5 * rate * gap);
    expect(after.every(Number.isFinite)).toBe(true);

    // Mod+Z (focus on a module row: the panel's keys) puts the file and the lane back
    const rev1 = (await hook.stats()).computeRevision;
    await expect(panel).not.toHaveAttribute('aria-busy', 'true', { timeout: 20_000 });
    const at = row('out').getByTestId('vfx-module-open');
    await at.focus();
    await editor.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => emissive(fileEffect()), { timeout: 20_000 }).toBeUndefined();
    await expect
      .poll(async () => (await hook.stats()).computeRevision, { timeout: 20_000 })
      .not.toBe(rev1);

    // VX1c: another module file and an expression, in the Engine's lane
    writeFileSync(join(sketchRoot, 'vfx', 'mark.glsl'), MARK);
    const marked = await client.result<VfxApplyApiResult>('vfx.apply', {
      name: 'freeParticles',
      ops: MARK_OPS,
    });
    expect(marked, JSON.stringify(marked)).toMatchObject({ status: 'applied', errors: [] });
    const marks = async () => (await hook.particles(8)).filter((_, i) => i % FLOATS === 7);
    await expect.poll(marks, { timeout: 10_000 }).toEqual(Array(8).fill(6));

    // the entity selected again keeps its effect; the header's Throttle needs the stage-3 view
    await activateTab(editor, 'Hierarchy');
    await editor.getByTestId('hierarchy-row-particles').click();
    await expectSelected(editor, 'vfx-stack-effect', 'freeParticles');
    await expect(editor.getByTestId('vfx-stack-throttle-why')).toContainText('Stage 3');
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    const throttle = editor.getByTestId('vfx-stack-throttle-slider');
    await expect(throttle).toHaveAttribute('aria-valuenow', '0', { timeout: 30_000 });
    await throttle.focus();
    await throttle.press('End');
    const value = async () =>
      (await client.result<ParamsListResult>('params.list', {})).params.find(
        (p) => p.id === 'vfx.particles.throttle', // FU3: listed once, under the entity's id
      )?.value;
    await expect.poll(value, { timeout: 10_000 }).toBe(1);
    await throttle.press('Home');
    await expect.poll(value, { timeout: 10_000 }).toBe(0);
    expect(await hook.diagnostics()).toEqual([]);
  } finally {
    await app.close();
    rmSync(sketchRoot, { recursive: true, force: true });
  }
});
