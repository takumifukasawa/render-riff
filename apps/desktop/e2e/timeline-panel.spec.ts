// TB8 (decision 0029, B1-4): the Timeline panel end to end. Scrubbing the ruler moves the picture
// (RB3: the Scene view's, B1-4, and the game's), K adds a key (document + output + file on disk) and Cmd/Ctrl+Z with the focus in the
// panel undoes just that (the scene is untouched), closing the panel turns Preview off.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Entity } from '@render-riff/scene';
import { createTimelineAsset, serializeTimelineFile } from '@render-riff/timeline';
import type { SceneApplyResult, SceneGetResult } from '../src/shared/api/methods-document';
import type { ApiTimelineState, TimelineGetResult } from '../src/shared/api/methods-timeline';
import type { CaptureResult } from '../src/shared/api/methods-capture';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook'; // Window.__renderRiffStage3 typing
import { launchApiApp } from './api-client';
import { expect, test } from './fixtures';
import { decodePng, isRed, probe } from './png-probe';
import { rot, testEntity } from '../../../packages/scene/src/test-builders';
import { activateTab, dockTab } from './ui';

const TPF = 400; // 24000 ticks/s at 60 fps
const cube: Entity = testEntity({
  id: 'tb8-cube',
  name: 'Cube',
  transform: { t: [0.5, 0, 0], r: rot(), s: [1, 1, 1] },
  role: 'mesh',
  sub: 'cube',
  data: { color: [1, 0, 0] },
});
const director: Entity = testEntity({
  id: 'tb8-director',
  name: 'Director',
  components: [
    {
      id: 'dir',
      type: 'timelineDirector',
      data: { timeline: 'tb8', playOnAwake: false, wrap: 'hold' },
    },
  ],
});

// the cube's x: a cubic hump 0 -> 30 -> 0 at frames 0 / 60 / 120 (a key added between them bends it)
function tb8File(): string {
  const asset = createTimelineAsset(240 * TPF);
  const key = (frame: number, value: number) => ({
    tick: frame * TPF,
    value,
    interpolation: 'cubic' as const,
  });
  asset.tracks = [
    {
      id: 'cube-x',
      kind: 'property',
      binding: 'Cube',
      clips: [
        {
          id: 'c1',
          start: 0,
          duration: asset.duration,
          curves: [
            {
              property: 'transform.t',
              channel: 0,
              keys: [key(0, 0), key(60, 30), key(120, 0)],
            },
          ],
        },
      ],
    },
  ];
  return serializeTimelineFile(asset);
}

type File = {
  tracks: Array<{ clips: Array<{ curves: Array<{ keys: Array<{ tick: number }> }> }> }>;
};
const keyTicks = (f: unknown) =>
  (f as File).tracks[0]!.clips[0]!.curves[0]!.keys.map((k) => k.tick);

test('timeline panel: scrub moves the picture; K adds a key and Cmd+Z undoes it; closing the panel ends Preview', async () => {
  test.setTimeout(240_000);
  const { app, client } = await launchApiApp();
  const { editor, page: output, sketchRoot } = app.hook;
  try {
    const file = join(sketchRoot, 'timelines', 'tb8.timeline.json');
    mkdirSync(join(sketchRoot, 'timelines'), { recursive: true });
    writeFileSync(file, tb8File());
    await expect
      .poll(
        async () =>
          (
            await client.result<{ timelines: Array<{ name: string; status: string }> }>(
              'timeline.list',
            )
          ).timelines.find((t) => t.name === 'tb8')?.status,
        { timeout: 30_000 },
      )
      .toBe('ok');

    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await output.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    const applied = await client.result<SceneApplyResult>('scene.apply', {
      ops: [{ op: 'add', entities: [cube, director] }],
      label: 'TB8 scene',
    });
    const state = (m: string, p?: object) => client.result<ApiTimelineState>(m, p);
    const live = (afterSeq?: number | null) =>
      client.result<SceneGetResult>('scene.get', {
        layer: 'live',
        ...(afterSeq == null ? {} : { afterSeq }),
      });
    const cubeX = (r: SceneGetResult) =>
      r.scene.entities.find((e) => e.id === 'tb8-cube')!.transform.t[0];
    // `project` is null until the view has rendered a frame (its last camera is set by the frame):
    // wait for that rather than reading once (TK1)
    const projected = async (world: [number, number, number], view: 'game' | 'scene') => {
      let found: { u: number; v: number; distance: number } | null = null;
      await expect
        .poll(
          async () => {
            found = await output.evaluate(([w, v]) => window.__renderRiffStage3!.project(w, v), [
              world,
              view,
            ] as const);
            return found !== null;
          },
          { timeout: 30_000 },
        )
        .toBe(true);
      return found!;
    };
    const at = await projected([0, 0, 0], 'game');
    const redAt = async (seq: number | null) => {
      const c = await client.result<CaptureResult>('capture', {
        target: 'game',
        afterSeq: seq ?? undefined,
      });
      return isRed(probe(decodePng(c.path), at.u, at.v));
    };
    // RB3 (B1-4): the Scene view picture (the editor's Edit-mode view, where Edit Preview matters)
    await activateTab(editor, 'Scene view');
    const sceneOpen = () => output.evaluate(() => window.__renderRiffTest!.sceneTab!.stats().open);
    await expect.poll(sceneOpen, { timeout: 30_000 }).toBe(true);
    // inside the cube at frame 0 (x 0), off the origin where the director's icon sits, on the side
    // away from +x (where the cube goes)
    const atScene = await projected([-0.35, -0.2, 0], 'scene');
    const redInScene = async (seq: number | null) => {
      const c = await client.result<CaptureResult>('capture', {
        target: 'scene',
        afterSeq: seq ?? undefined,
      });
      return isRed(probe(decodePng(c.path), atScene.u, atScene.v));
    };
    await live(applied.seq);

    // show the panel: Preview turns on, the panel follows the scene's director
    await client.result('commands.run', { id: 'panel.show', args: { id: 'timeline' } });
    const preview = editor.getByTestId('timeline-preview');
    await expect(preview).toHaveAttribute('aria-checked', 'true');
    await expect.poll(async () => (await state('timeline.state')).previewing).toBe(true);
    // ---- TP1: every text of the panel is on the type scale (11 px body and ruler labels, K1), not 16 px
    const sizes = await editor.getByTestId('timeline-panel').evaluate((root) => {
      const px = (el: Element) => parseFloat(getComputedStyle(el).fontSize);
      const texts = [root, ...root.querySelectorAll('*')].filter((el) =>
        [...el.childNodes].some((n) => n.nodeType === 3 && (n.textContent ?? '').trim()),
      );
      return texts.map((el) => ({ cls: el.className.toString().slice(0, 40), px: px(el) }));
    });
    expect(sizes.length).toBeGreaterThan(3);
    expect(sizes.filter((t) => t.px > 11)).toEqual([]);
    expect(
      await editor.getByTestId('timeline-panel').evaluate((r) => getComputedStyle(r).fontSize),
    ).toBe('11px');
    // the playhead has a head and the end is labelled
    await expect(editor.getByTestId('timeline-end-label')).toHaveText('end');
    // ---- the playhead: press + drag on the ruler. One calibration probe maps x to frames.
    const ruler = editor.getByTestId('timeline-ruler');
    const settledState = async () => {
      let prev = Number.NaN;
      await expect
        .poll(
          async () => {
            const f = (await state('timeline.state')).frame;
            const same = f === prev;
            prev = f;
            return same;
          },
          { timeout: 15_000 },
        )
        .toBe(true);
      return state('timeline.state');
    };
    const dragRuler = async (x: number) => {
      const b = (await ruler.boundingBox())!;
      const y = b.y + b.height / 2;
      await editor.mouse.move(b.x + b.width / 2, y);
      await editor.mouse.down();
      await editor.mouse.move(x, y, { steps: 4 });
      await editor.mouse.up();
      return settledState();
    };
    const b0 = (await ruler.boundingBox())!;
    const xa = b0.x + b0.width * 0.2;
    const xb = b0.x + b0.width * 0.5;
    const fa = (await dragRuler(xa)).frame;
    const fb = (await dragRuler(xb)).frame;
    expect(fb).toBeGreaterThan(fa);
    const perPx = (fb - fa) / (xb - xa);
    const scrubTo = async (frame: number) => {
      const s = await dragRuler(xa + (frame - fa) / perPx);
      expect(Math.abs(s.frame - frame), `scrub to ${frame}: frame ${s.frame}`).toBeLessThan(3);
      return s;
    };

    // scrub: the output picture follows (the cube leaves the pixel, comes back at frame 0)
    const s0 = await scrubTo(0);
    expect(s0.frame).toBeLessThan(2);
    expect(s0.previewing).toBe(true);
    expect(cubeX(await live(s0.seq))).toBeLessThan(1); // the cube's authored x is 0.5
    expect(await redAt(s0.seq)).toBe(true);
    expect(await redInScene(s0.seq)).toBe(true);
    const s90 = await scrubTo(90);
    const x90 = cubeX(await live(s90.seq));
    expect(x90).toBeGreaterThan(1);
    expect(x90).toBeLessThan(30);
    expect(await redAt(s90.seq)).toBe(false);
    expect(await redInScene(s90.seq)).toBe(false);

    // ---- + Key: K with the focus in the panel adds a key at the playhead on the selected curve
    const authoredBefore = await client.result<SceneGetResult>('scene.get', { layer: 'authored' });
    const get = () => client.result<TimelineGetResult>('timeline.get', { name: 'tb8' });
    const ticksNow = async () => {
      const g = await get();
      return g.status === 'ok' ? keyTicks(g.timeline) : [];
    };
    const onDisk = () => keyTicks(JSON.parse(readFileSync(file, 'utf8')));
    expect(await ticksNow()).toEqual([0, 60 * TPF, 120 * TPF]);
    // measured at frame 45 (between the new key and the key at 60): the cubic there bends
    const seek45 = async () => cubeX(await live((await state('timeline.seek', { frame: 45 })).seq));
    const before45 = await seek45();

    const s30 = await scrubTo(30);
    await editor.getByTestId('timeline-row-binding:Cube/prop:transform.t/ch:0').click();
    await editor.keyboard.press('k');
    await expect.poll(ticksNow).toHaveLength(4);
    const ticks = await ticksNow();
    const added = ticks.find((t) => ![0, 60 * TPF, 120 * TPF].includes(t))!;
    expect(Math.abs(added - s30.tick)).toBeLessThanOrEqual(TPF);
    // RC2 (0033 U4 a): K keeps the drawn shape: the new key is a `user` key carrying the curve's
    // slope, so the picture between the keys does not bend (an `auto` key would)
    const g = await get();
    const kept = g.status === 'ok' ? (g.timeline as File).tracks[0]!.clips[0]!.curves[0]!.keys : [];
    expect(kept.find((k) => k.tick === added)).toMatchObject({ tangentMode: 'user' });
    expect(Math.abs((await seek45()) - before45)).toBeLessThan(0.05);
    // the file on disk follows after the autosave
    await expect.poll(onDisk, { timeout: 30_000 }).toEqual(ticks);
    await expect
      .poll(async () => {
        const l = await client.result<{ timelines: Array<{ name: string; unsaved?: boolean }> }>(
          'timeline.list',
        );
        return l.timelines.find((t) => t.name === 'tb8')?.unsaved;
      })
      .toBe(false);

    // Cmd / Ctrl+Z (the focus is in the panel): the key is gone, the scene is untouched
    await editor.getByTestId('timeline-ruler').click();
    await editor.keyboard.press('ControlOrMeta+z');
    await expect.poll(ticksNow).toEqual([0, 60 * TPF, 120 * TPF]);
    await expect
      .poll(async () => Math.abs((await seek45()) - before45), { timeout: 30_000 })
      .toBeLessThan(5e-4);
    await expect.poll(onDisk, { timeout: 30_000 }).toEqual([0, 60 * TPF, 120 * TPF]);
    const authoredAfter = await client.result<SceneGetResult>('scene.get', { layer: 'authored' });
    // (the seq is one series shared with the timeline documents, so it moves; the scene does not)
    expect(authoredAfter.scene).toEqual(authoredBefore.scene);
    expect(cubeX(authoredAfter)).toBe(0.5);

    // ---- closing the panel: Preview off, the output shows the authored state
    const away = await scrubTo(90);
    expect(await redAt(away.seq)).toBe(false);
    await dockTab(editor, 'Timeline').locator('.dv-default-tab-action').click();
    await expect.poll(async () => (await state('timeline.state')).previewing).toBe(false);
    await expect.poll(async () => cubeX(await live()), { timeout: 30_000 }).toBe(0.5);
    const closed = await state('timeline.state');
    expect(await redAt(closed.seq)).toBe(true);
  } finally {
    await app.close();
  }
});

// UX2 (H2), AT4 (0036 §5): the `+ Track` picker stays inside the window and its list scrolls: the
// last item is reachable.
test('timeline panel: the + Track picker scrolls, its last item can be reached', async () => {
  test.setTimeout(180_000);
  const { app, client } = await launchApiApp();
  const { editor, sketchRoot } = app.hook;
  try {
    mkdirSync(join(sketchRoot, 'timelines'), { recursive: true });
    writeFileSync(join(sketchRoot, 'timelines', 'tb8.timeline.json'), tb8File());
    await client.result<SceneApplyResult>('scene.apply', {
      ops: [{ op: 'add', entities: [cube, director] }],
      label: 'UX2 scene',
    });
    await client.result('commands.run', { id: 'panel.show', args: { id: 'timeline' } });
    await editor.getByTestId('timeline-add-track').click();
    const picker = editor.getByTestId('timeline-add-track-picker');
    await expect(picker).toBeVisible();
    // never outside the window; the list scrolls (overflow auto)
    const list = editor.getByTestId('timeline-add-track-picker-list');
    await expect
      .poll(() =>
        picker.evaluate((m) => {
          const r = m.getBoundingClientRect();
          return r.top >= 0 && r.bottom <= window.innerHeight;
        }),
      )
      .toBe(true);
    await expect.poll(() => list.evaluate((l) => getComputedStyle(l).overflowY)).toBe('auto');
    await editor.getByTestId('timeline-add-track-picker-item-params').click();
    // End moves the active row to the last one and scrolls it into view
    await editor.keyboard.press('End');
    await expect
      .poll(() =>
        list.evaluate((l) => {
          const a = l.querySelector('[data-active]');
          if (!a) return false;
          const lr = l.getBoundingClientRect();
          const ar = a.getBoundingClientRect();
          return ar.top >= lr.top - 1 && ar.bottom <= lr.bottom + 1;
        }),
      )
      .toBe(true);
    await editor.keyboard.press('Escape');
  } finally {
    await app.close();
  }
});

// UX4 (H3): deleting the only key of a channel keeps its row (an empty curve stays in the file);
// K on that row keys the same curve again.
test('timeline panel: deleting the only z key keeps the z row; K keys it again', async () => {
  test.setTimeout(180_000);
  const { app, client } = await launchApiApp();
  const { editor, sketchRoot } = app.hook;
  try {
    const asset = JSON.parse(tb8File()) as {
      tracks: Array<{
        clips: Array<{ curves: Array<{ property: string; channel: number; keys: unknown[] }> }>;
      }>;
    };
    asset.tracks[0]!.clips[0]!.curves.push({
      property: 'transform.t',
      channel: 2,
      keys: [{ tick: 30 * TPF, value: 1, interpolation: 'cubic' }],
    });
    mkdirSync(join(sketchRoot, 'timelines'), { recursive: true });
    writeFileSync(join(sketchRoot, 'timelines', 'tb8.timeline.json'), JSON.stringify(asset));
    await client.result<SceneApplyResult>('scene.apply', {
      ops: [{ op: 'add', entities: [cube, director] }],
      label: 'UX4 scene',
    });
    await client.result('commands.run', { id: 'panel.show', args: { id: 'timeline' } });
    const rowZ = editor.getByTestId('timeline-row-binding:Cube/prop:transform.t/ch:2');
    await expect(rowZ).toBeVisible({ timeout: 30_000 });
    const zKeys = async () => {
      const g = await client.result<TimelineGetResult>('timeline.get', { name: 'tb8' });
      if (g.status !== 'ok') return null;
      const c = (g.timeline as unknown as File).tracks[0]!.clips[0]!.curves as unknown as Array<{
        channel: number;
        keys: unknown[];
      }>;
      return c.find((x) => x.channel === 2)?.keys.length ?? null;
    };
    await expect.poll(zKeys).toBe(1);
    await client.result('commands.run', {
      id: 'timeline.removeFieldKey',
      args: {
        entity: 'tb8-cube',
        path: ['transform', 't'],
        director: { entity: 'tb8-director', component: 'dir' },
        frame: 30,
      },
    });
    await expect.poll(zKeys, { timeout: 30_000 }).toBe(0);
    await expect(rowZ).toBeVisible();
    await expect(
      editor.getByTestId('timeline-row-binding:Cube/prop:transform.t/ch:0'),
    ).toBeVisible();
    // K on the empty row keys the same curve
    await client.result('timeline.seek', { frame: 30 });
    await rowZ.click();
    await editor.keyboard.press('k');
    await expect.poll(zKeys, { timeout: 30_000 }).toBe(1);
  } finally {
    await app.close();
  }
});

// UX7 (H11): Shift while scrubbing the ruler snaps the playhead to the nearest key within a pixel
// radius; the frame readout and `timeline.state` land exactly on the key's frame.
test('timeline panel: Shift-drag on the ruler snaps the playhead to a key', async () => {
  test.setTimeout(180_000);
  const { app, client } = await launchApiApp();
  const { editor, sketchRoot } = app.hook;
  try {
    mkdirSync(join(sketchRoot, 'timelines'), { recursive: true });
    writeFileSync(join(sketchRoot, 'timelines', 'tb8.timeline.json'), tb8File());
    await client.result<SceneApplyResult>('scene.apply', {
      ops: [{ op: 'add', entities: [cube, director] }],
      label: 'UX7 scene',
    });
    await client.result('commands.run', { id: 'panel.show', args: { id: 'timeline' } });
    const ruler = editor.getByTestId('timeline-ruler');
    await expect(ruler).toBeVisible({ timeout: 30_000 });
    const state = () => client.result<ApiTimelineState>('timeline.state');
    const frame = async () => (await state()).frame;
    const b = (await ruler.boundingBox())!;
    const y = b.y + b.height / 2;
    const drag = async (x: number, shift: boolean) => {
      await editor.mouse.move(b.x + b.width * 0.1, y);
      await editor.mouse.down();
      if (shift) await editor.keyboard.down('Shift');
      await editor.mouse.move(x, y, { steps: 4 });
      await editor.mouse.up();
      if (shift) await editor.keyboard.up('Shift');
    };
    // calibrate x -> frame with plain drags (the ruler shows the whole 240 frames)
    await drag(b.x + b.width * 0.2, false);
    const fa = await frame();
    await drag(b.x + b.width * 0.5, false);
    await expect.poll(frame).toBeGreaterThan(fa);
    const fb = await frame();
    const xa = b.x + b.width * 0.2;
    const xb = b.x + b.width * 0.5;
    const pxPerFrame = (xb - xa) / (fb - fa);
    expect(pxPerFrame).toBeLessThan(6); // a frame is narrower than the snap radius
    // two frames short of the key at frame 60, with Shift: exactly frame 60
    await drag(xa + (58 - fa) * pxPerFrame, true);
    await expect.poll(frame, { timeout: 15_000 }).toBe(60);
  } finally {
    await app.close();
  }
});
