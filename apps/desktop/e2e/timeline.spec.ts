// TL12 (decision 0028, F2 A1-8 / A1-9): the timeline end to end through the API socket.
//
// A1-8: a hand-written timeline (the seeded `sketches/timelines/e2e-sample.timeline.json`: the
// Cube's `transform.t` x and the Lamp's `intensity`, linear, frame 120 = tick 48000). Play ->
// `timeline.seek {frame: 120}` -> `scene.get {layer: 'live', afterSeq}` shows the curve values and
// the game view's pixel at the cube's old place is no longer red; Stop restores the authored
// values; Edit + `timeline.preview on` + seek gives the same values; `scene.apply` on a held
// field is refused (`timeline-driven`).
// A1-9: at the A0-6 scale (50 tracks / 10 000 keys / 100 fields) the output's frame intervals stay
// inside the 0026 budget while the clock runs, and hold / paused frames do not rebuild the view.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { join } from 'node:path';
import type { Entity } from '@render-riff/scene';
import {
  parseTimelineFile,
  serializeTimelineFile,
  createTimelineAsset,
} from '@render-riff/timeline';
import type { TimelineAsset, TimelineTrack } from '@render-riff/timeline';
import type { SceneApplyResult, SceneGetResult } from '../src/shared/api/methods-document';
import type { ApiTimelineState } from '../src/shared/api/methods-timeline';
import type { CaptureResult } from '../src/shared/api/methods-capture';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook'; // Window.__renderRiffStage3 typing
import type {} from '../src/renderer/src/scene-view/scene-tab-boot'; // Window.__renderRiffSceneTab
import {
  medianOf,
  intervalsOfTicks,
  OVER_FACTOR,
  TWO_VSYNC_FACTOR,
} from '../../../scripts/vsync.mjs';
import { launchApiApp } from './api-client';
import { activateTab, toLayout } from './ui';
import { expect, test } from './fixtures';
import { decodePng, isRed, probe } from './png-probe';
import { roleSpec, rot, testEntity } from '../../../packages/scene/src/test-builders';
import type { RoleSpec } from '../../../packages/scene/src/test-builders';

const cube: Entity = testEntity({
  id: 'tl12-cube',
  name: 'Cube',
  transform: { t: [0.5, 0, 0], r: rot(), s: [1, 1, 1] },
  role: 'mesh',
  sub: 'cube',
  data: { color: [1, 0, 0] },
});
const lamp: Entity = testEntity({
  id: 'tl12-lamp',
  name: 'Lamp',
  transform: { t: [0, 3, 2], r: rot(), s: [1, 1, 1] },
  role: roleSpec('light', 'point', { color: [1, 1, 1], intensity: 2 }) as unknown as RoleSpec,
});
const director = (timeline: string): Entity =>
  testEntity({
    id: 'tl12-director',
    name: 'Director',
    components: [
      { id: 'dir', type: 'timelineDirector', data: { timeline, playOnAwake: false, wrap: 'hold' } },
    ],
  });

const find = (r: SceneGetResult, id: string) => r.scene.entities.find((e) => e.id === id)!;
const intensityOf = (e: Entity) =>
  e.components.find((c) => c.type === 'light')!.data['intensity'] as number;

test('timeline: Play + seek shows the curve values and pixels; Stop restores; Edit preview matches; held fields refuse apply', async () => {
  test.setTimeout(240_000);
  const { app, client } = await launchApiApp();
  const { editor, page: output } = app.hook;
  try {
    const state = (m: string, p?: object) => client.result<ApiTimelineState>(m, p);
    const live = (afterSeq?: number | null) =>
      client.result<SceneGetResult>('scene.get', {
        layer: 'live',
        ...(afterSeq == null ? {} : { afterSeq }),
      });

    // `timeline.seek` answers with a seq that `afterSeq` waits on: a read after it shows the seek
    const liveAt = async (seq: number | null, x: number, intensity: number) => {
      const last = await live(seq);
      expect(
        find(last, 'tl12-cube').transform.t[0],
        `seq ${seq}, live seq ${last.seq}`,
      ).toBeCloseTo(x, 4);
      expect(intensityOf(find(last, 'tl12-lamp'))).toBeCloseTo(intensity, 4);
      return last;
    };

    // the seeded sample is a valid file the app lists
    const list = await client.result<{ timelines: Array<{ name: string; status: string }> }>(
      'timeline.list',
    );
    expect(list.timelines.find((t) => t.name === 'e2e-sample')?.status).toBe('ok');

    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await output.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    const applied = await client.result<SceneApplyResult>('scene.apply', {
      ops: [{ op: 'add', entities: [cube, lamp, director('e2e-sample')] }],
      label: 'TL12 scene',
    });
    await live(applied.seq);

    // authored: the cube's x and the lamp's intensity before any timeline
    const edit0 = await live(applied.seq);
    expect(find(edit0, 'tl12-cube').transform.t[0]).toBe(0.5);
    expect(intensityOf(find(edit0, 'tl12-lamp'))).toBe(2);

    const at = await output.evaluate(() => window.__renderRiffStage3!.project([0, 0, 0], 'game'));
    expect(at).not.toBeNull();
    const pixelAfter = async (seq: number | null) => {
      const c = await client.result<CaptureResult>('capture', {
        target: 'game',
        afterSeq: seq ?? undefined,
      });
      const img = decodePng(c.path);
      return probe(img, at!.u, at!.v);
    };

    // Play (the director waits: playOnAwake false), seek frame 0 -> the curve start
    await client.result('commands.run', { id: 'play.toggle' });
    // wait for the first Play frame: RA1 shows the director in Edit too, so its presence does
    // not mean Play; `seq` is set only by a frame that evaluated the timeline (no Preview so far)
    await expect
      .poll(
        async () => {
          const s = await state('timeline.state');
          return s.seq !== null ? s.director?.timeline : null;
        },
        { timeout: 30_000 },
      )
      .toBe('e2e-sample');
    const s0 = await state('timeline.seek', { frame: 0 });
    await liveAt(s0.seq, 0, 1);
    // authored is untouched
    const a0 = await client.result<SceneGetResult>('scene.get', { layer: 'authored' });
    expect(find(a0, 'tl12-cube').transform.t[0]).toBe(0.5);
    expect(isRed(await pixelAfter(s0.seq))).toBe(true);

    // frame 120 = tick 48000: x 40, intensity 5; the cube left the pixel
    const s120 = await state('timeline.seek', { frame: 120 });
    expect(s120).toMatchObject({ tick: 48_000, playing: false });
    await liveAt(s120.seq, 40, 5);
    expect(isRed(await pixelAfter(s120.seq))).toBe(false);
    // halfway
    const s60 = await state('timeline.seek', { frame: 60 });
    await liveAt(s60.seq, 20, 3);

    // Stop (leave Play): live == authored again
    await client.result('commands.run', { id: 'play.toggle' });
    // Stop swaps the scene back: wait for the editor latest revision, then read
    const stopped = await client.result<SceneGetResult>('scene.get', { layer: 'authored' });
    const afterStop = await live(stopped.seq);
    expect(find(afterStop, 'tl12-cube').transform.t[0]).toBe(0.5);
    expect(intensityOf(find(afterStop, 'tl12-lamp'))).toBe(2);

    // Edit + preview on + seek: the same values
    const on = await state('timeline.preview', { on: true });
    expect(on.previewing).toBe(true);
    const e120 = await state('timeline.seek', { frame: 120 });
    await liveAt(e120.seq, 40, 5);

    // a held field refuses scene.apply
    const refused = await client.refused('scene.apply', {
      ops: [{ op: 'set', id: 'tl12-cube', path: ['transform', 't', 0], value: 3 }],
    });
    expect(refused).toMatchObject({ code: 'invalid', refusal: 'timeline-driven' });

    // preview off: authored again
    await state('timeline.preview', { on: false });
    await expect
      .poll(async () => find(await live(), 'tl12-cube').transform.t[0], { timeout: 30_000 })
      .toBe(0.5);
  } finally {
    await app.close();
  }
});

// ---- A1-9 ------------------------------------------------------------------------------------

const BENCH_WINDOW_MS = 8000;

type Measure = { ivs: number[]; vsync: number; p95: number; max: number; over: number[] };

/** Host tick intervals of a window: the median is the vsync, p95, and the 3+ vsync intervals. */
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

const describeMeasure = (m: Measure) =>
  `frames ${m.ivs.length}, vsync ${m.vsync.toFixed(1)} ms, p95 ${m.p95.toFixed(1)} ms, max ${m.max.toFixed(1)} ms, over 2.5 vsync ${m.over.length} ${JSON.stringify(m.over.map((x) => +x.toFixed(1)))}`;

const BENCH_TRACKS = 50;
const KEYS_PER_CURVE = 100; // 50 tracks x 2 curves x 100 keys = 10 000 keys, 100 fields

/** The A0-6 scale: 50 tracks, 2 curves (t.x, t.y) of 100 linear keys each, 1 s apart. */
function benchTimeline(): TimelineAsset {
  const asset = createTimelineAsset(KEYS_PER_CURVE * 24_000);
  const keys = (phase: number) =>
    Array.from({ length: KEYS_PER_CURVE }, (_, k) => ({
      tick: k * 24_000,
      value: Math.sin((k + phase) * 0.7) * 2,
      interpolation: 'linear' as const,
    }));
  asset.tracks = Array.from({ length: BENCH_TRACKS }, (_, i): TimelineTrack => ({
    id: `b${i}`,
    kind: 'property',
    binding: `B${i}`,
    clips: [
      {
        id: `c${i}`,
        start: 0,
        duration: asset.duration,
        curves: [
          { property: 'transform.t', channel: 0, keys: keys(i) },
          { property: 'transform.t', channel: 1, keys: keys(i + 3) },
        ],
      },
    ],
  }));
  return asset;
}

type ApiApp = Awaited<ReturnType<typeof launchApiApp>>;

/** The bench timeline file (seen by the app as `ok`), the stage-3 view open, the 50 cubes added. */
async function setupBench({ app, client }: ApiApp): Promise<void> {
  const { editor, page: output, sketchRoot } = app.hook;
  const text = serializeTimelineFile(benchTimeline());
  const parsed = parseTimelineFile(text, 'bench');
  expect(parsed.ok ? [] : parsed.errors.slice(0, 3)).toEqual([]);
  mkdirSync(join(sketchRoot, 'timelines'), { recursive: true });
  writeFileSync(join(sketchRoot, 'timelines', 'bench.timeline.json'), text);
  await expect
    .poll(
      async () =>
        (
          await client.result<{ timelines: Array<{ name: string; status: string }> }>(
            'timeline.list',
          )
        ).timelines.find((t) => t.name === 'bench')?.status,
      { timeout: 30_000 },
    )
    .toBe('ok');

  await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
  await output.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
    timeout: 30_000,
  });
  const cubes = Array.from({ length: BENCH_TRACKS }, (_, i) =>
    testEntity({
      id: `bench-${i}`,
      name: `B${i}`,
      transform: {
        t: [(i % 10) * 0.4 - 2, Math.floor(i / 10) * 0.4 - 1, 0],
        r: rot(),
        s: [0.2, 0.2, 0.2],
      },
      role: 'mesh',
      sub: 'cube',
      data: { color: [0.2, 0.6, 1] },
    }),
  );
  const appliedCubes = await client.result<SceneApplyResult>('scene.apply', {
    ops: [{ op: 'add', entities: cubes }],
  });
  await client.result('scene.get', { layer: 'live', afterSeq: appliedCubes.seq });
}

/** The bench director added and bound (`timeline.state` names it). */
async function addBenchDirector({ client }: ApiApp): Promise<void> {
  const applied = await client.result<SceneApplyResult>('scene.apply', {
    ops: [{ op: 'add', entities: [director('bench')] }],
  });
  await client.result('scene.get', { layer: 'live', afterSeq: applied.seq });
  await expect
    .poll(async () => (await client.result<ApiTimelineState>('timeline.state')).director !== null)
    .toBe(true);
}

test('timeline: 50 tracks / 10 000 keys / 100 fields stay inside the frame budget; paused frames do not rebuild', async () => {
  test.setTimeout(300_000);
  const launched = await launchApiApp();
  const { app, client } = launched;
  const { page: output } = app.hook;
  try {
    await setupBench(launched);
    await client.result('commands.run', { id: 'play.toggle' });

    await addBenchDirector(launched);
    const meshes = () => output.evaluate(() => window.__renderRiffStage3!.meshes());
    await client.result('timeline.seek', { seconds: 1 });
    await output.evaluate(() => window.__renderRiffTest!.timing.ticks(500)); // warm up

    // 0026: the p95 interval is a normal frame (<= 1.5 vsync); 3+ vsync hitches are the machine's
    // unless they are frequent (> 1 % of the frames). TL14: the machine itself sometimes drops the
    // output to ~60 Hz for a whole test. RC3 (review CE M3): the control is measured again before
    // every treated window (RR3 alternating pairs), because load changes between a single control
    // and a later treated window failed this test without any timeline cost. Control = the same 50
    // cubes and the same director with the clock not stepping (paused), treated = playing. A pair
    // passes when the treated window is inside the budget, or when its own control is outside it
    // (a degraded machine) and the treated window is no worse than that control (p95 <= 1.25 x the
    // control's, hitches <= the control's + 1 %). Thresholds are unchanged. Up to 3 pairs; the
    // first passing pair ends the test; each window is logged.
    const window8s = async () =>
      measure(
        await output.evaluate((ms) => window.__renderRiffTest!.timing.ticks(ms), BENCH_WINDOW_MS),
      );
    const withinBudget = (m: Measure) =>
      m.p95 <= TWO_VSYNC_FACTOR * m.vsync && m.over.length <= Math.ceil(m.ivs.length * 0.01);
    const pairPasses = (c: Measure, t: Measure) =>
      withinBudget(t) ||
      (!withinBudget(c) &&
        t.p95 <= 1.25 * c.p95 &&
        t.over.length <= c.over.length + Math.ceil(t.ivs.length * 0.01));
    const pairs: { control: Measure; treated: Measure }[] = [];
    for (let pair = 0; pair < 3; pair++) {
      await client.result('timeline.pause');
      await output.evaluate(() => window.__renderRiffTest!.timing.ticks(300)); // settle
      const control = await window8s();
      console.log(`[tl14] A1-9 pair ${pair + 1} control (paused) ${describeMeasure(control)}`);
      await client.result('timeline.seek', { seconds: 1 });
      await client.result('timeline.play');
      await output.evaluate(() => window.__renderRiffTest!.timing.ticks(300)); // settle
      const treated = await window8s();
      const at = await client.result<ApiTimelineState>('timeline.state');
      console.log(
        `[tl14] A1-9 pair ${pair + 1} timeline (playing) ${describeMeasure(treated)}, playhead ${at.seconds.toFixed(1)} s`,
      );
      expect(at.playing).toBe(true);
      expect(control.ivs.length).toBeGreaterThan(200);
      expect(treated.ivs.length).toBeGreaterThan(200);
      pairs.push({ control, treated });
      if (pairPasses(control, treated)) break;
    }
    expect(
      pairs.some((x) => pairPasses(x.control, x.treated)),
      `no pair with the timeline playing inside the budget (load average ${loadavg()
        .map((x) => x.toFixed(1))
        .join(' ')}; every control over budget = the machine, otherwise the timeline): ${pairs
        .map(
          (x, i) =>
            `#${i + 1} paused [${describeMeasure(x.control)}] playing [${describeMeasure(x.treated)}]`,
        )
        .join('; ')}`,
    ).toBe(true);

    // paused: no rebuild of the mesh view over many frames, then also after a seek to the same spot
    await client.result('timeline.pause');
    const paused = await client.result<ApiTimelineState>('timeline.seek', { seconds: 2 });
    await client.result('scene.get', { layer: 'live', afterSeq: paused.seq });
    const r0 = (await meshes()).rebuilds;
    await output.evaluate(() => window.__renderRiffTest!.timing.ticks(700));
    expect((await meshes()).rebuilds).toBe(r0);
    await client.result('timeline.seek', { seconds: 2 });
    await output.evaluate(() => window.__renderRiffTest!.timing.ticks(300));
    expect((await meshes()).rebuilds).toBe(r0);
  } finally {
    await app.close();
  }
});

// TBR2 (decision 0031 D16): the output sends the SELECTED entity's timeline-held values with each
// Scene view frame (and `script.values`), stamped with the evaluated ticks. In Edit Preview the
// editor's gizmo is laid out on the pose the picture shows (not the authored one), and the frame
// budget at the A1-9 scale with the Scene view shown and one cube selected stays within the 0026
// budget, judged against a window with nothing selected (same process, option B as A1-9).
test('timeline: Edit Preview lays the gizmo on the shown pose of the selected entity; one selected entity stays inside the frame budget', async () => {
  test.setTimeout(300_000);
  const launched = await launchApiApp();
  const { app, client } = launched;
  const { editor, page: output } = app.hook;
  try {
    await setupBench(launched);
    await addBenchDirector(launched);
    await toLayout(editor, 'production');
    await activateTab(editor, 'Scene view');
    await expect
      .poll(() => editor.getByTestId('scene-view').getAttribute('data-status'), { timeout: 30_000 })
      .toBe('live');
    expect((await client.result<{ items: unknown[] }>('selection.get')).items).toEqual([]);

    const on = await client.result<ApiTimelineState>('timeline.preview', { on: true });
    expect(on.previewing).toBe(true);
    await client.result('timeline.play');

    // RR3 (perf M2): control (nothing selected: no effective values sent) and treatment (bench-0
    // selected) are measured as PAIRS, alternating, so both see the same machine load; up to 3
    // pairs, one passing pair is enough. A pair passes when the treatment is inside the budget, or
    // when its own control is over budget (the machine) and the treatment is within 1.25x of that
    // control's p95 and its over-count + 1%. Thresholds and factors are the TBR2 ones.
    const waitForScene = async () =>
      expect
        .poll(() => editor.getByTestId('scene-view').getAttribute('data-status'), {
          timeout: 30_000,
        })
        .toBe('live');
    const setSelected = async (on: boolean) => {
      // select from the Hierarchy (it may share a dock group with the Scene view), then show the view
      await activateTab(editor, 'Hierarchy');
      if (on) await editor.getByTestId('hierarchy-row-bench-0').click();
      // a pointer press on the tree's own empty area clears the selection (rows fill the view here)
      else await editor.getByTestId('hierarchy-tree').dispatchEvent('pointerdown', { button: 0 });
      await activateTab(editor, 'Scene view');
      await waitForScene();
      await expect
        .poll(
          async () => (await editor.evaluate(() => window.__renderRiffSceneTab!.gizmo())).target,
        )
        .toBe(on ? 'bench-0' : null);
      await output.evaluate(() => window.__renderRiffTest!.timing.ticks(500)); // warm up
    };
    const window8s = async () =>
      measure(
        await output.evaluate((ms) => window.__renderRiffTest!.timing.ticks(ms), BENCH_WINDOW_MS),
      );
    const withinBudget = (m: Measure) =>
      m.p95 <= TWO_VSYNC_FACTOR * m.vsync && m.over.length <= Math.ceil(m.ivs.length * 0.01);
    const pairPasses = (c: Measure, t: Measure) =>
      withinBudget(t) ||
      (!withinBudget(c) &&
        t.p95 <= 1.25 * c.p95 &&
        t.over.length <= c.over.length + Math.ceil(t.ivs.length * 0.01));
    const pairs: { control: Measure; treated: Measure }[] = [];
    await output.evaluate(() => window.__renderRiffTest!.timing.ticks(500)); // warm up
    for (let pair = 0; pair < 3; pair++) {
      if (pair > 0) await setSelected(false);
      const control = await window8s();
      console.log(`[tbr2] pair ${pair + 1} nothing selected ${describeMeasure(control)}`);
      await setSelected(true);
      const treated = await window8s();
      console.log(`[tbr2] pair ${pair + 1} one selected ${describeMeasure(treated)}`);
      expect(control.ivs.length).toBeGreaterThan(200);
      expect(treated.ivs.length).toBeGreaterThan(200);
      pairs.push({ control, treated });
      if (pairPasses(control, treated)) break;
    }
    expect(
      pairs.some((x) => pairPasses(x.control, x.treated)),
      `no pair with one selected entity inside the budget (load average ${loadavg()
        .map((x) => x.toFixed(1))
        .join(' ')}; every control over budget = the machine, otherwise the selection): ${pairs
        .map(
          (x, i) =>
            `#${i + 1} nothing selected [${describeMeasure(x.control)}] one selected [${describeMeasure(x.treated)}]`,
        )
        .join('; ')}`,
    ).toBe(true);

    // paused at 1 s: the gizmo origin is at the timeline value the picture shows, not the authored t
    await client.result('timeline.pause');
    const sought = await client.result<ApiTimelineState>('timeline.seek', { seconds: 1 });
    const authored = (await client.result<SceneGetResult>('scene.get', { layer: 'authored' }))
      .scene;
    const t0 = find({ scene: authored } as SceneGetResult, 'bench-0').transform.t;
    // the live value at 1 s (the seek's seq does not order the read: poll until it moved, TL12)
    let shown: [number, number, number] = [0, 0, 0];
    await expect
      .poll(async () => {
        const live = await client.result<SceneGetResult>('scene.get', {
          layer: 'live',
          afterSeq: sought.seq,
        });
        shown = find(live, 'bench-0').transform.t as [number, number, number];
        return Math.hypot(shown[0] - t0[0], shown[1] - t0[1]);
      })
      .toBeGreaterThan(0.5);
    const gap = async (world: [number, number, number]) =>
      editor.evaluate((w) => {
        const h = window.__renderRiffSceneTab!;
        const at = h.clientPoint(w);
        const handle = h.latencyLog().frames.at(-1)?.handle ?? null;
        return at && handle ? Math.hypot(at.x - handle.x, at.y - handle.y) : Infinity;
      }, world);
    await expect.poll(() => gap(shown), { timeout: 10_000 }).toBeLessThan(2);
    expect(await gap(t0 as [number, number, number])).toBeGreaterThan(10);
  } finally {
    await app.close();
  }
});

// TB5 (decision 0029 §4): `timeline.create` / `timeline.apply` / `commands.run timeline.undo` on the
// editor's documents: one seq series (a following `scene.get {afterSeq}` waits on it), the edit is
// autosaved to the file, refusals name the problem path.
test('timeline: create / apply / undo through the API (seq, autosave, refusals)', async () => {
  test.setTimeout(120_000);
  const { app, client } = await launchApiApp();
  const { sketchRoot } = app.hook;
  try {
    const file = join(sketchRoot, 'timelines', 'api-made.timeline.json');
    const onDisk = () => (JSON.parse(readFileSync(file, 'utf8')) as TimelineAsset).duration;
    type Entry = { name: string; status: string; duration?: number; unsaved?: boolean };
    const entry = async () =>
      (await client.result<{ timelines: Entry[] }>('timeline.list')).timelines.find(
        (t) => t.name === 'api-made',
      );

    // create: 120 display frames at 60 = 2 s = 48000 ticks; the file exists and the editor lists it
    const created = await client.result<{ seq: number; name: string }>('timeline.create', {
      name: 'api-made',
      duration: 120,
    });
    expect(created.name).toBe('api-made');
    expect(await entry()).toMatchObject({ status: 'ok', duration: 48_000 });
    expect(onDisk()).toBe(48_000);
    await client.result('scene.get', { layer: 'live', afterSeq: created.seq }); // the series is shared
    expect(await client.refused('timeline.create', { name: 'api-made' })).toMatchObject({
      code: 'invalid',
    });

    // apply: one undo step, a seq on the same series, autosaved
    const applied = await client.result<{ seq: number; opCount: number }>('timeline.apply', {
      name: 'api-made',
      ops: [{ op: 'set', path: ['duration'], value: 96_000 }],
      label: 'TB5 longer',
    });
    expect(applied.opCount).toBe(1);
    expect(applied.seq).toBeGreaterThan(created.seq);
    await client.result('scene.get', { layer: 'live', afterSeq: applied.seq });
    const got = await client.result<{ timeline: TimelineAsset; unsaved?: boolean }>(
      'timeline.get',
      { name: 'api-made' },
    );
    expect(got.timeline.duration).toBe(96_000);
    await expect.poll(onDisk, { timeout: 15_000 }).toBe(96_000);

    // refusals: the problem path, nothing applied
    const miss = await client.refused('timeline.apply', {
      name: 'nope',
      ops: [{ op: 'set', path: ['duration'], value: 1 }],
    });
    expect(miss).toMatchObject({ code: 'invalid', path: ['name'] });
    expect(
      await client.refused('timeline.apply', {
        name: 'api-made',
        ops: [{ op: 'set', path: [], value: {} }],
      }),
    ).toMatchObject({ code: 'invalid', path: ['ops', 0, 'path'] });
    expect(
      await client.refused('timeline.apply', {
        name: 'api-made',
        ops: [{ op: 'set', path: ['tracks', 'missing', 'binding'], value: 'x' }],
      }),
    ).toMatchObject({ code: 'invalid', path: ['ops', 0] });
    const invalid = await client.refused('timeline.apply', {
      name: 'api-made',
      ops: [{ op: 'set', path: ['duration'], value: -1 }],
    });
    expect(invalid).toMatchObject({ code: 'invalid', path: ['ops'] });
    expect(invalid['problems']).toBeDefined();
    expect((await entry())?.duration).toBe(96_000);

    // undo through the command (the only file with history; no panel is open): back to 48000
    expect(
      await client.result('commands.run', { id: 'timeline.undo', args: { name: 'api-made' } }),
    ).toMatchObject({ result: { done: true, name: 'api-made' } });
    expect((await entry())?.duration).toBe(48_000);
    await expect.poll(onDisk, { timeout: 15_000 }).toBe(48_000);
    // panel commands have no panel yet
    expect(await client.refused('commands.run', { id: 'timeline.addKey' })).toMatchObject({
      code: 'disabled',
    });
    // redo brings the edit back
    await client.result('commands.run', { id: 'timeline.redo', args: { name: 'api-made' } });
    expect((await entry())?.duration).toBe(96_000);
  } finally {
    await app.close();
  }
});
