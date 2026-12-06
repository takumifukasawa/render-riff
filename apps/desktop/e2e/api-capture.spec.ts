// AI04 (decision 0021 B "Ordering" / C): `capture` through the socket of a running app (opt-in
// endpoint, as in api.spec.ts). A bright red cube added with scene.apply in front of the game
// camera shows in the PNG of `capture {target: game, afterSeq}` taken right away (no sleep) at
// the cube's projected place, and not in the capture before it; `scene` is refused while the
// Scene view tab is not shown and reads the tab's frame once it is; `editorWindow` returns a
// non-empty PNG; an afterSeq the output never reaches times out.
import { readFileSync, rmSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import type { Entity } from '@render-riff/scene';
import { pngSize } from '../src/main/api/capture-png';
import type { CaptureResult } from '../src/shared/api/methods-capture';
import type { SceneApplyResult } from '../src/shared/api/methods-document';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook'; // Window.__renderRiffStage3 typing
import { launchApiApp } from './api-client';
import { expect, test } from './fixtures';
import { activateTab, toLayout } from './ui';

type Vec3 = [number, number, number];

/** Decode the filter-0 RGBA8 PNG main writes for game / scene captures. */
function decodePng(path: string): { width: number; height: number; rgba: Buffer } {
  const b = readFileSync(path);
  let off = 8;
  let width = 0;
  let height = 0;
  const idat: Buffer[] = [];
  while (off < b.length) {
    const len = b.readUInt32BE(off);
    const type = b.toString('ascii', off + 4, off + 8);
    const data = b.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
    }
    if (type === 'IDAT') idat.push(data);
    off += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++)
    raw.copy(rgba, y * width * 4, y * (width * 4 + 1) + 1, (y + 1) * (width * 4 + 1));
  return { width, height, rgba };
}

/** Mean rgb (0..255) of a 9x9 box around (u, v) (0..1, top-left) of a decoded PNG. */
function probe(img: ReturnType<typeof decodePng>, u: number, v: number): [number, number, number] {
  const cx = Math.round(u * img.width);
  const cy = Math.round(v * img.height);
  const sum = [0, 0, 0];
  let n = 0;
  for (let y = cy - 4; y <= cy + 4; y++)
    for (let x = cx - 4; x <= cx + 4; x++) {
      if (x < 0 || y < 0 || x >= img.width || y >= img.height) continue;
      const i = (y * img.width + x) * 4;
      for (let c = 0; c < 3; c++) sum[c]! += img.rgba[i + c]!;
      n++;
    }
  return sum.map((s) => s / Math.max(1, n)) as [number, number, number];
}

const isRed = ([r, g, b]: [number, number, number]) => r > 90 && r > 1.6 * g && r > 1.6 * b;

test('capture: game after a scene.apply (pixel probe), scene view, editor window, timeout', async () => {
  test.setTimeout(240_000);
  const { app, client, dir } = await launchApiApp();
  const { editor, page: output } = app.hook;
  try {
    // the stage-3 view draws the scene's meshes in the game view
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await output.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });

    // scene: refused (not opened for the caller) while the Scene view tab is not shown
    const tabOpen = () => output.evaluate(() => window.__renderRiffTest!.sceneTab!.stats().open);
    expect(await tabOpen()).toBe(false);
    expect(await client.refused('capture', { target: 'scene' })).toMatchObject({
      code: 'disabled',
      reason: 'sceneViewClosed',
    });
    expect(await tabOpen()).toBe(false);

    const c2w = await output.evaluate(() => window.__renderRiffStage3!.gameCamera());
    expect(c2w).not.toBeNull();
    const at: Vec3 = [
      c2w![12]! - 3 * c2w![8]!,
      c2w![13]! - 3 * c2w![9]!,
      c2w![14]! - 3 * c2w![10]!,
    ];
    const uv = async () => {
      const p = await output.evaluate((w) => window.__renderRiffStage3!.project(w, 'game'), at);
      expect(p).not.toBeNull();
      return p!;
    };

    const before = await client.result<CaptureResult>('capture', { target: 'game' });
    expect(before.path).toMatch(/render-riff[\\/]captures[\\/]capture-.*-game\.png$/);
    const img0 = decodePng(before.path);
    expect([img0.width, img0.height]).toEqual([before.width, before.height]);
    const p0 = await uv();
    expect(isRed(probe(img0, p0.u, p0.v)), `before: ${probe(img0, p0.u, p0.v)}`).toBe(false);

    const cube: Entity = {
      id: 'ai04-red-cube',
      name: 'AI04 red cube',
      parent: null,
      transform: { t: at, r: [0, 0, 0, 1], s: [1, 1, 1] },
      actor: { type: 'mesh', sub: 'cube', data: { color: [1, 0, 0] } },
      components: {},
    };
    const applied = await client.result<SceneApplyResult>('scene.apply', {
      ops: [{ op: 'add', entities: [cube] }],
      label: 'AI04 cube',
    });
    // no sleep: afterSeq waits until the output drew a frame with that revision
    const after = await client.result<CaptureResult>('capture', {
      target: 'game',
      afterSeq: applied.seq,
      inline: true,
    });
    expect(after.seq).toBeGreaterThanOrEqual(applied.seq);
    expect(Buffer.from(after.png!, 'base64')).toEqual(readFileSync(after.path));
    const img1 = decodePng(after.path);
    const p1 = await uv();
    expect(isRed(probe(img1, p1.u, p1.v)), `after: ${probe(img1, p1.u, p1.v)}`).toBe(true);

    // width alone keeps the aspect
    const small = await client.result<CaptureResult>('capture', { target: 'game', width: 160 });
    expect(small.width).toBe(160);
    expect(Math.abs(small.height - Math.round((160 * after.height) / after.width))).toBeLessThan(2);

    // scene: the Scene view tab's frame once it is shown
    await toLayout(editor, 'production');
    await activateTab(editor, 'Scene view');
    await expect.poll(tabOpen, { timeout: 30_000 }).toBe(true);
    const scene = await client.result<CaptureResult>('capture', { target: 'scene', width: 320 });
    expect(scene.width).toBe(320);
    expect(decodePng(scene.path).width).toBe(320);

    // editorWindow: capturePage of the (off-screen) editor window
    const page = await client.result<CaptureResult>('capture', { target: 'editorWindow' });
    const dims = pngSize(readFileSync(page.path));
    expect(dims).toEqual({ width: page.width, height: page.height });
    expect(page.width).toBeGreaterThan(0);
    expect(readFileSync(page.path).length).toBeGreaterThan(1000);

    // a revision the output never reaches: timeout
    expect(
      await client.refused('capture', { target: 'game', afterSeq: applied.seq + 100_000 }),
    ).toMatchObject({ code: 'timeout' });
  } finally {
    client.socket.destroy();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
