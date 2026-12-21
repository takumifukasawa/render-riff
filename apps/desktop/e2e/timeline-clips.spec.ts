// CL2 / CL3 (decision 0035): the clip commands end to end.
//  - the Timeline panel focused on a track row: Mod+Shift+D splits the clip at the playhead (the
//    file has two clips), Mod+Z with the focus in the panel undoes just that;
//  - `commands.run timeline.splitClip` answers {ok, clipId} and a refusal answers {ok: false, reason};
//  - CL3: the clip menu (right-click on a clip bar: split, delete), the clip bar's tooltip, and a
//    double-click in a gap adds a clip there. Every read is polled (TK1, docs/tech-debt.md).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Entity } from '@render-riff/scene';
import { createTimelineAsset, serializeTimelineFile } from '@render-riff/timeline';
import type { TimelineAsset, TimelineTrack } from '@render-riff/timeline';
import type { SceneApplyResult, SceneGetResult } from '../src/shared/api/methods-document';
import type { ApiTimelineState, TimelineGetResult } from '../src/shared/api/methods-timeline';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook'; // Window.__renderRiffStage3 typing
import { launchApiApp } from './api-client';
import { expect, test } from './fixtures';
import { rot, testEntity } from '../../../packages/scene/src/test-builders';
import { toLayout } from './ui';

const TPF = 400; // ticks per display frame (24000 ticks/s at 60 fps)
const NAME = 'cl2';
const TRACK = 'cube-pos';
const ROW_X = 'timeline-row-binding:Cube/prop:transform.t/ch:0';
// the property row holds the clip bar while its channels are shown (a channel row only its keys)
const ROW_BAR = 'timeline-row-binding:Cube/prop:transform.t';

const cube: Entity = testEntity({
  id: 'cl2-cube',
  name: 'Cube',
  transform: { t: [0.5, 0, 0], r: rot(), s: [1, 1, 1] },
  role: 'mesh',
  sub: 'cube',
  data: { color: [1, 0, 0] },
});
const director: Entity = testEntity({
  id: 'cl2-director',
  name: 'Director',
  components: [
    {
      id: 'dir',
      type: 'timelineDirector',
      data: { timeline: NAME, playOnAwake: false, wrap: 'hold' },
    },
  ],
});

function asset(): TimelineAsset {
  const a = createTimelineAsset(240 * TPF);
  a.tracks = [
    {
      id: TRACK,
      kind: 'property',
      binding: 'Cube',
      clips: [
        {
          id: 'c1',
          start: 0,
          duration: a.duration,
          curves: [
            {
              property: 'transform.t',
              channel: 0,
              keys: [
                { tick: 0, value: -1, interpolation: 'linear' },
                { tick: 120 * TPF, value: 1, interpolation: 'linear' },
              ],
            },
          ],
        },
      ],
    } as TimelineTrack,
  ];
  return a;
}

type Clip = {
  id: string;
  start: number;
  duration: number;
  easeIn?: { ticks: number };
  easeOut?: { ticks: number };
};
const clipsOf = (a: TimelineAsset): Clip[] => (a.tracks[0] as unknown as { clips: Clip[] }).clips;

test('timeline clips: Mod+Shift+D splits at the playhead, Mod+Z undoes it; the API answers ok / refusal', async () => {
  test.setTimeout(240_000);
  const launched = await launchApiApp();
  const { client } = launched;
  const { editor, page: output, sketchRoot } = launched.app.hook;
  try {
    mkdirSync(join(sketchRoot, 'timelines'), { recursive: true });
    writeFileSync(
      join(sketchRoot, 'timelines', `${NAME}.timeline.json`),
      serializeTimelineFile(asset()),
    );
    await expect
      .poll(
        async () =>
          (
            await client.result<{ timelines: Array<{ name: string; status: string }> }>(
              'timeline.list',
            )
          ).timelines.find((t) => t.name === NAME)?.status,
        { timeout: 30_000 },
      )
      .toBe('ok');
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await output.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    const applied = await client.result<SceneApplyResult>('scene.apply', {
      ops: [{ op: 'add', entities: [cube, director] }],
      label: 'CL2 scene',
    });
    await client.result<SceneGetResult>('scene.get', { layer: 'live', afterSeq: applied.seq });
    await toLayout(editor, 'production');
    await client.result('commands.run', { id: 'panel.show', args: { id: 'timeline' } });
    await expect
      .poll(async () => (await client.result<ApiTimelineState>('timeline.state')).previewing)
      .toBe(true);
    const clips = async () => {
      const g = await client.result<TimelineGetResult>('timeline.get', { name: NAME });
      if (g.status !== 'ok') throw new Error(`timeline ${NAME}: ${g.status}`);
      return clipsOf(g.timeline as TimelineAsset);
    };

    // keyboard: pick the track row (the focus goes into the panel), seek, split
    await editor.getByTestId(ROW_X).click();
    await client.result('timeline.seek', { frame: 60 });
    await expect
      .poll(async () => (await client.result<ApiTimelineState>('timeline.state')).frame)
      .toBe(60);
    // the panel's playhead may trail the seek by a moment: a press on a stale playhead (frame 0, a
    // clip edge) is a harmless refusal, and a second press after the split is one too
    await expect
      .poll(async () => {
        if ((await clips()).length < 2) await editor.keyboard.press('ControlOrMeta+Shift+d');
        return (await clips()).length;
      })
      .toBe(2);
    expect((await clips()).map((c) => [c.start, c.duration])).toEqual([
      [0, 60 * TPF],
      [60 * TPF, 180 * TPF],
    ]);
    // the Timeline's own undo (the focus is in the panel): just the split
    await editor.keyboard.press('ControlOrMeta+z');
    await expect.poll(async () => (await clips()).length).toBe(1);

    // API: split with {track, clip, tick}; a refusal is an answer, not an error
    const ok = await client.result<{ result: { ok: boolean; clipId: string; track: string } }>(
      'commands.run',
      {
        id: 'timeline.splitClip',
        args: { track: TRACK, clip: 'c1', tick: 30 * TPF },
      },
    );
    expect(ok.result).toMatchObject({ ok: true, track: TRACK });
    await expect.poll(async () => (await clips()).length).toBe(2);
    const refused = await client.result<{
      result: { ok: boolean; reason: string; message: string };
    }>('commands.run', { id: 'timeline.splitClip', args: { track: TRACK, clip: 'c1', tick: 0 } });
    expect(refused.result).toMatchObject({ ok: false, reason: 'at-edge' });
    expect((await clips()).length).toBe(2);

    // CL3: the clip menu. Clips now: [0, 30f) and [30f, 240f). Seek to frame 60, right-click the
    // second clip's bar a little right of the playhead: Split at playhead.
    const playheadX = async () => {
      const b = await editor.getByTestId('timeline-playhead').boundingBox();
      return b ? b.x + b.width / 2 : NaN;
    };
    const seek = async (frame: number) => {
      await client.result('timeline.seek', { frame });
      await expect
        .poll(async () => (await client.result<ApiTimelineState>('timeline.state')).frame)
        .toBe(frame);
    };
    await seek(60);
    await expect.poll(playheadX).not.toBeNaN();
    const x60 = await playheadX();
    await seek(120);
    await expect.poll(async () => (await playheadX()) > x60).toBe(true);
    const pxPerFrame = ((await playheadX()) - x60) / 60;
    expect(pxPerFrame).toBeGreaterThan(0);
    await seek(60);
    await expect.poll(async () => Math.abs((await playheadX()) - x60) < 1).toBe(true);
    const rowBox = await editor.getByTestId(ROW_BAR).boundingBox();
    if (!rowBox) throw new Error('track row not laid out');
    const rowY = rowBox.y + rowBox.height / 2;

    // the bar's tooltip names the shortcuts
    await editor.mouse.move(x60 + 20, rowY);
    await expect
      .poll(async () => editor.getByTestId('timeline-clip-hover').getAttribute('data-tip'))
      .toContain('Right-click for clip actions');
    await expect
      .poll(async () => editor.getByTestId('timeline-clip-hover').getAttribute('data-tip'))
      .toMatch(/Split .*D/);

    await editor.mouse.click(x60 + 20, rowY, { button: 'right' });
    await expect(editor.getByTestId('timeline-clip-menu')).toBeVisible();
    await expect(editor.getByTestId('timeline-clip-menu-split')).toBeEnabled();
    await editor.getByTestId('timeline-clip-menu-split').click();
    await expect.poll(async () => (await clips()).length).toBe(3);
    expect((await clips()).map((c) => [c.start, c.duration])).toEqual([
      [0, 30 * TPF],
      [30 * TPF, 30 * TPF],
      [60 * TPF, 180 * TPF],
    ]);

    // Delete (from the menu) the last clip: the gap [60f, 240f) opens
    await editor.mouse.click(x60 + 20, rowY, { button: 'right' });
    await expect(editor.getByTestId('timeline-clip-menu')).toBeVisible();
    await editor.getByTestId('timeline-clip-menu-delete').click();
    await expect.poll(async () => (await clips()).length).toBe(2);

    // double-click in the gap at frame 90: a clip starts there (the gap is longer than 2 s, so the
    // clip is 2 s = 120 frames long)
    await editor.mouse.dblclick(x60 + 30 * pxPerFrame, rowY);
    await expect.poll(async () => (await clips()).length).toBe(3);
    const added = (await clips())[2]!;
    expect(added.start).toBeGreaterThanOrEqual(89 * TPF);
    expect(added.start).toBeLessThanOrEqual(91 * TPF);
    expect(added.duration).toBe(120 * TPF);

    // FX2 (M2): `clip` without `track` finds its track by id (not the panel's selection)
    const byId = await client.result<{ result: { ok: boolean; track: string } }>('commands.run', {
      id: 'timeline.splitClip',
      args: { clip: 'c1', tick: 10 * TPF },
    });
    expect(byId.result).toMatchObject({ ok: true, track: TRACK });
    await expect.poll(async () => (await clips()).length).toBe(4);
    expect((await clips())[1]!.start).toBe(10 * TPF);
  } finally {
    await launched.app.close();
  }
});

// UX3 (H8): a clip's edges drag like AE. The bar's edge zone is 12 px wide, `ew-resize` shows on
// hover, and a channel row's tint trims its clip too. Every read is polled.
test('timeline clips: dragging a clip edge on the bar and on a channel row trims it (start keeps keys in place); the cursor is ew-resize', async () => {
  test.setTimeout(240_000);
  const a = asset();
  const track = a.tracks[0] as unknown as { clips: Clip[] };
  track.clips[0]!.start = 30 * TPF;
  track.clips[0]!.duration = 150 * TPF;
  const launched = await launchApiApp();
  const { client } = launched;
  const { editor, page: output, sketchRoot } = launched.app.hook;
  try {
    mkdirSync(join(sketchRoot, 'timelines'), { recursive: true });
    writeFileSync(join(sketchRoot, 'timelines', `${NAME}.timeline.json`), serializeTimelineFile(a));
    await expect
      .poll(
        async () =>
          (
            await client.result<{ timelines: Array<{ name: string; status: string }> }>(
              'timeline.list',
            )
          ).timelines.find((t) => t.name === NAME)?.status,
        { timeout: 30_000 },
      )
      .toBe('ok');
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await output.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    const applied = await client.result<SceneApplyResult>('scene.apply', {
      ops: [{ op: 'add', entities: [cube, director] }],
      label: 'UX3 scene',
    });
    await client.result<SceneGetResult>('scene.get', { layer: 'live', afterSeq: applied.seq });
    await toLayout(editor, 'production');
    await client.result('commands.run', { id: 'panel.show', args: { id: 'timeline' } });
    await expect
      .poll(async () => (await client.result<ApiTimelineState>('timeline.state')).previewing)
      .toBe(true);
    const clip = async () => {
      const g = await client.result<TimelineGetResult>('timeline.get', { name: NAME });
      if (g.status !== 'ok') throw new Error(`timeline ${NAME}: ${g.status}`);
      const c = clipsOf(g.timeline as TimelineAsset)[0]!;
      return {
        start: c.start,
        duration: c.duration,
        easeIn: c.easeIn?.ticks ?? 0,
        easeOut: c.easeOut?.ticks ?? 0,
      };
    };
    await editor.getByTestId(ROW_X).click();

    // the pixel scale from the playhead at two frames
    const playheadX = async () => {
      const b = await editor.getByTestId('timeline-playhead').boundingBox();
      return b ? b.x + b.width / 2 : NaN;
    };
    const seek = async (frame: number) => {
      await client.result('timeline.seek', { frame });
      await expect
        .poll(async () => (await client.result<ApiTimelineState>('timeline.state')).frame)
        .toBe(frame);
    };
    await seek(60);
    await expect.poll(playheadX).not.toBeNaN();
    const x60 = await playheadX();
    await seek(120);
    await expect.poll(async () => (await playheadX()) > x60).toBe(true);
    const pxPerFrame = ((await playheadX()) - x60) / 60;
    const xAt = (frame: number) => x60 + (frame - 60) * pxPerFrame;
    const bar = (await editor.getByTestId(ROW_BAR).boundingBox())!;
    const barY = bar.y + bar.height * 0.25; // the top band: an ease handle used to take it
    const tint = (await editor.getByTestId(ROW_X).boundingBox())!;
    const tintY = tint.y + tint.height * 0.75; // away from the keys' glyphs row-centre
    const cursorOf = () =>
      editor.getByTestId('timeline-lanes').evaluate((el) => (el as HTMLElement).style.cursor);

    // hover on the start edge (frame 30) of the bar: ew-resize; on the body it is not
    await editor.mouse.move(xAt(30) + 2, barY);
    await expect.poll(cursorOf).toBe('ew-resize');
    await editor.mouse.move(xAt(100), barY);
    await expect.poll(cursorOf).toBe('');

    // drag the start edge 30f -> 50f: start 50f, the end stays at 180f
    await editor.mouse.move(xAt(30) + 2, barY);
    await editor.mouse.down();
    await editor.mouse.move(xAt(40), barY, { steps: 4 });
    await editor.mouse.move(xAt(50) + 2, barY, { steps: 4 });
    await editor.mouse.up();
    await expect.poll(async () => (await clip()).start).toBeGreaterThanOrEqual(49 * TPF);
    const afterStart = await clip();
    expect(afterStart.start).toBeLessThanOrEqual(51 * TPF);
    expect(afterStart.start + afterStart.duration).toBe(180 * TPF);

    // drag the end edge on the channel row's tint 180f -> 150f: duration shrinks
    await editor.mouse.move(xAt(180) - 2, tintY);
    await editor.mouse.down();
    await editor.mouse.move(xAt(165), tintY, { steps: 4 });
    await editor.mouse.move(xAt(150) - 2, tintY, { steps: 4 });
    await editor.mouse.up();
    await expect
      .poll(async () => {
        const c = await clip();
        return c.start + c.duration;
      })
      .toBeLessThanOrEqual(151 * TPF);
    const afterEnd = await clip();
    expect(afterEnd.start).toBe(afterStart.start);
    expect(afterEnd.start + afterEnd.duration).toBeGreaterThanOrEqual(149 * TPF);

    // UX5: Alt+drag on the start edge pulls the ease in out of an edge whose ease is 0
    expect(afterEnd.easeIn).toBe(0);
    await editor.mouse.move(xAt(afterEnd.start / TPF) + 2, barY);
    await editor.keyboard.down('Alt');
    await editor.mouse.down();
    await editor.mouse.move(xAt(afterEnd.start / TPF + 10), barY, { steps: 4 });
    await editor.mouse.move(xAt(afterEnd.start / TPF + 20) + 2, barY, { steps: 4 });
    await editor.mouse.up();
    await editor.keyboard.up('Alt');
    await expect.poll(async () => (await clip()).easeIn).toBeGreaterThanOrEqual(15 * TPF);
    const eased = await clip();
    expect(eased.easeIn).toBeLessThanOrEqual(21 * TPF);
    expect(eased.start).toBe(afterEnd.start);
    expect(eased.duration).toBe(afterEnd.duration);

    // the clip menu now offers to remove it, and removing it is one step
    await editor.mouse.click(xAt(120), barY, { button: 'right' });
    await expect(editor.getByTestId('timeline-clip-menu-easeIn')).toHaveText('Remove ease in');
    await expect(editor.getByTestId('timeline-clip-menu-addKey')).toBeVisible();
    await editor.getByTestId('timeline-clip-menu-easeIn').click();
    await expect.poll(async () => (await clip()).easeIn).toBe(0);

    // UX6 (0035 amendment): "Add key here" on the channel row in the gap after the trimmed end
    // grows the clip to hold the key, in one step; the key sits inside the clip's range
    const keyTicks = async () => {
      const g = await client.result<TimelineGetResult>('timeline.get', { name: NAME });
      if (g.status !== 'ok') throw new Error(`timeline ${NAME}: ${g.status}`);
      const c = clipsOf(g.timeline as TimelineAsset)[0] as Clip & {
        curves: { keys: { tick: number }[] }[];
      };
      return { start: c.start, duration: c.duration, ticks: c.curves[0]!.keys.map((k) => k.tick) };
    };
    const beforeGap = await clip();
    const gapFrame = Math.round((beforeGap.start + beforeGap.duration) / TPF) + 20;
    await editor.mouse.click(xAt(gapFrame), tintY, { button: 'right' });
    await expect(editor.getByTestId('timeline-keypoint-menu')).toBeVisible();
    await editor.getByTestId('timeline-keypoint-menu-add').click();
    await expect
      .poll(async () => {
        const c = await clip();
        return c.start + c.duration;
      })
      .toBeGreaterThan(gapFrame * TPF - 2 * TPF);
    const grown = await keyTicks();
    expect(grown.start).toBe(beforeGap.start);
    const added = grown.ticks.filter((t) => grown.start + t > beforeGap.start + beforeGap.duration);
    expect(added).toHaveLength(1);
    expect(Math.abs(grown.start + added[0]! - gapFrame * TPF)).toBeLessThanOrEqual(2 * TPF);
    // inside the clip (not drawn as a key outside its range)
    expect(added[0]!).toBeLessThan(grown.duration);
    expect(grown.start + grown.duration).toBe(grown.start + added[0]! + TPF);
  } finally {
    await launched.app.close();
  }
});

// LSR: a refusal shown by the Detail bar stays readable on a narrow panel (it hung at width 0 on the
// bar's single line), and the Detail fields keep their place when the problem appears.
test('timeline clips: a speed refusal stays visible with the window narrow; the Speed field does not move', async () => {
  test.setTimeout(240_000);
  const a = asset();
  const track = a.tracks[0] as unknown as { clips: Clip[] };
  const first = track.clips[0]!;
  first.duration = 60 * TPF;
  track.clips.push({ ...first, id: 'c2', start: 60 * TPF } as Clip);
  const launched = await launchApiApp();
  const { client } = launched;
  const { editor, page: output, sketchRoot } = launched.app.hook;
  try {
    mkdirSync(join(sketchRoot, 'timelines'), { recursive: true });
    writeFileSync(join(sketchRoot, 'timelines', `${NAME}.timeline.json`), serializeTimelineFile(a));
    await expect
      .poll(
        async () =>
          (
            await client.result<{ timelines: Array<{ name: string; status: string }> }>(
              'timeline.list',
            )
          ).timelines.find((t) => t.name === NAME)?.status,
        { timeout: 30_000 },
      )
      .toBe('ok');
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await output.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    const applied = await client.result<SceneApplyResult>('scene.apply', {
      ops: [{ op: 'add', entities: [cube, director] }],
      label: 'LSR scene',
    });
    await client.result<SceneGetResult>('scene.get', { layer: 'live', afterSeq: applied.seq });
    await toLayout(editor, 'production');
    await client.result('commands.run', { id: 'panel.show', args: { id: 'timeline' } });
    await expect
      .poll(async () => (await client.result<ApiTimelineState>('timeline.state')).previewing)
      .toBe(true);
    // a narrow window: the Detail fields no longer fit on one line
    await launched.app.hook.app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find((x) =>
        x.webContents.getURL().includes('role=editor'),
      )!;
      const [, height] = win.getContentSize() as [number, number];
      win.setContentSize(1000, Math.max(height, 700));
    });
    await expect.poll(() => editor.evaluate(() => window.innerWidth)).toBe(1000);
    // pick c1: a click on its bar at frame 30
    await client.result('timeline.seek', { frame: 30 });
    await expect
      .poll(async () => (await client.result<ApiTimelineState>('timeline.state')).frame)
      .toBe(30);
    await expect
      .poll(async () => editor.getByTestId('timeline-playhead').boundingBox())
      .not.toBeNull();
    const ph = (await editor.getByTestId('timeline-playhead').boundingBox())!;
    const bar = (await editor.getByTestId(ROW_BAR).boundingBox())!;
    await editor.mouse.click(ph.x + ph.width / 2 + 3, bar.y + bar.height * 0.6);
    const speed = editor.getByTestId('timeline-detail-speed');
    await expect(speed).toBeAttached({ timeout: 15_000 });
    await speed.scrollIntoViewIfNeeded();
    const barBox = async () => (await editor.getByTestId('timeline-detail-bar').boundingBox())!;
    const before = await barBox();
    // speed 0.5 doubles c1 to 120f: overlaps c2, refused
    await speed.click();
    await editor.keyboard.press('ControlOrMeta+a');
    await editor.keyboard.type('0.5');
    await editor.keyboard.press('Enter');
    const problem = editor.getByTestId('timeline-problem');
    await expect(problem).toBeVisible({ timeout: 15_000 });
    const pb = (await problem.boundingBox())!;
    // the text sits inside the panel's own width (the dock may scroll under a narrow window)
    const wrap = (await editor.locator('.rr-tl-detail-wrap').boundingBox())!;
    expect(pb.width).toBeGreaterThan(100);
    expect(pb.x).toBeGreaterThanOrEqual(wrap.x - 1);
    expect(pb.x + pb.width).toBeLessThanOrEqual(wrap.x + wrap.width + 1);
    // the problem hangs under the bar: the bar (and the lanes below it) keep their place and size
    const after = await barBox();
    expect(after.y).toBe(before.y);
    expect(after.height).toBe(before.height);
    expect(pb.y).toBeGreaterThanOrEqual(after.y + after.height - 1);
  } finally {
    await launched.app.close();
  }
});
