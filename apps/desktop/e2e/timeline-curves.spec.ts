// CE7 (decision 0033 §5): the Curves view end to end.
//  - the Dope / Curves toggle keeps the key selection; F / A frame the values;
//  - a handle drag gives `tangentMode: user` + `tangent` in the file, one undo step;
//  - the key menu (right-click in Curves and in Dope) and `commands.run` give the same file;
//  - Record / K work in Curves;
//  - Dope: one bar per Position (clip gestures only on that row), a tint press on a channel row
//    starts a marquee;
//  - perf (b): the output frame budget (TBR2 paired-window method, thresholds as timeline-keys.spec)
//    during a handle drag and a 500-key value drag; no curve-canvas draw in 10 s of Play.
import { mkdirSync, writeFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type { Entity } from '@render-riff/scene';
import { createTimelineAsset, serializeTimelineFile } from '@render-riff/timeline';
import type { TimelineAsset, TimelineKey, TimelineTrack } from '@render-riff/timeline';
import type { SceneApplyResult, SceneGetResult } from '../src/shared/api/methods-document';
import type { ApiTimelineState, TimelineGetResult } from '../src/shared/api/methods-timeline';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook'; // Window.__renderRiffStage3 typing
import {
  medianOf,
  intervalsOfTicks,
  OVER_FACTOR,
  TWO_VSYNC_FACTOR,
} from '../../../scripts/vsync.mjs';
import { launchApiApp } from './api-client';
import { expect, test } from './fixtures';
import { rot, testEntity } from '../../../packages/scene/src/test-builders';
import { toLayout } from './ui';

const TPF = 400; // ticks per display frame (24000 ticks/s at 60 fps)
const TRACK = 'cube-pos';
const CLIP = 'c1';
const ROW_X = 'timeline-row-binding:Cube/prop:transform.t/ch:0';
const ROW_Y = 'timeline-row-binding:Cube/prop:transform.t/ch:1';
const ROW_POS = 'timeline-row-binding:Cube/prop:transform.t';
const ROW_CUBE = 'timeline-row-binding:Cube';

const cube: Entity = testEntity({
  id: 'ce7-cube',
  name: 'Cube',
  transform: { t: [0.5, 0, 0], r: rot(), s: [1, 1, 1] },
  role: 'mesh',
  sub: 'cube',
  data: { color: [1, 0, 0] },
});
const director = (timeline: string, wrap: 'hold' | 'loop'): Entity =>
  testEntity({
    id: `${timeline}-director`,
    name: 'Director',
    components: [
      { id: 'dir', type: 'timelineDirector', data: { timeline, playOnAwake: false, wrap } },
    ],
  });

const key = (frame: number, value: number, interpolation: 'cubic' | 'linear' = 'cubic') =>
  ({ tick: frame * TPF, value, interpolation }) satisfies TimelineKey;

/** Position x / y / z, cubic keys at frames 0 / 60 / 120 (x: -1, 0.5, -1: a symmetric hump). */
function smallAsset(): TimelineAsset {
  const asset = createTimelineAsset(240 * TPF);
  asset.tracks = [
    {
      id: TRACK,
      kind: 'property',
      binding: 'Cube',
      clips: [
        {
          id: CLIP,
          start: 0,
          duration: asset.duration,
          curves: [
            {
              property: 'transform.t',
              channel: 0,
              keys: [key(0, -1), key(60, 0.5), key(120, -1)],
            },
            {
              property: 'transform.t',
              channel: 1,
              keys: [key(0, 0), key(60, 1), key(120, 0)],
            },
            {
              property: 'transform.t',
              channel: 2,
              keys: [key(0, 0), key(60, -0.5), key(120, 0)],
            },
          ],
        },
      ],
    } as TimelineTrack,
  ];
  return asset;
}

const BIG_FRAMES = 1500;
const BIG_KEYS = 84; // x 6 curves = 504 keys
/** Key k of a big curve sits at this frame: every 14 frames, a 200-frame gap after key 20. */
const bigFrame = (k: number) => k * 14 + (k > 20 ? 186 : 0);
/**
 * transform.t and transform.s, 3 channels each, 84 keys. All linear (no handles to cover the
 * keys) except x key 20, a flat `user` cubic key whose out handle is long (the 200-frame gap) for
 * the handle drag.
 */
function bigAsset(): TimelineAsset {
  const asset = createTimelineAsset(BIG_FRAMES * TPF);
  const curve = (property: string, channel: number) => ({
    property,
    channel,
    keys: Array.from({ length: BIG_KEYS }, (_, k): TimelineKey => {
      const value = Math.sin(k * 0.45 + channel + (property === 'transform.s' ? 1.3 : 0)) * 0.9;
      return property === 'transform.t' && channel === 0 && k === 20
        ? {
            tick: bigFrame(k) * TPF,
            value,
            interpolation: 'cubic',
            tangentMode: 'user',
            tangent: 0,
          }
        : key(bigFrame(k), value, 'linear');
    }),
  });
  asset.tracks = [
    {
      id: TRACK,
      kind: 'property',
      binding: 'Cube',
      clips: [
        {
          id: CLIP,
          start: 0,
          duration: asset.duration,
          curves: [0, 1, 2].flatMap((ch) => [curve('transform.t', ch), curve('transform.s', ch)]),
        },
      ],
    } as TimelineTrack,
  ];
  return asset;
}

type Clip = { id: string; start: number; duration: number; curves: Array<{ keys: TimelineKey[] }> };
const clipOf = (a: TimelineAsset): Clip =>
  (a.tracks[0] as unknown as { clips: Clip[] }).clips.find((c) => c.id === CLIP)!;
const keysOf = (a: TimelineAsset, curve: number): TimelineKey[] => clipOf(a).curves[curve]!.keys;
const keyRef = (curve: string, frame: number) => ({
  track: TRACK,
  clip: CLIP,
  curve,
  tick: frame * TPF,
});

async function setup(name: string, asset: TimelineAsset, wrap: 'hold' | 'loop' = 'hold') {
  const launched = await launchApiApp();
  const { client } = launched;
  const { editor, page: output, sketchRoot } = launched.app.hook;
  try {
    mkdirSync(join(sketchRoot, 'timelines'), { recursive: true });
    writeFileSync(
      join(sketchRoot, 'timelines', `${name}.timeline.json`),
      serializeTimelineFile(asset),
    );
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
    const applied = await client.result<SceneApplyResult>('scene.apply', {
      ops: [{ op: 'add', entities: [cube, director(name, wrap)] }],
      label: 'CE7 scene',
    });
    await client.result<SceneGetResult>('scene.get', { layer: 'live', afterSeq: applied.seq });
    await toLayout(editor, 'production');
    await client.result('commands.run', { id: 'panel.show', args: { id: 'timeline' } });
    await expect
      .poll(async () => (await client.result<ApiTimelineState>('timeline.state')).previewing)
      .toBe(true);
    const asset_ = async () => {
      const g = await client.result<TimelineGetResult>('timeline.get', { name });
      if (g.status !== 'ok') throw new Error(`timeline ${name}: ${g.status}`);
      return g.timeline as TimelineAsset;
    };
    return { ...launched, editor, output, name, asset: asset_ };
  } catch (e) {
    await launched.app.close();
    throw e;
  }
}
type Ctx = Awaited<ReturnType<typeof setup>>;

const lanes = (c: Ctx) => c.editor.getByTestId('timeline-lanes');
async function setMode(c: Ctx, mode: 'dope' | 'curves') {
  await c.editor.getByTestId('timeline-mode').locator(`[data-mode=${mode}]`).click();
  await expect(lanes(c)).toHaveAttribute('data-mode', mode);
}

/** Pixel mapping of the Curves canvas (the view state is on the element). */
type Scale = {
  x0: number;
  y0: number;
  w: number;
  h: number;
  originTick: number;
  pxPerTick: number;
  valueTop: number;
  pxPerValue: number;
};
async function scaleOf(c: Ctx): Promise<Scale> {
  const el = c.editor.getByTestId('timeline-curves');
  const box = (await el.boundingBox())!;
  const n = async (a: string) => Number(await el.getAttribute(a));
  return {
    x0: box.x,
    y0: box.y,
    w: box.width,
    h: box.height,
    originTick: await n('data-origin-tick'),
    pxPerTick: await n('data-px-per-tick'),
    valueTop: await n('data-value-top'),
    pxPerValue: await n('data-px-per-value'),
  };
}
const px = (s: Scale, tick: number) => s.x0 + (tick - s.originTick) * s.pxPerTick;
const py = (s: Scale, value: number) => s.y0 + (s.valueTop - value) * s.pxPerValue;

/** The out handle of a key whose out slope is 0 (curves-view D4: 48 px, half a near neighbour). */
function flatOutHandle(s: Scale, tick: number, value: number, nextTick: number) {
  const kx = px(s, tick);
  const near = (nextTick - tick) * s.pxPerTick;
  const len = near < 96 ? near / 2 : 48;
  return { x: kx + len, y: py(s, value) };
}

const undo = (c: Ctx) => c.client.result('commands.run', { id: 'timeline.undo' });

async function pickRow(c: Ctx, id: string) {
  await c.editor.getByTestId(id).click();
}

// ---- toggle, framing, handle drag, undo --------------------------------------------------------

test('timeline curves: toggle keeps the key selection; F / A frame; a handle drag gives user + tangent and one undo step', async () => {
  test.setTimeout(240_000);
  const c = await setup('ce7a', smallAsset());
  const { editor, client } = c;
  try {
    await expect(lanes(c)).toHaveAttribute('data-mode', 'dope');
    await pickRow(c, ROW_X);
    await setMode(c, 'curves');
    await expect(editor.getByTestId('timeline-curves')).toBeVisible();
    await expect(
      editor.getByTestId('timeline-curve-swatch-' + `${TRACK}/transform.t:0`),
    ).toBeVisible();

    // select the middle key of x with a click
    let s = await scaleOf(c);
    await editor.mouse.click(px(s, 60 * TPF), py(s, 0.5));
    await expect(editor.getByTestId('timeline-detail-tangent-mode')).toHaveAttribute(
      'data-value',
      'auto',
    );
    // the toggle keeps it (clips dropped, keys kept)
    await setMode(c, 'dope');
    await setMode(c, 'curves');
    await expect(editor.getByTestId('timeline-detail-tangent-mode')).toHaveAttribute(
      'data-value',
      'auto',
    );

    // A frames every shown curve, Alt + wheel zooms the values, F frames the selection
    await editor.keyboard.press('a');
    s = await scaleOf(c);
    const framedAll = s.pxPerValue;
    await editor.mouse.move(s.x0 + s.w / 2, s.y0 + s.h / 2);
    await editor.keyboard.down('Alt');
    await editor.mouse.wheel(0, -300);
    await editor.keyboard.up('Alt');
    await expect.poll(async () => (await scaleOf(c)).pxPerValue).not.toBeCloseTo(framedAll, 1);
    await editor.keyboard.press('a');
    await expect.poll(async () => (await scaleOf(c)).pxPerValue).toBeCloseTo(framedAll, 1);
    await editor.keyboard.press('f');
    await expect.poll(async () => (await scaleOf(c)).pxPerValue).not.toBeCloseTo(framedAll, 1);
    await editor.keyboard.press('a');
    await expect.poll(async () => (await scaleOf(c)).pxPerValue).toBeCloseTo(framedAll, 1);

    // handle drag: the out handle of the (auto, slope 0) middle key, up 40 px
    s = await scaleOf(c);
    const before = await c.asset();
    const h = flatOutHandle(s, 60 * TPF, 0.5, 120 * TPF);
    await editor.mouse.move(h.x, h.y);
    await editor.mouse.down();
    await editor.mouse.move(h.x + 6, h.y - 20, { steps: 4 });
    await editor.mouse.move(h.x + 6, h.y - 40, { steps: 4 });
    await editor.mouse.up();
    await expect.poll(async () => keysOf(await c.asset(), 0)[1]!.tangentMode).toBe('user');
    const dragged = keysOf(await c.asset(), 0)[1]!;
    expect(dragged.tangent).toBeGreaterThan(0);
    expect(keysOf(await c.asset(), 0)[1]!.tick).toBe(60 * TPF);
    expect(keysOf(await c.asset(), 0)[1]!.value).toBe(0.5);
    await expect(editor.getByTestId('timeline-detail-tangent-mode')).toHaveAttribute(
      'data-value',
      'user',
    );
    // one undo step restores the file exactly
    await editor.keyboard.press('ControlOrMeta+z');
    await expect.poll(async () => keysOf(await c.asset(), 0)[1]!.tangentMode).toBeUndefined();
    expect(await c.asset()).toEqual(before);

    // command parity of the view commands: toggleCurves through commands.run flips the view
    await client.result('commands.run', { id: 'timeline.toggleCurves' });
    await expect(lanes(c)).toHaveAttribute('data-mode', 'dope');
    await client.result('commands.run', { id: 'timeline.toggleCurves' });
    await expect(lanes(c)).toHaveAttribute('data-mode', 'curves');
  } finally {
    await c.app.close();
  }
});

// ---- the key menu (Curves + Dope) and command parity ------------------------------------------

test('timeline curves: the key menu (right-click in Curves and in Dope) gives the same file as commands.run', async () => {
  test.setTimeout(240_000);
  const c = await setup('ce7b', smallAsset());
  const { editor, client } = c;
  try {
    const base = await c.asset();
    const rightClick = (x: number, y: number) => editor.mouse.click(x, y, { button: 'right' });
    const run = (id: string, args: object) => client.result('commands.run', { id, args });

    // Curves: flat on the middle key of x
    await pickRow(c, ROW_X);
    await setMode(c, 'curves');
    let s = await scaleOf(c);
    await rightClick(px(s, 60 * TPF), py(s, 0.5));
    await expect(editor.getByTestId('timeline-key-menu')).toBeVisible();
    await editor.getByTestId('timeline-key-menu-flat').click();
    await expect.poll(async () => keysOf(await c.asset(), 0)[1]!.tangentMode).toBe('user');
    const viaMenuFlat = await c.asset();
    expect(keysOf(viaMenuFlat, 0)[1]!.tangent).toBe(0);
    await undo(c);
    await expect.poll(async () => await c.asset()).toEqual(base);
    await run('timeline.setTangentMode', { mode: 'flat', keys: [keyRef('transform.t:0', 60)] });
    await expect.poll(async () => await c.asset()).toEqual(viaMenuFlat);
    await undo(c);
    await expect.poll(async () => await c.asset()).toEqual(base);

    // Curves: linear through the menu = setInterpolation
    s = await scaleOf(c);
    await rightClick(px(s, 60 * TPF), py(s, 0.5));
    await editor.getByTestId('timeline-key-menu-linear').click();
    await expect.poll(async () => keysOf(await c.asset(), 0)[1]!.interpolation).toBe('linear');
    const viaMenuLinear = await c.asset();
    await undo(c);
    await expect.poll(async () => await c.asset()).toEqual(base);
    await run('timeline.setInterpolation', {
      interpolation: 'linear',
      keys: [keyRef('transform.t:0', 60)],
    });
    await expect.poll(async () => await c.asset()).toEqual(viaMenuLinear);
    await undo(c);
    await expect.poll(async () => await c.asset()).toEqual(base);

    // Dope: right-click on a key of the x channel row (the hit path CE5c could not test in jsdom)
    await setMode(c, 'curves'); // time scale is shared: read it here, then go back to Dope
    s = await scaleOf(c);
    await setMode(c, 'dope');
    const laneBox = (await lanes(c).boundingBox())!;
    const rowBox = (await editor.getByTestId(ROW_X).boundingBox())!;
    const dopeX = laneBox.x + (60 * TPF - s.originTick) * s.pxPerTick;
    const dopeY = rowBox.y + rowBox.height / 2;
    await rightClick(dopeX, dopeY);
    await expect(editor.getByTestId('timeline-key-menu')).toBeVisible();
    await editor.getByTestId('timeline-key-menu-constant').click();
    await expect.poll(async () => keysOf(await c.asset(), 0)[1]!.interpolation).toBe('constant');
    const viaDope = await c.asset();
    await undo(c);
    await expect.poll(async () => await c.asset()).toEqual(base);
    await run('timeline.setInterpolation', {
      interpolation: 'constant',
      keys: [keyRef('transform.t:0', 60)],
    });
    await expect.poll(async () => await c.asset()).toEqual(viaDope);
  } finally {
    await c.app.close();
  }
});

test('timeline curves: UX3 double-click in Curves and right-click "Add key here" (Curves and Dope) add one shape-kept key each, one undo step', async () => {
  test.setTimeout(240_000);
  const c = await setup('ux3k', smallAsset());
  const { editor } = c;
  try {
    const base = await c.asset();
    const frames = async () => keysOf(await c.asset(), 0).map((k) => Math.round(k.tick / TPF));
    const near = (list: number[], f: number) => list.some((x) => Math.abs(x - f) <= 1);

    // Curves: double-click on empty space with one curve shown keys that curve at that frame
    await pickRow(c, ROW_X);
    await setMode(c, 'curves');
    let s = await scaleOf(c);
    await editor.mouse.dblclick(px(s, 30 * TPF), s.y0 + s.h * 0.1);
    await expect.poll(async () => near(await frames(), 30)).toBe(true);
    expect(await frames()).toHaveLength(4);
    await undo(c);
    await expect.poll(async () => await c.asset()).toEqual(base);

    // Curves: right-click on empty space -> Add key here (no Paste)
    s = await scaleOf(c);
    await editor.mouse.click(px(s, 90 * TPF), s.y0 + s.h * 0.1, { button: 'right' });
    await expect(editor.getByTestId('timeline-keypoint-menu')).toBeVisible();
    await expect(editor.getByTestId('timeline-keypoint-menu').getByRole('menuitem')).toHaveCount(1);
    await editor.getByTestId('timeline-keypoint-menu-add').click();
    await expect.poll(async () => near(await frames(), 90)).toBe(true);
    expect(await frames()).toHaveLength(4);
    await undo(c);
    await expect.poll(async () => await c.asset()).toEqual(base);

    // Dope: right-click on the x channel row's lane, away from its keys
    await setMode(c, 'curves');
    s = await scaleOf(c);
    await setMode(c, 'dope');
    const laneBox = (await lanes(c).boundingBox())!;
    const rowBox = (await editor.getByTestId(ROW_X).boundingBox())!;
    const x = laneBox.x + (100 * TPF - s.originTick) * s.pxPerTick;
    await editor.mouse.click(x, rowBox.y + rowBox.height / 2, { button: 'right' });
    await expect(editor.getByTestId('timeline-keypoint-menu')).toBeVisible();
    await editor.getByTestId('timeline-keypoint-menu-add').click();
    await expect.poll(async () => near(await frames(), 100)).toBe(true);
    expect(await frames()).toHaveLength(4);

    // the key menu of an existing key has Delete key
    const kx = laneBox.x + (60 * TPF - s.originTick) * s.pxPerTick;
    await editor.mouse.click(kx, rowBox.y + rowBox.height / 2, { button: 'right' });
    await expect(editor.getByTestId('timeline-key-menu-delete')).toBeVisible();
    await editor.getByTestId('timeline-key-menu-delete').click();
    await expect.poll(async () => (await frames()).includes(60)).toBe(false);
  } finally {
    await c.app.close();
  }
});

// UX5: with several curves shown and no selection, empty space takes the curve nearest to the pointer.
test('timeline curves: UX5 double-click near the second of two curves keys that curve', async () => {
  test.setTimeout(240_000);
  const c = await setup('ux5k', smallAsset());
  const { editor } = c;
  try {
    const frames = async (ch: number) =>
      keysOf(await c.asset(), ch).map((k) => Math.round(k.tick / TPF));
    await pickRow(c, ROW_POS);
    await setMode(c, 'curves');
    // the Position row shows x / y / z; at frame 90 y is ~0.5 while x and z are negative
    const s = await scaleOf(c);
    await editor.mouse.dblclick(px(s, 90 * TPF), py(s, 0.6));
    await expect.poll(async () => (await frames(1)).some((f) => Math.abs(f - 90) <= 1)).toBe(true);
    expect(await frames(0)).toHaveLength(3);
    expect(await frames(2)).toHaveLength(3);
  } finally {
    await c.app.close();
  }
});

// ---- Record / K in Curves -----------------------------------------------------------------------

test('timeline curves: K and Record keep working in the Curves view', async () => {
  test.setTimeout(240_000);
  const c = await setup('ce7c', smallAsset());
  const { editor, client } = c;
  try {
    await pickRow(c, ROW_X);
    await setMode(c, 'curves');
    await client.result('timeline.seek', { frame: 90 });
    await expect
      .poll(async () => (await client.result<ApiTimelineState>('timeline.state')).frame)
      .toBe(90);
    await editor.getByTestId(ROW_X).click(); // the focus into the panel, row picked
    await editor.keyboard.press('k');
    await expect.poll(async () => keysOf(await c.asset(), 0).length).toBe(4);
    expect(keysOf(await c.asset(), 0).map((k) => k.tick)).toEqual(
      [0, 60, 90, 120].map((f) => f * TPF),
    );
    // U4: the inserted key keeps the curve shape (user + a slope)
    expect(keysOf(await c.asset(), 0)[2]!.value).toBeCloseTo(-0.25, 3); // on the curve (shape kept)
    await expect(editor.getByTestId('timeline-curves')).toBeVisible();

    // Record on: the Curves view stays and a keyField command still keys
    await client.result('commands.run', { id: 'timeline.toggleRecord', args: { on: true } });
    await expect(editor.getByTestId('timeline-record')).toHaveAttribute('aria-pressed', 'true');
    await expect(lanes(c)).toHaveAttribute('data-mode', 'curves');
    await client.result('timeline.seek', { frame: 30 });
    await expect
      .poll(async () => (await client.result<ApiTimelineState>('timeline.state')).frame)
      .toBe(30);
    await client.result('commands.run', {
      id: 'timeline.keyField',
      args: {
        entity: cube.id,
        path: ['transform', 't'],
        director: { entity: 'ce7c-director', component: 'dir' },
        frame: 30,
      },
    });
    await expect
      .poll(async () => keysOf(await c.asset(), 0).some((k) => k.tick === 30 * TPF))
      .toBe(true);
    await expect(lanes(c)).toHaveAttribute('data-mode', 'curves');
    await client.result('commands.run', { id: 'timeline.toggleRecord', args: { on: false } });
  } finally {
    await c.app.close();
  }
});

// ---- Dope: one bar per Position, tint marquee ---------------------------------------------------

test('timeline curves: Dope has one clip bar per Position (clip gestures on that row only) and a channel-row tint press starts a marquee', async () => {
  test.setTimeout(240_000);
  const c = await setup('ce7d', smallAsset());
  const { editor } = c;
  try {
    await setMode(c, 'curves');
    const s = await scaleOf(c);
    await setMode(c, 'dope');
    const lane = (await lanes(c).boundingBox())!;
    const X = (frame: number) => lane.x + (frame * TPF - s.originTick) * s.pxPerTick;
    const mid = async (id: string) => {
      const b = (await editor.getByTestId(id).boundingBox())!;
      return b.y + b.height / 2;
    };
    const base = await c.asset();

    // a press + drag on a channel row's tint (between keys) starts a marquee, the clip stays
    const yx = await mid(ROW_X);
    const yy = await mid(ROW_Y);
    await editor.mouse.move(X(30), yx - 8);
    await editor.mouse.down();
    await editor.mouse.move(X(60), (yx + yy) / 2, { steps: 4 });
    await editor.mouse.move(X(90), yy + 30, { steps: 4 });
    await expect(editor.getByTestId('timeline-marquee')).toBeVisible();
    // RC1 (review H1): the box covers exactly the press-to-pointer rectangle (the detail bar
    // appearing with the first caught key does not move the lanes), so from the x row to the z
    // row it holds the middle key of each channel
    const zRow = (await editor.getByTestId(ROW_X.replace(/0$/, '2')).boundingBox())!;
    expect(yy + 30).toBeGreaterThan(zRow.y);
    expect(yy + 30).toBeLessThan(zRow.y + zRow.height);
    await expect(editor.getByTestId('timeline-detail')).toContainText('3 keys');
    const box = (await editor.getByTestId('timeline-marquee').boundingBox())!;
    expect(Math.abs(box.y - (yx - 8))).toBeLessThanOrEqual(1);
    expect(Math.abs(box.y + box.height - (yy + 30))).toBeLessThanOrEqual(1);
    expect(Math.abs(box.x - X(30))).toBeLessThanOrEqual(1);
    expect(Math.abs(box.x + box.width - X(90))).toBeLessThanOrEqual(1);
    await editor.mouse.up();
    await expect(editor.getByTestId('timeline-marquee')).toHaveCount(0);
    expect(await c.asset()).toEqual(base);
    // the marquee selected keys of the channel rows: T opens the key menu for the selection
    await editor.keyboard.press('t');
    await expect(editor.getByTestId('timeline-key-menu')).toBeVisible();
    await editor.getByTestId('timeline-key-menu-flat').click();
    // the three keys of the channel rows took `flat`; the clip itself did not move
    await expect
      .poll(async () => {
        const a = await c.asset();
        return [0, 1, 2].filter((ci) => keysOf(a, ci)[1]!.tangentMode === 'user').length;
      })
      .toBe(3);
    expect(clipOf(await c.asset()).start).toBe(0);
    await undo(c);
    await expect.poll(async () => await c.asset()).toEqual(base);

    // a press + drag on the Position row (the one bar) moves the clip, as one undo step
    const yp = await mid(ROW_POS);
    await editor.mouse.move(X(40), yp);
    await editor.mouse.down();
    await editor.mouse.move(X(70), yp, { steps: 6 });
    await editor.mouse.up();
    await expect.poll(async () => clipOf(await c.asset()).start).toBeGreaterThan(0);
    await undo(c);
    await expect.poll(async () => await c.asset()).toEqual(base);
  } finally {
    await c.app.close();
  }
});

// ---- perf (b): the output frame budget during Curves drags (0033 §5-5) --------------------------

const WINDOW_MS = 8000;
type Measure = { ivs: number[]; vsync: number; p95: number; max: number; over: number[] };
function measure(ticks: Parameters<typeof intervalsOfTicks>[0]): Measure {
  const ivs = intervalsOfTicks(ticks).map((x: { ms: number }) => x.ms);
  const sorted = [...ivs].sort((a, b) => a - b);
  const vsync = medianOf(ivs);
  return {
    ivs,
    vsync,
    p95: sorted[Math.floor(sorted.length * 0.95)]!,
    max: sorted.at(-1)!,
    over: ivs.filter((x) => x > OVER_FACTOR * vsync),
  };
}
const describe = (m: Measure) =>
  `frames ${m.ivs.length}, vsync ${m.vsync.toFixed(1)} ms, p95 ${m.p95.toFixed(1)} ms, max ${m.max.toFixed(1)} ms, over 2.5 vsync ${m.over.length}`;
// same thresholds / pair rule as the TBR2 test in timeline.spec.ts and timeline-keys.spec.ts
const withinBudget = (m: Measure) =>
  m.p95 <= TWO_VSYNC_FACTOR * m.vsync && m.over.length <= Math.ceil(m.ivs.length * 0.01);
const pairPasses = (ctl: Measure, t: Measure) =>
  withinBudget(t) ||
  (!withinBudget(ctl) &&
    t.p95 <= 1.25 * ctl.p95 &&
    t.over.length <= ctl.over.length + Math.ceil(t.ivs.length * 0.01));

const outputWindow = (c: Ctx) =>
  c.output.evaluate((ms) => window.__renderRiffTest!.timing.ticks(ms), WINDOW_MS);

/** Big timeline in Edit Preview playback, Curves shown with all 504 keys selected (box select). */
async function startBigCurves() {
  const c = await setup('ce7e', bigAsset(), 'loop');
  const { editor, client } = c;
  try {
    await client.result('timeline.preview', { on: true });
    await pickRow(c, ROW_CUBE);
    await setMode(c, 'curves');
    await client.result('commands.run', { id: 'timeline.frameAllCurves' });
    await client.result('timeline.play');
    const s = await scaleOf(c);
    // box from the bottom-right corner over the whole canvas
    await editor.mouse.move(s.x0 + s.w - 3, s.y0 + s.h - 3);
    await editor.mouse.down();
    await editor.mouse.move(s.x0 + 3, s.y0 + 3, { steps: 8 });
    await editor.mouse.up();
    // the detail row appeared and shrank the canvas: frame the curves again
    await client.result('commands.run', { id: 'timeline.frameAllCurves' });
    return c;
  } catch (e) {
    await c.app.close();
    throw e;
  }
}

/** Mouse drives `fn(i)` as fast as it goes for WINDOW_MS (one position per call). */
async function driveWindow(editor: Page, fn: (i: number) => [number, number]) {
  const t0 = Date.now();
  let i = 0;
  while (Date.now() - t0 < WINDOW_MS) {
    const [x, y] = fn(i++);
    await editor.mouse.move(x, y);
  }
  return i;
}

async function pairedBudget(
  c: Ctx,
  tag: string,
  start: () => Promise<[number, number]>,
  move: (i: number, at: [number, number]) => [number, number],
) {
  const pairs: { control: Measure; treated: Measure; moves: number }[] = [];
  for (let pair = 0; pair < 3; pair++) {
    const control = measure(await outputWindow(c));
    const at = await start();
    await c.editor.mouse.move(at[0], at[1]);
    await c.editor.mouse.down();
    const outP = outputWindow(c);
    const moves = await driveWindow(c.editor, (i) => move(i, at));
    const readout = await c.editor.getByTestId('timeline-curves').getAttribute('data-readout');
    const treated = measure(await outP);
    console.log(
      `[ce7 ${tag}] readout ${readout}; problem ${(await c.editor.getByTestId('timeline-problem').count()) ? await c.editor.getByTestId('timeline-problem').innerText() : '-'}; at ${at}`,
    );
    await c.editor.mouse.up();
    console.log(
      `[ce7 ${tag}] pair ${pair + 1} control [${describe(control)}]; drag (${moves} moves) [${describe(treated)}]`,
    );
    expect(control.ivs.length).toBeGreaterThan(200);
    expect(treated.ivs.length).toBeGreaterThan(200);
    pairs.push({ control, treated, moves });
    if (pairPasses(control, treated)) break;
  }
  expect(
    pairs.some((x) => pairPasses(x.control, x.treated)),
    `${tag}: no pair inside the budget (load average ${loadavg()
      .map((x) => x.toFixed(1))
      .join(' ')}): ${pairs
      .map((x, i) => `#${i + 1} control [${describe(x.control)}] drag [${describe(x.treated)}]`)
      .join('; ')}`,
  ).toBe(true);
  expect(pairs.at(-1)!.moves).toBeGreaterThan(50);
}

test('timeline curves: the output frame budget holds during a 500-key value drag and a handle drag', async () => {
  test.setTimeout(420_000);
  const c = await startBigCurves();
  try {
    const keyAt = async (frame: number, value: number): Promise<[number, number]> => {
      const s = await scaleOf(c);
      return [px(s, frame * TPF), py(s, value)];
    };
    const value = (curve: number, k: number) => keysOf(bigNow, curve)[k]!.value as number;
    let bigNow = await c.asset();
    const nSelected = BIG_KEYS * 6;
    expect(nSelected).toBe(504);
    // 500-key value drag: press a selected key (x channel, key 10), move up / down
    await pairedBudget(
      c,
      'value drag',
      async () => {
        bigNow = await c.asset();
        return keyAt(bigFrame(10), value(0, 10));
      },
      (i, at) => [at[0], at[1] + Math.sin(i / 12) * 40],
    );
    // the drag moved many keys (one drag = one undo step; the file changed on > 400 keys)
    const moved = await c.asset();
    const changed = [0, 1, 2, 3, 4, 5].reduce(
      (n, ci) =>
        n +
        keysOf(moved, ci).filter((k, i) => k.value !== (keysOf(bigAsset(), ci)[i]!.value as number))
          .length,
      0,
    );
    expect(changed).toBeGreaterThan(400);

    // handle drag: key 20 of x is `user` with slope 0 (the fixture): its out handle is flat
    await pairedBudget(
      c,
      'handle drag',
      async () => {
        const s = await scaleOf(c);
        const keys = keysOf(await c.asset(), 0);
        const k = keys[20]!;
        await c.editor.mouse.click(px(s, k.tick), py(s, k.value as number)); // select only that key
        const h = flatOutHandle(s, k.tick, k.value as number, keys[21]!.tick);
        return [h.x, h.y];
      },
      (i, at) => [at[0] + 4, at[1] + Math.sin(i / 12) * 25],
    );
  } finally {
    await c.app.close();
  }
});

test('timeline curves: no curve-canvas draw in 10 s of Play without edits', async () => {
  test.setTimeout(240_000);
  const c = await startBigCurves();
  try {
    await c.editor.getByTestId('timeline-ruler').click({ position: { x: 5, y: 5 } }); // deselect nothing; settle
    await c.client.result('timeline.play');
    await expect
      .poll(async () => (await c.client.result<ApiTimelineState>('timeline.state')).playing)
      .toBe(true);
    await c.editor.evaluate(() => {
      const w = window as unknown as { __ce7Draws: number };
      w.__ce7Draws = 0;
      const proto = CanvasRenderingContext2D.prototype;
      for (const name of [
        'clearRect',
        'fillRect',
        'stroke',
        'fill',
        'fillText',
        'drawImage',
      ] as const) {
        const orig = proto[name] as (...a: unknown[]) => void;
        (proto as unknown as Record<string, unknown>)[name] = function (
          this: CanvasRenderingContext2D,
          ...a: unknown[]
        ) {
          if (this.canvas.closest('[data-testid=timeline-curves]')) w.__ce7Draws++;
          return orig.apply(this, a);
        };
      }
    });
    const f0 = (await c.client.result<ApiTimelineState>('timeline.state')).frame;
    await c.editor.waitForTimeout(10_000);
    const f1 = (await c.client.result<ApiTimelineState>('timeline.state')).frame;
    expect(f1).not.toBe(f0); // it played
    expect(
      await c.editor.evaluate(() => (window as unknown as { __ce7Draws: number }).__ce7Draws),
    ).toBe(0);
  } finally {
    await c.app.close();
  }
});
