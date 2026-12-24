// D401 (decision 0015 Q62-Q65): the Frame Debugger panel. Capture records ONE frame of the game
// view on the output side (render-graph capture.ts) and sends it to the editor once (snapshot
// buffers in the reply's transfer list):
//  - the pass list holds lighting -> bloom -> tonemap in that order, grouped by queue;
//  - the output keeps rendering during the capture (game-view frame counter advances, no host
//    tick interval over 2 vsync around it; numbers logged);
//  - a scene cube whose surface() writes emissive 4.0 reads ~4.0 in the snapshot after
//    `scene-meshes` (raw float under the mouse, A1 idea); the G-buffer Normal channel of the same
//    pixel (surface normal +X) reads ~(1, 0, 0);
//  - the link of the material's function switches the Code tab to that function; "Open large" shows the same
//    capture as a centre tab; "Full size" reads the target again at full resolution.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type { Entity, SceneOp } from '@render-riff/scene';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook';
import type { SceneStateView } from '../src/renderer/src/live/test-hooks';
import { expect, launchApp, test } from './fixtures';
import { timingOn } from './perf';
import { seedSketchRoot } from './sketch-root';
import { activateTab, dockTab, toLayout } from './ui';
import { classifyVsyncs } from '../../../scripts/vsync.mjs';
import { rot, testEntity } from '../../../packages/scene/src/test-builders';

type Vec3 = [number, number, number];

const state = (p: Page) =>
  p.evaluate(
    () => window.__renderRiffTest!.scene?.state() ?? null,
  ) as Promise<SceneStateView | null>;
const apply = (p: Page, ops: SceneOp[]) =>
  p.evaluate((o) => window.__renderRiffTest!.scene!.apply!(o), ops);
const gameFrames = async (p: Page) =>
  (await p.evaluate(() => window.__renderRiffTest!.graph.stats())).viewFrames['game'] ?? 0;

const cube = (id: string, t: Vec3): Entity =>
  testEntity({
    id,
    name: id,
    parent: null,
    transform: { t, r: rot(), s: [0.8, 0.8, 0.8] },
    role: 'mesh',
    sub: 'cube',
    data: { color: [0.8, 0.7, 0.6], material: 'glow' },
    components: [],
  });

const GLOW_PLUS_X = `Surface surface(Surface s) {
    s.albedo = vec3(0.0);
    s.emissive = vec3(4.0);
    s.normal = vec3(1.0, 0.0, 0.0);
    return s;
}
`;

const readout = async (root: ReturnType<Page['locator']>) => {
  const v = await root.getByTestId('frame-debugger-readout').getAttribute('data-values');
  return v ? (JSON.parse(v) as (number | string)[]) : null;
};

test.describe.configure({ mode: 'serial' });

test('D401: capture one game-view frame: pass list, HDR readout, G-buffer normal, function link, open large, full size @timing', async () => {
  test.setTimeout(300_000);
  const sketchRoot = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-d401-sketch-')));
  mkdirSync(join(sketchRoot, 'materials'), { recursive: true });
  writeFileSync(join(sketchRoot, 'materials/glow.glsl'), GLOW_PLUS_X);
  writeFileSync(
    join(sketchRoot, 'materials/glow.material.json'),
    JSON.stringify({ version: 1, id: 'glow', shader: 'glow.glsl' }),
  );
  const app = await launchApp({ sketchRoot });
  try {
    const { editor, page } = app.hook;
    await expect
      .poll(async () => (await state(editor))?.origin, { timeout: 30_000 })
      .toBe('created');
    await expect.poll(async () => (await state(page))?.source, { timeout: 30_000 }).toBe('editor');
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    await expect
      .poll(async () =>
        (await page.evaluate(() => window.__renderRiffTest!.graph.json()))?.views
          .find((x) => x.name === 'game')
          ?.passes.includes('lighting'),
      )
      .toBe(true);

    // a cube 3 m in front of the game camera, its surface(): emissive 4.0, normal +X
    const c2w = (await page.evaluate(() => window.__renderRiffStage3!.gameCamera()))!;
    const centre: Vec3 = [c2w[12]! - 3 * c2w[8]!, c2w[13]! - 3 * c2w[9]!, c2w[14]! - 3 * c2w[10]!];
    await apply(editor, [{ op: 'add', entities: [cube('fd-cube', centre)] }]);
    await expect
      .poll(async () => (await page.evaluate(() => window.__renderRiffStage3!.meshes())).count)
      .toBe(1);
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.__renderRiffTest!.materials!.stats()))?.builds,
        { timeout: 30_000 },
      )
      .toBe(1);
    await page.waitForTimeout(300);
    const uv = (await page.evaluate((w) => window.__renderRiffStage3!.project(w, 'game'), centre))!;

    // --- capture from the bottom panel, while measuring the output's ticks -------------------
    await toLayout(editor, 'production');
    await activateTab(editor, 'Frame Debugger');
    const panel = editor.locator('[data-slot="frame-debugger"]');
    await expect(panel).toBeVisible();
    // TS10: the control window, the tick windows and the stall assert only when timingOn() (e2e/perf.ts)
    const timing = timingOn();
    const vsync = await page.evaluate(
      () =>
        new Promise<number>((r) => {
          const t: number[] = [];
          const f = (x: number) =>
            t.push(x) < 30 ? requestAnimationFrame(f) : r((t[29]! - t[0]!) / 29);
          requestAnimationFrame(f);
        }),
    );
    const tickWindow = () => page.evaluate(() => window.__renderRiffTest!.timing.intervals(3000));
    const summary = (iv: number[]) => ({
      n: iv.length,
      max: +Math.max(...iv).toFixed(1),
      twoVsync: classifyVsyncs(iv, vsync).twoVsync.length,
      over2vsync: classifyVsyncs(iv, vsync).over.length,
    });
    // control: the same window without a capture (other worktrees' e2e runs load the machine)
    const control = timing ? summary(await tickWindow()) : null;
    const status = panel.getByTestId('frame-debugger-status');
    const attr = async (k: string) => Number(await status.getAttribute(k));
    const captureOnce = async (label: string) => {
      const framesBefore = await gameFrames(page);
      const ticks = timing ? tickWindow() : null;
      if (timing) await page.waitForTimeout(800);
      const done = (await status.getAttribute('data-round-trip')) ?? '';
      await panel.getByTestId('frame-debugger-capture').click();
      await expect(status).toHaveAttribute('data-status', 'ready', { timeout: 20_000 });
      await expect(status).not.toHaveAttribute('data-round-trip', done);
      const framesAfter = await gameFrames(page);
      const iv = ticks ? summary(await ticks) : null;
      console.log(
        `[d401] ${label}: vsync ${vsync.toFixed(2)} ms; host ticks (3 s window) control ${JSON.stringify(control)} with capture ${JSON.stringify(iv)}; game frames ${framesBefore} -> ${framesAfter}; capture frame GPU span ${(await attr('data-span')).toFixed(2)} ms vs avg ${(await attr('data-baseline')).toFixed(2)} ms; execute ${(await attr('data-execute')).toFixed(2)} ms, readback ${(await attr('data-readback')).toFixed(1)} ms, ${((await attr('data-bytes')) / 2 ** 20).toFixed(1)} MB, round trip ${(await attr('data-round-trip')).toFixed(0)} ms; status: ${await status.textContent()}`,
      );
      // the output keeps rendering, and the capture adds no stall beyond about one frame
      expect(framesAfter).toBeGreaterThan(framesBefore);
      if (iv && control) expect(iv.max).toBeLessThan(Math.max(control.max + 4 * vsync, 6 * vsync));
    };
    await captureOnce('first capture');
    await captureOnce('second capture');

    // --- the pass list ------------------------------------------------------------------------
    const names = await panel
      .getByTestId('frame-debugger-pass')
      .evaluateAll((els) => els.map((e) => e.getAttribute('data-pass')!));
    console.log(`[d401] passes ${JSON.stringify(names)}`);
    const at = (n: string) => names.indexOf(n);
    for (const n of ['scene-meshes', 'lighting', 'bloom', 'tonemap'])
      expect(at(n), n).toBeGreaterThanOrEqual(0);
    expect(at('scene-meshes')).toBeLessThan(at('lighting'));
    expect(at('lighting')).toBeLessThan(at('bloom'));
    expect(at('bloom')).toBeLessThan(at('tonemap'));
    const groups = await panel
      .locator('[data-queue-group]')
      .evaluateAll((els) => els.map((e) => e.getAttribute('data-queue-group')!));
    expect(groups).toEqual(expect.arrayContaining(['opaque', 'lighting', 'post', 'encode']));

    // --- "Open large": the same capture as a centre tab -------------------------------------
    await panel.getByTestId('frame-debugger-open-large').click();
    const large = editor.locator('[data-slot="frame-debugger-view"]');
    await expect(large).toBeVisible();
    await expect(dockTab(editor, 'Frame Debugger (large)')).toHaveClass(/dv-active-tab/);
    await expect(large.getByTestId('frame-debugger-status')).toHaveText(
      (await status.textContent())!,
    );

    // --- HDR readout after scene-meshes: emissive 4.0 -----------------------------------------
    await large.locator('[data-pass="scene-meshes"]').click();
    await expect(large.getByTestId('frame-debugger-details')).toHaveAttribute(
      'data-pass',
      'scene-meshes',
    );
    const canvas = large.getByTestId('frame-debugger-canvas');
    const hover = async () => {
      const b = (await canvas.boundingBox())!;
      await editor.mouse.move(b.x + uv.u * b.width, b.y + uv.v * b.height);
    };
    await hover();
    await expect.poll(() => readout(large)).not.toBeNull();
    const hdr = (await readout(large))!.map(Number);
    console.log(`[d401] scene after scene-meshes at the cube centre: ${JSON.stringify(hdr)}`);
    for (let c = 0; c < 3; c++) expect(Math.abs(hdr[c]! - 4) / 4).toBeLessThanOrEqual(0.01);

    // --- G-buffer Normal channel: +X ------------------------------------------------------------
    await large.locator('[data-channel="normal"]').click();
    await expect(large.locator('[data-channel="normal"]')).toHaveAttribute('aria-pressed', 'true');
    await editor.mouse.move(0, 0);
    await hover();
    await expect.poll(() => readout(large)).not.toBeNull();
    const n = (await readout(large))!.map(Number);
    console.log(`[d401] G-buffer normal at the cube centre: ${JSON.stringify(n)}`);
    expect(n[0]).toBeGreaterThan(0.99);
    expect(Math.abs(n[1]!)).toBeLessThan(0.02);
    expect(Math.abs(n[2]!)).toBeLessThan(0.02);
    // the other channels exist for a G-buffer writer
    for (const ch of ['baseColor', 'roughness', 'metallic', 'velocity', 'depth'])
      await expect(large.locator(`[data-channel="${ch}"]`)).toBeVisible();

    // details: counters, resources, pipeline state, shader source
    const details = large.getByTestId('frame-debugger-details');
    await expect(details.getByTestId('frame-debugger-counts')).toContainText('1 render');
    await expect(
      details.locator('[data-testid="frame-debugger-writes"] [data-resource="gbuffer.normal"]'),
    ).toContainText('rgba16float');
    await expect(details.getByTestId('frame-debugger-wgsl').first()).toContainText('mesh-pass.ts');
    console.log(`[d401] scene-meshes details: ${(await details.textContent())?.slice(0, 600)}`);

    // --- "Full size" ---------------------------------------------------------------------------
    await large.getByTestId('frame-debugger-full').click();
    await expect(large.getByTestId('frame-debugger-snapshot')).toContainText('(full size)', {
      timeout: 20_000,
    });
    console.log(
      `[d401] full size: ${await large.getByTestId('frame-debugger-snapshot').textContent()}`,
    );
    await hover();
    await expect.poll(async () => Number((await readout(large))?.[0])).toBeGreaterThan(0.99);

    // --- the user function link switches the Code tab -------------------------------------------
    const link = details.locator('[data-fn="material.glow"]');
    await expect(link).toBeVisible();
    await link.click();
    await expect(dockTab(editor, 'Code')).toHaveClass(/dv-active-tab/);
    await expect
      .poll(() => editor.evaluate(() => window.__renderRiffTest!.functions!.active()))
      .toBe('material.glow');
  } finally {
    await app.close();
    rmSync(sketchRoot, { recursive: true, force: true });
  }
});
