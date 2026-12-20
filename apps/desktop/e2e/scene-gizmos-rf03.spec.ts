// RF03 (user 2026-12-01, Q138): the gizmo handle (and selection outline) are drawn from the document
// the shown frame was rendered from (`docSeq`), not from the editor's newer document, so the
// handle and the object move together while dragging. Asserts, at every shown frame during a real
// mouse drag on the X arrow, that the handle's screen position is within 2 px of the object's
// projected position in that frame, and that one drag is still one undo step.
import type { Page } from '@playwright/test';
import type { Entity } from '@render-riff/scene';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook';
import type {} from '../src/renderer/src/scene-view/scene-tab-boot';
import type { SceneStateView } from '../src/renderer/src/live/test-hooks';
import { expect, launchApp, test } from './fixtures';
import { activateTab, toLayout } from './ui';
import { rot, testEntity } from '../../../packages/scene/src/test-builders';

// RF04: latency / frame-rate budgets: run in a worker of their own, so the shared worker app of the
// earlier spec files is closed and does not render (GPU) next to this spec's app (RF02 failed once
// in a full run while passing alone: the output dropped frames under that load)
test.use({ app: 'latency' });

type Vec3 = [number, number, number];

const state = (p: Page) =>
  p.evaluate(
    () => window.__renderRiffTest!.scene?.state() ?? null,
  ) as Promise<SceneStateView | null>;

test('RF03: the gizmo handle stays on the object drawn in the shown frame while dragging; one undo step', async () => {
  test.setTimeout(240_000);
  const app = await launchApp();
  try {
    const { editor, page: output } = app.hook;
    await expect
      .poll(async () => (await state(editor))?.origin, { timeout: 30_000 })
      .toBe('created');
    await toLayout(editor, 'production');
    await activateTab(editor, 'Scene view');
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await output.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    await expect
      .poll(() => editor.getByTestId('scene-view').getAttribute('data-status'), { timeout: 30_000 })
      .toBe('live');

    const cam0 = (await output.evaluate(() => window.__renderRiffStage3!.sceneCamera()))!;
    const at: Vec3 = [
      cam0[12]! - 3 * cam0[8]!,
      cam0[13]! - 3 * cam0[9]!,
      cam0[14]! - 3 * cam0[10]!,
    ];
    const cube: Entity = testEntity({
      id: 'rf03-cube',
      name: 'RF03 cube',
      parent: null,
      transform: { t: at, r: rot(), s: [0.6, 0.6, 0.6] },
      role: 'mesh',
      sub: 'cube',
      data: { color: [0.8, 0.8, 0.8] },
      components: [],
    });
    await editor.evaluate(
      (c) => window.__renderRiffTest!.scene!.apply!([{ op: 'add', entities: [c] }]),
      cube,
    );
    await editor.waitForTimeout(500);
    const centre = (await editor.evaluate((x) => window.__renderRiffSceneTab!.clientPoint(x), at))!;
    await editor.mouse.click(centre.x - 14, centre.y + 14);
    await expect
      .poll(async () => (await editor.evaluate(() => window.__renderRiffSceneTab!.gizmo())).target)
      .toBe('rf03-cube');
    const handle = (await editor.evaluate(() => window.__renderRiffSceneTab!.gizmo())).handles!.x!;
    const dx = handle.x - centre.x;
    const dy = handle.y - centre.y;
    const len = Math.hypot(dx, dy) || 1;

    const depth0 = (await state(editor))!.undoDepth!;
    const logLen0 = await editor.evaluate(
      () => window.__renderRiffSceneTab!.latencyLog().frames.length,
    );
    // the object's position after each batch (seq -> position), read right after each step
    const poseAt = new Map<number, Vec3>();
    const readPose = async () => {
      const seq = await editor.evaluate(
        () => window.__renderRiffSceneTab!.latencyLog().ops.at(-1)?.seq ?? -1,
      );
      const t = (await state(editor))!.scene.entities.find((e) => e.id === 'rf03-cube')!.transform
        .t as Vec3;
      poseAt.set(seq, t);
    };
    await readPose();
    await editor.mouse.move(handle.x, handle.y);
    await editor.mouse.down();
    for (let i = 1; i <= 40; i++) {
      await editor.mouse.move(handle.x + (dx / len) * 6 * i, handle.y + (dy / len) * 6 * i);
      await readPose();
      await editor.waitForTimeout(10);
    }
    await editor.waitForTimeout(200);
    await editor.mouse.up();
    await editor.waitForTimeout(300);

    // where each recorded pose is on screen (the camera does not move during the drag)
    const where = new Map<number, { x: number; y: number }>();
    for (const [seq, p] of poseAt)
      where.set(
        seq,
        (await editor.evaluate((x) => window.__renderRiffSceneTab!.clientPoint(x), p))!,
      );
    const log = await editor.evaluate(() => window.__renderRiffSceneTab!.latencyLog());
    const frames = log.frames.slice(logLen0);
    const seqs = [...poseAt.keys()].sort((a, b) => a - b);
    const gap = (a: { x: number; y: number }, b: { x: number; y: number }) =>
      Math.hypot(a.x - b.x, a.y - b.y);
    let worst = 0;
    let worstLead = 0;
    let checked = 0;
    for (const f of frames) {
      if (f.docSeq === null || !f.handle) continue;
      const w = where.get(f.docSeq);
      if (!w) continue;
      checked++;
      worst = Math.max(worst, gap(f.handle, w));
      // for the record: how far the doc-placed handle (the old look) would have led this frame
      const newest = log.ops.filter((o) => o.at <= f.at && where.has(o.seq)).at(-1);
      if (newest) worstLead = Math.max(worstLead, gap(where.get(newest.seq)!, w));
    }
    console.log(
      `[rf03] ${checked} frames checked of ${frames.length}; handle vs object in the shown frame: ` +
        `worst ${worst.toFixed(2)} px; the doc pose led it by up to ${worstLead.toFixed(1)} px (${seqs.length} batches)`,
    );
    const st = await output.evaluate(() => window.__renderRiffTest!.sceneTab!.stats());
    const med = (a: number[]) => [...a].sort((x, y) => x - y)[a.length >> 1] ?? NaN;
    console.log(
      `[rf03] createImageBitmap ${med(st.createMs).toFixed(1)} ms, post ${med(st.postMs).toFixed(2)} ms (medians)`,
    );
    expect(checked).toBeGreaterThan(20);
    expect(worst).toBeLessThanOrEqual(2);
    // one drag is one undo step
    expect((await state(editor))!.undoDepth).toBe(depth0 + 1);
  } finally {
    await app.close();
  }
});
