// TBR6 (decision 0031, B2-1..3): Record mode end to end.
//  - Edit Preview + Record: a Scene view gizmo drag on a timeline-driven entity keys the curve at
//    the playhead (the timeline document and the file on disk; no scene write), the Scene view
//    picture shows the new pose, and the key notice's Undo removes the key;
//  - Record off: the driven field is read-only in the Inspector and `scene.apply` on it answers
//    `timeline-driven`;
//  - an Inspector edit of an untracked property while recording creates the track + clip with one
//    key (U5 / U6);
//  - paused Play: a typed Inspector edit of a driven field keys at the playhead.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type { Entity } from '@render-riff/scene';
import { createTimelineAsset, serializeTimelineFile } from '@render-riff/timeline';
import type { TimelineAsset, TimelineTrack } from '@render-riff/timeline';
import type { SceneApplyResult, SceneGetResult } from '../src/shared/api/methods-document';
import type { ApiTimelineState, TimelineGetResult } from '../src/shared/api/methods-timeline';
import type { CaptureResult } from '../src/shared/api/methods-capture';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook'; // Window.__renderRiffStage3 typing
import type {} from '../src/renderer/src/scene-view/scene-tab-boot'; // Window.__renderRiffSceneTab
import { launchApiApp } from './api-client';
import { expect, test } from './fixtures';
import { decodePng, isRed, probe } from './png-probe';
import { rot, testEntity } from '../../../packages/scene/src/test-builders';
import { activateTab, play, stopPlay } from './ui';

const TPF = 400; // ticks per display frame (24000 ticks/s at 60 fps)
const FRAME = 30;
const TICK = FRAME * TPF;
const ID = 'tbr6-cube';

const cube: Entity = testEntity({
  id: ID,
  name: 'Cube',
  transform: { t: [0.5, 0, 0], r: rot(), s: [1, 1, 1] },
  role: 'mesh',
  sub: 'cube',
  data: { color: [1, 0, 0] },
});
const director = (timeline: string): Entity =>
  testEntity({
    id: `${timeline}-director`,
    name: 'Director',
    components: [
      { id: 'dir', type: 'timelineDirector', data: { timeline, playOnAwake: false, wrap: 'hold' } },
    ],
  });

// the cube's x: linear -1 -> 0.5 -> -1 at frames 0 / 60 / 120, so frame 30 shows -0.25
function recordFile(): string {
  const asset = createTimelineAsset(240 * TPF);
  const key = (frame: number, value: number) => ({
    tick: frame * TPF,
    value,
    interpolation: 'linear' as const,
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
            { property: 'transform.t', channel: 0, keys: [key(0, -1), key(60, 0.5), key(120, -1)] },
          ],
        },
      ],
    },
  ];
  return serializeTimelineFile(asset);
}
const SHOWN_X = -0.25;

type Curve = { property: string; channel: number; keys: Array<{ tick: number; value: number }> };
const propTracks = (a: TimelineAsset) =>
  a.tracks.filter((t): t is Extract<TimelineTrack, { kind: 'property' }> => t.kind === 'property');
const curvesOf = (a: TimelineAsset, property: string): Curve[] =>
  propTracks(a).flatMap((t) =>
    t.clips.flatMap((c) => c.curves.filter((cv) => cv.property === property) as Curve[]),
  );

async function setup(name: string, withScene = true) {
  const launched = await launchApiApp();
  const { client } = launched;
  const { editor, page: output, sketchRoot } = launched.app.hook;
  const file = join(sketchRoot, 'timelines', `${name}.timeline.json`);
  mkdirSync(join(sketchRoot, 'timelines'), { recursive: true });
  writeFileSync(file, recordFile());
  await expect
    .poll(
      async () =>
        (
          await client.result<{ timelines: Array<{ name: string; status: string }> }>(
            'timeline.list',
          )
        ).timelines.find((t) => t.name === name)?.status,
      { timeout: 30_000 },
    )
    .toBe('ok');
  await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
  await output.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
    timeout: 30_000,
  });
  const applied = withScene
    ? await client.result<SceneApplyResult>('scene.apply', {
        ops: [{ op: 'add', entities: [cube, director(name)] }],
        label: 'TBR6 scene',
      })
    : null;
  const state = (m: string, p?: object) => client.result<ApiTimelineState>(m, p);
  const live = (afterSeq?: number | null) =>
    client.result<SceneGetResult>('scene.get', {
      layer: 'live',
      ...(afterSeq == null ? {} : { afterSeq }),
    });
  const cubeX = (r: SceneGetResult) => r.scene.entities.find((e) => e.id === ID)!.transform.t[0]!;
  const asset = async () => {
    const g = await client.result<TimelineGetResult>('timeline.get', { name });
    if (g.status !== 'ok') throw new Error(`timeline ${name}: ${g.status}`);
    return g.timeline as TimelineAsset;
  };
  const onDisk = () => JSON.parse(readFileSync(file, 'utf8')) as TimelineAsset;
  if (applied) await live(applied.seq);
  return { ...launched, editor, output, file, state, live, cubeX, asset, onDisk };
}
type Ctx = Awaited<ReturnType<typeof setup>>;

async function selectCube(editor: Page) {
  await activateTab(editor, 'Hierarchy');
  await editor.getByTestId(`hierarchy-row-${ID}`).click();
}

async function showTimeline(c: Ctx) {
  await c.client.result('commands.run', { id: 'panel.show', args: { id: 'timeline' } });
  await expect.poll(async () => (await c.state('timeline.state')).previewing).toBe(true);
}

async function setRecord(c: Ctx, on: boolean) {
  await c.client.result('commands.run', { id: 'timeline.toggleRecord', args: { on } });
  await expect(c.editor.getByTestId('timeline-record')).toHaveAttribute(
    'aria-pressed',
    on ? 'true' : 'false',
  );
}

/** The playhead at `frame` and the live (output) cube x there. */
async function seekTo(c: Ctx, frame: number, x: number) {
  const s = await c.state('timeline.seek', { frame });
  await expect
    .poll(async () => c.cubeX(await c.live(s.seq)), { timeout: 30_000 })
    .toBeCloseTo(x, 3);
  return s;
}

test('timeline record: gizmo keys at the playhead (file + Scene view), Undo removes it; Record off refuses; an untracked prop makes a track', async () => {
  test.setTimeout(300_000);
  const c = await setup('tbr6');
  const { app, client, editor, output } = c;
  try {
    await selectCube(editor);
    await showTimeline(c);
    await activateTab(editor, 'Scene view');
    await expect
      .poll(() => output.evaluate(() => window.__renderRiffTest!.sceneTab!.stats().open), {
        timeout: 30_000,
      })
      .toBe(true);

    // ---- Record on, playhead at frame 30 (Edit Preview shows x = -0.25)
    await setRecord(c, true);
    await seekTo(c, FRAME, SHOWN_X);
    await expect(editor.getByTestId('scene-view-rec-badge')).toBeVisible();
    const authoredBefore = (await client.result<SceneGetResult>('scene.get', { layer: 'authored' }))
      .scene;
    expect((await c.asset()).tracks).toHaveLength(1);
    expect(curvesOf(await c.asset(), 'transform.t')[0]!.keys.map((k) => k.tick)).toEqual([
      0,
      60 * TPF,
      120 * TPF,
    ]);

    // the gizmo sits on the shown pose before the drag
    const gizmo = () => editor.evaluate(() => window.__renderRiffSceneTab!.gizmo());
    const clientPoint = (w: [number, number, number]) =>
      editor.evaluate((p) => window.__renderRiffSceneTab!.clientPoint(p), w);
    await expect.poll(async () => (await gizmo()).target).toBe(ID);
    await expect.poll(async () => (await gizmo()).handles?.x ?? null).not.toBeNull();
    const o0 = (await clientPoint([SHOWN_X, 0, 0]))!;
    const o1 = (await clientPoint([SHOWN_X + 1.5, 0, 0]))!;
    expect(o0).not.toBeNull();
    await expect
      .poll(
        async () => {
          const h = (await gizmo()).handles?.screen;
          return h ? Math.hypot(h.x - o0.x, h.y - o0.y) : Infinity;
        },
        { timeout: 10_000 },
      )
      .toBeLessThan(3);

    // ---- gizmo X arrow drag: +1.5 (approximately)
    const handle = (await gizmo()).handles!.x!;
    await editor.mouse.move(handle.x, handle.y);
    await expect.poll(async () => (await gizmo()).hover).toBe('x');
    await editor.mouse.down();
    const n = 12;
    const to = { x: handle.x + (o1.x - o0.x), y: handle.y + (o1.y - o0.y) };
    for (let i = 1; i <= n; i++)
      await editor.mouse.move(
        handle.x + ((to.x - handle.x) * i) / n,
        handle.y + ((to.y - handle.y) * i) / n,
      );
    await expect.poll(async () => (await gizmo()).active).toBe('x');
    await editor.mouse.up();

    // the key: at tick 30 * 400, only x (U4), in the document and, after the autosave, the file
    await expect
      .poll(async () => curvesOf(await c.asset(), 'transform.t')[0]!.keys.length, {
        timeout: 30_000,
      })
      .toBe(4);
    const keyed = (await c.asset()).tracks;
    expect(keyed).toHaveLength(1);
    const curves = curvesOf(await c.asset(), 'transform.t');
    expect(curves).toHaveLength(1);
    expect(curves[0]!.channel).toBe(0);
    const added = curves[0]!.keys.find((k) => k.tick === TICK);
    expect(added, JSON.stringify(curves[0]!.keys)).toBeDefined();
    expect(added!.value).toBeGreaterThan(0.5);
    expect(added!.value).toBeLessThan(2.5);
    const newX = added!.value;
    await expect
      .poll(() => curvesOf(c.onDisk(), 'transform.t')[0]!.keys.length, { timeout: 30_000 })
      .toBe(4);
    // D5: no scene write
    expect((await client.result<SceneGetResult>('scene.get', { layer: 'authored' })).scene).toEqual(
      authoredBefore,
    );

    // the Scene view picture shows the new pose (the cube at newX, nothing left at the old one)
    const scenePx = async (world: [number, number, number]) => {
      const pt = await output.evaluate(
        (w) => window.__renderRiffStage3!.project(w, 'scene'),
        world,
      );
      expect(pt).not.toBeNull();
      const cap = await client.result<CaptureResult>('capture', { target: 'scene' });
      return isRed(probe(decodePng(cap.path), pt!.u, pt!.v));
    };
    // a corner of the front face (the gizmo is drawn over the cube's centre)
    console.log(`[tbr6] keyed x ${newX}`);
    const newPoint: [number, number, number] = [newX - 0.4, -0.4, 0.5];
    const oldPoint: [number, number, number] = [SHOWN_X - 0.4, -0.4, 0.5];
    await expect.poll(() => scenePx(newPoint), { timeout: 30_000 }).toBe(true);
    await expect.poll(() => scenePx(oldPoint), { timeout: 30_000 }).toBe(false);

    // ---- the notice's Undo removes the key (and the picture goes back)
    await expect(editor.getByTestId('scene-view-key-notice')).toBeVisible();
    await editor.getByTestId('scene-view-key-undo').click();
    await expect
      .poll(async () => curvesOf(await c.asset(), 'transform.t')[0]!.keys.length, {
        timeout: 30_000,
      })
      .toBe(3);
    await expect
      .poll(() => curvesOf(c.onDisk(), 'transform.t')[0]!.keys.length, { timeout: 30_000 })
      .toBe(3);
    await expect.poll(() => scenePx(oldPoint), { timeout: 30_000 }).toBe(true);
    await expect(editor.getByTestId('scene-view-key-notice')).toHaveCount(0);

    // ---- an untracked property while recording: the Inspector creates track + clip with one key
    await activateTab(editor, 'Inspector');
    const sx = editor.getByTestId('inspector-transform-scale-x');
    await expect(sx).not.toBeDisabled();
    await sx.click();
    await editor.keyboard.press('ControlOrMeta+a');
    await editor.keyboard.type('2');
    await editor.keyboard.press('Enter');
    await expect.poll(async () => (await c.asset()).tracks.length, { timeout: 30_000 }).toBe(2);
    const made = curvesOf(await c.asset(), 'transform.s');
    expect(made).toHaveLength(1);
    expect(made[0]!.channel).toBe(0);
    expect(made[0]!.keys).toHaveLength(1);
    expect(made[0]!.keys[0]).toMatchObject({ tick: TICK, value: 2 });
    const newTrack = propTracks(await c.asset()).find((t) =>
      t.clips.some((cl) => cl.curves.some((cv) => cv.property === 'transform.s')),
    )!;
    expect(newTrack.clips).toHaveLength(1);
    await expect
      .poll(() => curvesOf(c.onDisk(), 'transform.s').length, { timeout: 30_000 })
      .toBe(1);
    // no scene write here either
    expect((await client.result<SceneGetResult>('scene.get', { layer: 'authored' })).scene).toEqual(
      authoredBefore,
    );

    // ---- Record off: the driven field is read-only, scene.apply refuses it
    await setRecord(c, false);
    await expect(editor.getByTestId('inspector-transform-position-x')).toBeDisabled();
    expect(
      await client.refused('scene.apply', {
        ops: [{ op: 'set', id: ID, path: ['transform', 't', 0], value: 3 }],
      }),
    ).toMatchObject({ code: 'invalid', refusal: 'timeline-driven' });
    // ... and with Record on again, the same field accepts an edit (it keys)
    await setRecord(c, true);
    await expect(editor.getByTestId('inspector-transform-position-x')).not.toBeDisabled();
  } finally {
    await app.close();
  }
});

test('timeline record: paused Play keys a typed Inspector edit at the playhead', async () => {
  test.setTimeout(240_000);
  const c = await setup('tbr6p');
  const { app, client, editor, output } = c;
  try {
    await selectCube(editor);
    await play(app.hook);
    await client.result('commands.run', { id: 'panel.show', args: { id: 'timeline' } });
    // the first Play frame that evaluated the timeline
    await expect
      .poll(
        async () => {
          const s = await c.state('timeline.state');
          return s.seq !== null ? s.director?.timeline : null;
        },
        { timeout: 30_000 },
      )
      .toBe('tbr6p');
    // a seek in Play pauses the clock at that frame
    const s = await c.state('timeline.seek', { frame: FRAME });
    await expect
      .poll(async () => c.cubeX(await c.live(s.seq)), { timeout: 30_000 })
      .toBeCloseTo(SHOWN_X, 3);
    expect((await c.state('timeline.state')).playing).toBe(false);

    await setRecord(c, true);
    await activateTab(editor, 'Inspector');
    const px = editor.getByTestId('inspector-transform-position-x');
    await expect(px).not.toBeDisabled();
    await px.click();
    await editor.keyboard.press('ControlOrMeta+a');
    await editor.keyboard.type('1.25');
    await editor.keyboard.press('Enter');
    await expect
      .poll(async () => curvesOf(await c.asset(), 'transform.t')[0]!.keys.length, {
        timeout: 30_000,
      })
      .toBe(4);
    const key = curvesOf(await c.asset(), 'transform.t')[0]!.keys.find((k) => k.tick === TICK);
    expect(key).toMatchObject({ tick: TICK, value: 1.25 });
    await expect
      .poll(() => curvesOf(c.onDisk(), 'transform.t')[0]!.keys.length, { timeout: 30_000 })
      .toBe(4);
    // the picture (the Play output) shows the key's value at the playhead
    const after = await c.state('timeline.seek', { frame: FRAME });
    await expect
      .poll(async () => c.cubeX(await c.live(after.seq)), { timeout: 30_000 })
      .toBeCloseTo(1.25, 3);
    void output;
    await stopPlay(app.hook);
  } finally {
    await app.close();
  }
});
