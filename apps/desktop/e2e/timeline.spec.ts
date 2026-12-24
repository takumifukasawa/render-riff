// TL12 (decision 0028, F2 A1-8 / A1-9): the timeline end to end through the API socket.
//
// A1-8: a hand-written timeline (the seeded `sketches/timelines/e2e-sample.timeline.json`: the
// Cube's `transform.t` x and the Lamp's `intensity`, linear, frame 120 = tick 48000). Play ->
// `timeline.seek {frame: 120}` -> `scene.get {layer: 'live', afterSeq}` shows the curve values and
// the game view's pixel at the cube's old place is no longer red; Stop restores the authored
// values; Edit + `timeline.preview on` + seek gives the same values; `scene.apply` on a held
// field is refused (`timeline-driven`). M1c: a roughness key on a mesh that stores no `params` moves
// the G-buffer's roughness; Stop returns the material value.
// A1-9: at the A0-6 scale (50 tracks / 10 000 keys / 100 fields) the output's frame intervals stay
// inside the 0026 budget while the clock runs, and hold / paused frames do not rebuild the view.
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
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
import { timingOn } from './perf';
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
/** M1c: no colour, no params: drawn with the material's values. */
const bare: Entity = testEntity({
  id: 'm1c-bare',
  name: 'Bare',
  transform: { t: [0, 1, 0], r: rot(), s: [0.5, 0.5, 0.5] },
  role: 'mesh',
  sub: 'cube',
  data: {},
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
      ops: [{ op: 'add', entities: [cube, bare, lamp, director('e2e-sample')] }],
      label: 'TL12 scene',
    });
    await live(applied.seq);

    // M1c: the roughness of the mesh that stores none, 0.1 -> 0.9 over frames 0..120
    await client.result('timeline.apply', {
      name: 'e2e-sample',
      ops: [
        {
          op: 'insert',
          path: ['tracks'],
          index: 0,
          value: {
            id: 'm1c',
            kind: 'property',
            binding: 'Bare',
            clips: [
              {
                id: 'm1c.clip',
                start: 0,
                duration: 48_000,
                curves: [
                  {
                    component: 'mesh',
                    property: 'params.roughness',
                    keys: [
                      { tick: 0, value: 0.1, interpolation: 'linear' },
                      { tick: 48_000, value: 0.9, interpolation: 'linear' },
                    ],
                  },
                ],
              },
            ],
          },
        },
      ],
      label: 'M1c roughness',
    });
    /** The G-buffer's roughness at the bare mesh (polled: the sample is a later frame's). */
    const expectRoughness = (want: number) =>
      expect
        .poll(
          () =>
            output.evaluate(async (w) => {
              const t = window.__renderRiffTest!;
              const p = window.__renderRiffStage3!.project(w, 'game')!;
              const size = t.graph.json()!.views.find((v) => v.name === 'game')!.renderSize;
              const x = Math.round(p.u * size.width) - 2;
              const y = Math.round(p.v * size.height) - 2;
              const box = { x, y, width: 5, height: 5 };
              return (await t.graph.sample('game', 'gbuffer.normal', box)).mean[2];
            }, bare.transform.t),
          { timeout: 30_000 },
        )
        .toBeCloseTo(want, 2);
    await expectRoughness(0.5);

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
    await expectRoughness(0.9);
    expect(isRed(await pixelAfter(s120.seq))).toBe(false);
    // halfway
    const s60 = await state('timeline.seek', { frame: 60 });
    await liveAt(s60.seq, 20, 3);
    await expectRoughness(0.5);
    await state('timeline.seek', { frame: 0 });
    await expectRoughness(0.1);

    // Stop (leave Play): live == authored again
    await client.result('commands.run', { id: 'play.toggle' });
    // Stop swaps the scene back: wait for the editor latest revision, then read
    const stopped = await client.result<SceneGetResult>('scene.get', { layer: 'authored' });
    const afterStop = await live(stopped.seq);
    expect(find(afterStop, 'tl12-cube').transform.t[0]).toBe(0.5);
    expect(intensityOf(find(afterStop, 'tl12-lamp'))).toBe(2);
    await expectRoughness(0.5);
    expect(find(stopped, 'm1c-bare').components.find((c) => c.type === 'mesh')!.data).toEqual({
      kind: 'cube',
    });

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

/** 0026 / RC3: a window inside the budget (p95 <= 2 vsync, 3+ vsync hitches <= 1 % of the frames). */
const withinBudget = (m: Measure) =>
  m.p95 <= TWO_VSYNC_FACTOR * m.vsync && m.over.length <= Math.ceil(m.ivs.length * 0.01);
/**
 * A control / treated pair passes when the treated window is inside the budget, or when its own
 * control is outside it (a degraded machine) and the treated window is no worse than that control.
 */
const pairPasses = (c: Measure, t: Measure) =>
  withinBudget(t) ||
  (!withinBudget(c) &&
    t.p95 <= 1.25 * c.p95 &&
    t.over.length <= c.over.length + Math.ceil(t.ivs.length * 0.01));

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

test('timeline: 50 tracks / 10 000 keys / 100 fields stay inside the frame budget; paused frames do not rebuild @timing', async () => {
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
    if (timingOn()) {
      const window8s = async () =>
        measure(
          await output.evaluate((ms) => window.__renderRiffTest!.timing.ticks(ms), BENCH_WINDOW_MS),
        );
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
    }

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
test('timeline: Edit Preview lays the gizmo on the shown pose of the selected entity; one selected entity stays inside the frame budget @timing', async () => {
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
    if (timingOn()) {
      const window8s = async () =>
        measure(
          await output.evaluate((ms) => window.__renderRiffTest!.timing.ticks(ms), BENCH_WINDOW_MS),
        );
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
    } else {
      await setSelected(true);
    }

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

// ---- C4: audio clock (decision 0037 §3, Test plan C4) -------------------------------------------
//
// The fixture `fixtures/audio/click-2s.wav` (scripts/gen-fixture-wav.mjs): 2 s, a click every
// 0.5 s. Background mode: the output's context uses `sinkId: {type: 'none'}` (the graph renders,
// nothing sounds). A test-only tap in the output page wraps `AudioNode.connect` (whatever connects
// to the context's destination also feeds an AnalyserNode) and `AudioBufferSourceNode.start` (the
// `when` / buffer offset of each source); a 5 ms poll finds each click onset in the analyser's
// time-domain data and dates it in context time. The timeline is built through the file (not the
// audio row UI).

const AUDIO_FIXTURE = join(
  dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'audio',
  'click-2s.wav',
);
const RES = 24_000;
/** Click k of the fixture sits at buffer second k * CLICK_EVERY. */
const CLICK_EVERY = 0.5;
const MARKER_SECONDS = 1;

const markerScript = [
  "import { defineComponent } from 'render-riff';",
  '',
  'export const Ca8aMarker = defineComponent({',
  "  id: 'ca8amarker',",
  '  events: {',
  '    hit(_self, _ctx, _arg, info) {',
  '      const g = globalThis as unknown as { __ca8aHits?: number[] };',
  '      (g.__ca8aHits ??= []).push(info.time);',
  '    },',
  '  },',
  '});',
  '',
].join('\n');

function audioTimeline(): TimelineAsset {
  const asset = createTimelineAsset(4 * RES);
  asset.audio = { file: 'audio/click-2s.wav', offset: 0 };
  asset.tracks = [
    {
      id: 'ev',
      kind: 'event',
      binding: 'Marker',
      markers: [{ id: 'm1', tick: MARKER_SECONDS * RES, event: 'hit' }],
    },
  ];
  return asset;
}

type ProbeStart = { when: number; offset: number; ctxAt: number; wall: number };
type ProbeOnset = { t: number; wall: number };
type Probe = {
  starts: ProbeStart[];
  stops: { when: number; ctxAt: number }[];
  onsets: ProbeOnset[];
  /** [context time, wall ms] of each poll. */
  pairs: [number, number][];
  sampleRate: number;
  outputLatency: number;
  polls: number;
};
type ProbeWindow = { __ca8aProbe?: Probe; __ca8aHits?: number[] };

/** Installs the tap in the output page (before the first source: the context is made lazily). */
function installProbe(): void {
  const w = window as unknown as ProbeWindow;
  if (w.__ca8aProbe) return;
  const probe: Probe = {
    starts: [],
    stops: [],
    onsets: [],
    pairs: [],
    sampleRate: 0,
    outputLatency: 0,
    polls: 0,
  };
  w.__ca8aProbe = probe;
  const wall = () => performance.timeOrigin + performance.now();
  const taps = new Map<BaseAudioContext, AnalyserNode>();
  const connect = AudioNode.prototype.connect as (this: AudioNode, ...a: unknown[]) => unknown;
  const tapOf = (ctx: BaseAudioContext): AnalyserNode => {
    let node = taps.get(ctx);
    if (node) return node;
    node = ctx.createAnalyser();
    node.fftSize = 8192;
    taps.set(ctx, node);
    const analyser = node;
    const buf = new Float32Array(analyser.fftSize);
    const sr = ctx.sampleRate;
    probe.sampleRate = sr;
    // an onset: the first sample at or above ONSET after 10 ms below it (the resampler's ringing
    // before a click stays far below ONSET)
    const quietRun = Math.round(sr * 0.01);
    setInterval(() => {
      const ct = ctx.currentTime;
      const at = wall();
      analyser.getFloatTimeDomainData(buf);
      probe.polls++;
      probe.outputLatency = (ctx as AudioContext).outputLatency ?? 0;
      probe.pairs.push([ct, at]);
      if (probe.pairs.length > 4000) probe.pairs.splice(0, 2000);
      const n = buf.length;
      for (let i = quietRun; i < n; i++) {
        if (Math.abs(buf[i]!) < 0.3) continue;
        let quiet = true;
        for (let j = i - quietRun; j < i; j++)
          if (Math.abs(buf[j]!) >= 0.3) {
            quiet = false;
            break;
          }
        if (quiet) {
          const t = ct - (n - i) / sr;
          // the same click seen by later polls (their estimates agree within a sample or two)
          if (!probe.onsets.some((o) => Math.abs(o.t - t) < 0.02))
            probe.onsets.push({ t, wall: at - (ct - t) * 1000 });
        }
        i += Math.round(sr * 0.02); // past this click
      }
    }, 5);
    return node;
  };
  AudioNode.prototype.connect = function (this: AudioNode, ...args: unknown[]) {
    const r = connect.apply(this, args);
    if (args[0] === this.context.destination && !(this instanceof AnalyserNode))
      connect.call(this, tapOf(this.context));
    return r;
  } as typeof AudioNode.prototype.connect;
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (
    this: AudioBufferSourceNode,
    when?: number,
    offset?: number,
    duration?: number,
  ) {
    probe.starts.push({
      when: when ?? 0,
      offset: offset ?? 0,
      ctxAt: this.context.currentTime,
      wall: wall(),
    });
    return duration === undefined
      ? start.call(this, when, offset)
      : start.call(this, when, offset, duration);
  };
  const stop = AudioScheduledSourceNode.prototype.stop;
  AudioScheduledSourceNode.prototype.stop = function (this: AudioScheduledSourceNode, when) {
    probe.stops.push({ when: when ?? 0, ctxAt: this.context.currentTime });
    return stop.call(this, when);
  };
}

/** The click onsets a source start must render: click k at `when + k * 0.5 s - offset`. */
const expectedOnsets = (s: ProbeStart, until: number): number[] => {
  const out: number[] = [];
  for (let k = 0; k * CLICK_EVERY < 2; k++) {
    const t = s.when + k * CLICK_EVERY - s.offset;
    if (k * CLICK_EVERY >= s.offset - 1e-9 && t <= until) out.push(t);
  }
  return out;
};

test('C4: the timeline audio renders in sync with the audio clock (AnalyserNode probe); markers fire once when passed, not on pause / seek', async () => {
  test.setTimeout(240_000);
  const { app, client } = await launchApiApp();
  const { editor, page: output, sketchRoot } = app.hook;
  const probe = () =>
    output.evaluate(() => (window as unknown as ProbeWindow).__ca8aProbe ?? null) as Promise<Probe>;
  const hits = () =>
    output.evaluate(() => (window as unknown as ProbeWindow).__ca8aHits?.length ?? 0);
  const state = (m: string, p?: object) => client.result<ApiTimelineState>(m, p);
  try {
    mkdirSync(join(sketchRoot, 'audio'), { recursive: true });
    writeFileSync(join(sketchRoot, 'audio', 'click-2s.wav'), readFileSync(AUDIO_FIXTURE));
    mkdirSync(join(sketchRoot, 'scripts'), { recursive: true });
    writeFileSync(join(sketchRoot, 'scripts', 'ca8amarker.ts'), markerScript);
    mkdirSync(join(sketchRoot, 'timelines'), { recursive: true });
    writeFileSync(
      join(sketchRoot, 'timelines', 'c4.timeline.json'),
      serializeTimelineFile(audioTimeline()),
    );
    await expect
      .poll(
        async () =>
          (
            await client.result<{ timelines: Array<{ name: string; status: string }> }>(
              'timeline.list',
            )
          ).timelines.find((t) => t.name === 'c4')?.status,
        { timeout: 30_000 },
      )
      .toBe('ok');
    await expect
      .poll(
        async () =>
          (await client.result<{ components: { id: string }[] }>('scripts.status')).components.some(
            (c) => c.id === 'ca8amarker',
          ),
        { timeout: 30_000 },
      )
      .toBe(true);

    await output.evaluate(installProbe);
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await output.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    const marker = testEntity({
      id: 'c4-marker',
      name: 'Marker',
      components: [{ id: 'mk', type: 'ca8amarker', data: {} }],
    });
    const applied = await client.result<SceneApplyResult>('scene.apply', {
      ops: [{ op: 'add', entities: [marker, director('c4')] }],
      label: 'C4 scene',
    });
    await client.result('scene.get', { layer: 'live', afterSeq: applied.seq });

    // Play (events fire in Play only); the director waits (playOnAwake false) until timeline.play
    await client.result('commands.run', { id: 'play.toggle' });
    await expect
      .poll(async () => (await state('timeline.state')).director?.timeline, { timeout: 30_000 })
      .toBe('c4');
    // the decode is done before the clock starts: the state leaves `loading`
    await expect
      .poll(async () => (await state('timeline.state')).audio?.state, { timeout: 30_000 })
      .toBe('silent');

    // the Show layout (its deck shows Elapsed, 0037 §7) for the whole run
    await toLayout(editor, 'show');
    const elapsed = editor.getByTestId('deck-elapsed-time');

    // ---- 1. Play from 0: clicks at when + k * 0.5; clock audio; 1 s of wall = 1 s of ticks
    await state('timeline.play');
    await expect.poll(async () => (await probe())?.starts.length ?? 0).toBeGreaterThan(0);
    const playing = await state('timeline.state');
    expect(playing).toMatchObject({ playing: true, clock: 'audio' });
    expect(playing.audio).toMatchObject({ state: 'silent', reason: 'background mode' });
    // two samples ~1 s apart, both past the start hold
    await new Promise((r) => setTimeout(r, 150));
    const a = await state('timeline.state');
    await new Promise((r) => setTimeout(r, 1000));
    const b = await state('timeline.state');
    expect(a.clock).toBe('audio');
    expect(b.clock).toBe('audio');
    const wallS = (b.evalAt! - a.evalAt!) / 1000;
    const tickS = (b.tick - a.tick) / RES;
    expect(Math.abs(tickS - wallS), `ticks ${tickS} s over ${wallS} s of wall`).toBeLessThan(0.05);
    expect(wallS).toBeGreaterThan(0.8);
    // the Show deck's Elapsed runs on the main director: the audio clock dot, live digits
    await expect(editor.getByTestId('deck-elapsed-clock')).toHaveAttribute('data-clock', 'audio');
    await expect(elapsed).toHaveText(/^\d{2}:\d{2}\.\d{2}$/);
    const shown = await elapsed.textContent();
    await expect.poll(() => elapsed.textContent(), { timeout: 2_000 }).not.toBe(shown);
    // the marker at 1.0 s has been passed once
    await expect.poll(hits, { timeout: 5_000 }).toBe(1);

    const p1 = await probe();
    const s1 = p1.starts[0]!;
    expect(s1.offset).toBeCloseTo(0, 6);
    // one render quantum + one display frame (0037 Test plan C4)
    const tolerance = 128 / p1.sampleRate + 1 / 60;
    const errors: string[] = [];
    const checkOnsets = (p: Probe, s: ProbeStart, until: number, label: string) => {
      const want = expectedOnsets(s, until);
      expect(want.length, `${label}: clicks expected`).toBeGreaterThan(0);
      // this source's sound only: the previous source stopped (5 ms ramp) before `when`, so an
      // onset of its clicks lies at least 5 ms before it
      const mine = p.onsets.filter((o) => o.t >= s.when - 0.004);
      const seen = JSON.stringify(p.onsets.map((o) => +o.t.toFixed(4)));
      for (const t of want) {
        const got = mine.filter((o) => Math.abs(o.t - t) < 0.04);
        expect(got.length, `${label}: one onset near ${t.toFixed(4)} (onsets ${seen})`).toBe(1);
        const err = got[0]!.t - t;
        errors.push(`${label} ${(err * 1000).toFixed(2)} ms`);
        expect(Math.abs(err), `${label}: onset at ${t.toFixed(4)} (onsets ${seen})`).toBeLessThan(
          tolerance,
        );
      }
    };
    // the clock follows the rendered audio: at b's evaluation (wall -> context time through the
    // nearest poll) the tick is the buffer position heard then (rendered minus the output latency)
    const near = p1.pairs.reduce((x, q) =>
      Math.abs(q[1] - b.evalAt!) < Math.abs(x[1] - b.evalAt!) ? q : x,
    );
    const ctxAtB = near[0] + (b.evalAt! - near[1]) / 1000;
    const heardPos = s1.offset + (ctxAtB - p1.outputLatency - s1.when);
    const clockErr = b.tick / RES - heardPos;
    errors.push(`clock vs heard audio ${(clockErr * 1000).toFixed(2)} ms`);
    expect(Math.abs(clockErr), `tick ${b.tick / RES} s, heard ${heardPos} s`).toBeLessThan(0.05);
    // clicks 0, 1, 2 (0.0 / 0.5 / 1.0 s) are rendered by now (more than 1.15 s of play)
    checkOnsets(p1, s1, s1.when + 1.05, 'play from 0');

    // ---- 2. pause, seek to 0.9 s: no marker call, no sound after the pause
    const paused = await state('timeline.pause');
    expect(paused.playing).toBe(false);
    const pausedCtx = (await probe()).pairs.at(-1)![0];
    const s09 = await state('timeline.seek', { seconds: 0.9 });
    expect(s09.tick).toBe(0.9 * RES);
    await new Promise((r) => setTimeout(r, 700));
    expect(await hits()).toBe(1);
    const p2 = await probe();
    expect(p2.starts.length, 'no source while paused').toBe(1);
    expect(
      p2.onsets.filter((o) => o.t > pausedCtx + 0.05).map((o) => o.t),
      'silent after the pause',
    ).toEqual([]);

    // ---- 3. play again from 0.9 s: the marker at 1.0 s fires a second time; click 2 at when + 0.1
    await state('timeline.play');
    await expect.poll(hits, { timeout: 5_000 }).toBe(2);
    await new Promise((r) => setTimeout(r, 300));
    const p3 = await probe();
    expect(p3.starts.length).toBe(2);
    const s3 = p3.starts[1]!;
    expect(s3.offset).toBeCloseTo(0.9, 3);
    checkOnsets(p3, s3, s3.when + 0.2, 'resume at 0.9 s');

    // ---- 4. a one-shot seek to 0.5 s while playing: the source restarts there (click 1 at when)
    const sought = await state('timeline.seek', { seconds: 0.5 });
    expect(sought.playing).toBe(true);
    await new Promise((r) => setTimeout(r, 1300));
    const p4 = await probe();
    expect(p4.starts.length).toBe(3);
    const s4 = p4.starts[2]!;
    expect(s4.offset).toBeCloseTo(CLICK_EVERY, 3);
    checkOnsets(p4, s4, s4.when + 1.05, 'seek to 0.5 s');
    // the seek fired nothing; passing 1.0 s again after it calls the marker once more
    expect(await hits()).toBe(3);
    const after = await state('timeline.state');
    expect(after.clock).toBe('audio');

    // ---- 5. Mute (CA5's `timeline.toggleMute`, 0037 §2.5): the analyser is silent while the
    // clock keeps running on the audio context (and the marker still fires); unmute: sound again.
    // The command needs a Timeline panel that shows the timeline (Production layout).
    await toLayout(editor, 'production');
    await client.result('commands.run', { id: 'panel.show', args: { id: 'timeline' } });
    const mute = async (muted: boolean) =>
      (
        await client.result<{ result: { ok: boolean; muted?: boolean; reason?: string } }>(
          'commands.run',
          { id: 'timeline.toggleMute', args: { name: 'c4', muted } },
        )
      ).result;
    await expect.poll(async () => (await mute(true)).ok, { timeout: 30_000 }).toBe(true);
    await expect
      .poll(async () => (await state('timeline.state')).audio?.muted ?? false, { timeout: 5_000 })
      .toBe(true);
    const mutedCtx = (await probe()).pairs.at(-1)![0];
    const hitsBeforeMuted = await hits();
    const startsBeforeMuted = (await probe()).starts.length;
    // from 0 again: a fresh source (gain 0) plays clicks 0..2 and passes the marker at 1.0 s
    expect((await state('timeline.seek', { seconds: 0 })).playing).toBe(true);
    await new Promise((r) => setTimeout(r, 150));
    const m1 = await state('timeline.state');
    await new Promise((r) => setTimeout(r, 1000));
    const m2 = await state('timeline.state');
    expect(m2).toMatchObject({ playing: true, clock: 'audio' });
    expect(m2.audio?.muted).toBe(true);
    const mWallS = (m2.evalAt! - m1.evalAt!) / 1000;
    const mTickS = (m2.tick - m1.tick) / RES;
    expect(Math.abs(mTickS - mWallS), `muted: ticks ${mTickS} s over ${mWallS} s`).toBeLessThan(
      0.05,
    );
    await expect.poll(hits, { timeout: 5_000 }).toBe(hitsBeforeMuted + 1);
    const pm = await probe();
    expect(pm.starts.length, 'the seek restarted the source while muted').toBe(
      startsBeforeMuted + 1,
    );
    // the 5 ms gain ramp is over well before mutedCtx + 0.05
    expect(
      pm.onsets.filter((o) => o.t > mutedCtx + 0.05).map((o) => o.t),
      'silent while muted',
    ).toEqual([]);
    // unmute, from 0 again: the clicks render at when + k * 0.5 as before
    expect((await mute(false)).ok).toBe(true);
    await expect
      .poll(async () => (await state('timeline.state')).audio?.muted ?? false, { timeout: 5_000 })
      .toBe(false);
    expect((await state('timeline.seek', { seconds: 0 })).playing).toBe(true);
    await new Promise((r) => setTimeout(r, 1300));
    const pu = await probe();
    expect(pu.starts.length).toBe(startsBeforeMuted + 2);
    checkOnsets(pu, pu.starts.at(-1)!, pu.starts.at(-1)!.when + 1.05, 'unmuted from 0');
    const hitsAtStop = await hits();
    expect(hitsAtStop).toBe(hitsBeforeMuted + 2);

    // ---- 6. Stop Play: the source stops, nothing renders afterwards
    await client.result('commands.run', { id: 'play.toggle' });
    await expect.poll(async () => (await probe()).stops.length).toBeGreaterThan(0);
    const stoppedCtx = (await probe()).pairs.at(-1)![0];
    await new Promise((r) => setTimeout(r, 1200));
    const p5 = await probe();
    expect(p5.onsets.filter((o) => o.t > stoppedCtx + 0.05).map((o) => o.t)).toEqual([]);
    expect(await hits()).toBe(hitsAtStop);
    // the measured onset errors (context time, rendered - scheduled) for the report / tuning
    console.log(
      `[C4] onset errors: ${errors.join(', ')}; tolerance ${(tolerance * 1000).toFixed(2)} ms`,
    );
  } finally {
    await app.close();
  }
});

// ---- 0037 §9: slice C frame budget ---------------------------------------------------------------
//
// A 5 min wav (written here, not committed) and 1000 markers: (1) opening the Timeline panel
// decodes the wav and computes its peaks in slices between frames; (2) Play runs on the audio clock
// with the marker pass every frame. Both stay inside the output's 0026 budget, judged the A1-9 way
// (RC3 pairs: the control is a paused window measured just before; thresholds unchanged). For (1)
// a retry bumps the wav's mtime, so the editor decodes and slices it again.

const LONG_SECONDS = 300;
const LONG_MARKERS = 1000;

/** `seconds` of 8 kHz mono 16-bit PCM: a 220 Hz tone whose level changes every second. */
function longWav(seconds: number): Buffer {
  const rate = 8000;
  const n = rate * seconds;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const level = 0.2 + 0.6 * ((Math.floor(i / rate) * 7) % 10) * 0.1;
    buf.writeInt16LE(
      Math.round(Math.sin((2 * Math.PI * 220 * i) / rate) * level * 32767),
      44 + i * 2,
    );
  }
  return buf;
}

function longTimeline(): TimelineAsset {
  const asset = createTimelineAsset(LONG_SECONDS * RES);
  asset.audio = { file: 'audio/long.wav', offset: 0 };
  asset.tracks = [
    {
      id: 'ev',
      kind: 'event',
      binding: 'Marker',
      markers: Array.from({ length: LONG_MARKERS }, (_, i) => ({
        id: `m${i}`,
        tick: Math.floor((i * LONG_SECONDS * RES) / LONG_MARKERS),
        event: 'hit',
      })),
    },
  ];
  return asset;
}

test('slice C: opening the panel on a 5 min wav and Play with audio + 1000 markers stay inside the frame budget @timing', async () => {
  test.setTimeout(300_000);
  const { app, client } = await launchApiApp();
  const { editor, page: output, sketchRoot } = app.hook;
  const state = () => client.result<ApiTimelineState>('timeline.state');
  const wavPath = join(sketchRoot, 'audio', 'long.wav');
  try {
    mkdirSync(join(sketchRoot, 'audio'), { recursive: true });
    writeFileSync(wavPath, longWav(LONG_SECONDS));
    mkdirSync(join(sketchRoot, 'scripts'), { recursive: true });
    writeFileSync(join(sketchRoot, 'scripts', 'ca8amarker.ts'), markerScript);
    mkdirSync(join(sketchRoot, 'timelines'), { recursive: true });
    writeFileSync(
      join(sketchRoot, 'timelines', 'long.timeline.json'),
      serializeTimelineFile(longTimeline()),
    );
    await expect
      .poll(
        async () =>
          (
            await client.result<{ timelines: Array<{ name: string; status: string }> }>(
              'timeline.list',
            )
          ).timelines.find((t) => t.name === 'long')?.status,
        { timeout: 30_000 },
      )
      .toBe('ok');
    await expect
      .poll(
        async () =>
          (await client.result<{ components: { id: string }[] }>('scripts.status')).components.some(
            (c) => c.id === 'ca8amarker',
          ),
        { timeout: 30_000 },
      )
      .toBe(true);
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await output.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    const marker = testEntity({
      id: 'long-marker',
      name: 'Marker',
      components: [{ id: 'mk', type: 'ca8amarker', data: {} }],
    });
    const applied = await client.result<SceneApplyResult>('scene.apply', {
      ops: [{ op: 'add', entities: [marker, director('long')] }],
      label: 'slice C budget scene',
    });
    await client.result('scene.get', { layer: 'live', afterSeq: applied.seq });
    await client.result('commands.run', { id: 'play.toggle' });
    await expect
      .poll(async () => (await state()).director?.timeline, { timeout: 30_000 })
      .toBe('long');
    await expect.poll(async () => (await state()).audio?.state, { timeout: 30_000 }).toBe('silent');
    await toLayout(editor, 'production');

    const window8s = async (during?: () => Promise<unknown>) => {
      const ticks = output.evaluate(
        (ms) => window.__renderRiffTest!.timing.ticks(ms),
        BENCH_WINDOW_MS,
      );
      if (during) await during();
      return measure(await ticks);
    };
    const settle = () => output.evaluate(() => window.__renderRiffTest!.timing.ticks(300));
    const verdict = (label: string, pairs: { control: Measure; treated: Measure }[]) =>
      expect(
        pairs.some((x) => pairPasses(x.control, x.treated)),
        `${label}: no pair inside the budget (load average ${loadavg()
          .map((x) => x.toFixed(1))
          .join(' ')}; every control over budget = the machine, otherwise slice C): ${pairs
          .map(
            (x, i) =>
              `#${i + 1} paused [${describeMeasure(x.control)}] treated [${describeMeasure(x.treated)}]`,
          )
          .join('; ')}`,
      ).toBe(true);
    const waveformPixels = () =>
      editor.getByTestId('timeline-audio-canvas').evaluate((cv: HTMLCanvasElement) => {
        const ctx = cv.getContext('2d')!;
        const row = ctx.getImageData(0, Math.floor(cv.height / 2), cv.width, 1).data;
        const px = (i: number) => `${row[i * 4]},${row[i * 4 + 1]},${row[i * 4 + 2]}`;
        const bg = px(cv.width - 1);
        let n = 0;
        for (let i = 0; i < cv.width; i++) if (px(i) !== bg) n++;
        return n;
      });

    // ---- 1. the Timeline panel opens on the 5 min wav: decode + sliced peaks in the editor
    const timing = timingOn(); // TS10: the paired-window sampling and its budget verdicts only when on
    const open: { control: Measure; treated: Measure }[] = [];
    if (timing) {
      for (let pair = 0; pair < 3; pair++) {
        await settle();
        const control = await window8s();
        console.log(
          `[CA8b] panel open pair ${pair + 1} control (paused) ${describeMeasure(control)}`,
        );
        const treated = await window8s(async () => {
          if (pair === 0)
            await client.result('commands.run', { id: 'panel.show', args: { id: 'timeline' } });
          else {
            // a new mtime: the editor's peaks cache (file + mtime) decodes and slices it again
            const t = new Date(Date.now() + pair * 1000);
            utimesSync(wavPath, t, t);
          }
        });
        console.log(
          `[CA8b] panel open pair ${pair + 1} treated (decode + peaks) ${describeMeasure(treated)}`,
        );
        expect(control.ivs.length).toBeGreaterThan(200);
        expect(treated.ivs.length).toBeGreaterThan(200);
        open.push({ control, treated });
        if (pairPasses(control, treated)) break;
      }
    } else {
      await client.result('commands.run', { id: 'panel.show', args: { id: 'timeline' } });
    }
    await expect.poll(waveformPixels, { timeout: 30_000 }).toBeGreaterThan(40);
    if (timing) verdict('panel open on a 5 min wav', open);

    // ---- 2. Play with the audio clock and 1000 markers (the panel open, its playhead moving)
    const play: { control: Measure; treated: Measure }[] = [];
    if (timing) {
      for (let pair = 0; pair < 3; pair++) {
        await client.result('timeline.pause');
        await settle();
        const control = await window8s();
        console.log(`[CA8b] play pair ${pair + 1} control (paused) ${describeMeasure(control)}`);
        await client.result('timeline.seek', { seconds: 10 + pair * 20 });
        await client.result('timeline.play');
        await settle();
        const treated = await window8s();
        const at = await state();
        console.log(
          `[CA8b] play pair ${pair + 1} treated (audio clock, markers) ${describeMeasure(treated)}, playhead ${at.seconds.toFixed(1)} s, clock ${at.clock}`,
        );
        expect(at).toMatchObject({ playing: true, clock: 'audio' });
        expect(control.ivs.length).toBeGreaterThan(200);
        expect(treated.ivs.length).toBeGreaterThan(200);
        play.push({ control, treated });
        if (pairPasses(control, treated)) break;
      }
    } else {
      // functional part only: Play on the audio clock, the marker pass runs (no sampling)
      await client.result('timeline.pause');
      await client.result('timeline.seek', { seconds: 10 });
      await client.result('timeline.play');
      await settle();
      await window8s();
      expect(await state()).toMatchObject({ playing: true, clock: 'audio' });
    }
    // the marker pass ran: 8 s at one marker per 0.3 s
    const fired = await output.evaluate(
      () => (window as unknown as ProbeWindow).__ca8aHits?.length ?? 0,
    );
    expect(fired).toBeGreaterThan(10);
    if (timing) verdict('Play with audio + 1000 markers', play);
  } finally {
    await app.close();
  }
});
