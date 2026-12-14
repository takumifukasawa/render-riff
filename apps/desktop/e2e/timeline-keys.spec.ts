// TBK7 (decision 0032, B2b acceptance 1-4): Inspector key markers and click-to-key end to end.
//  - Record off: `untracked` -> click -> track + clip + key in the file (`keyed`); seek ->
//    `animated` -> click -> key; click on `keyed` -> removed (track stays, U3 a); the notice's Undo
//    (Scene view) removes the key; the Inspector overlay shows the notice;
//  - Record on, X-only track: a typed X edit keys that frame, the marker is `keyed` there, and a
//    click elsewhere keys X only (U2 b);
//  - a param row with a track keys / removes like `K` (U4 b);
//  - `commands.run timeline.keyField` gives the same file result as the click;
//  - the output frame budget with the key-marker Inspector open on a timeline-driven selection.
//  - RK3: the same budget with the Inspector visible and 31 marker rows, in Edit Preview play and scrub.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type { Entity } from '@render-riff/scene';
import { createTimelineAsset, serializeTimelineFile } from '@render-riff/timeline';
import type { TimelineAsset, TimelineTrack } from '@render-riff/timeline';
import type { SceneApplyResult, SceneGetResult } from '../src/shared/api/methods-document';
import type { ApiTimelineState, TimelineGetResult } from '../src/shared/api/methods-timeline';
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
import { expect, test } from './fixtures';
import { rot, testEntity } from '../../../packages/scene/src/test-builders';
import { activateTab, toLayout } from './ui';

const TPF = 400; // ticks per display frame (24000 ticks/s at 60 fps)
const ID = 'tbk7-cube';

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

const key = (frame: number, value: number) => ({
  tick: frame * TPF,
  value,
  interpolation: 'linear' as const,
});

type Kind = 'empty' | 'x-only' | 'param';
/** empty: no track; x-only: the cube's x keyed at frames 0 / 60 / 120; param: a `fullpass.p0` track. */
function fileOf(kind: Kind): string {
  const asset = createTimelineAsset(240 * TPF);
  if (kind === 'x-only')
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
                keys: [key(0, -1), key(60, 0.5), key(120, -1)],
              },
            ],
          },
        ],
      },
    ];
  if (kind === 'param')
    asset.tracks = [
      {
        id: 'p0-track',
        kind: 'param',
        param: 'fullpass.p0',
        clips: [
          {
            id: 'pc1',
            start: 0,
            duration: asset.duration,
            curves: [{ keys: [key(0, 0.25), key(60, 0.75)] }],
          },
        ],
      } as TimelineTrack,
    ];
  return serializeTimelineFile(asset);
}

type Curve = { property: string; channel: number; keys: Array<{ tick: number; value: number }> };
const propTracks = (a: TimelineAsset) =>
  a.tracks.filter((t): t is Extract<TimelineTrack, { kind: 'property' }> => t.kind === 'property');
const curvesOf = (a: TimelineAsset, property: string): Curve[] =>
  propTracks(a).flatMap((t) =>
    t.clips.flatMap((c) => c.curves.filter((cv) => cv.property === property) as Curve[]),
  );
/** channel -> key ticks of a property (sorted by channel). */
const shapeOf = (a: TimelineAsset, property: string) =>
  curvesOf(a, property)
    .map((c) => ({ channel: c.channel, ticks: c.keys.map((k) => k.tick) }))
    .sort((x, y) => x.channel - y.channel);

async function setup(name: string, kind: Kind) {
  const launched = await launchApiApp();
  const { client } = launched;
  const { editor, page: output, sketchRoot } = launched.app.hook;
  const file = join(sketchRoot, 'timelines', `${name}.timeline.json`);
  mkdirSync(join(sketchRoot, 'timelines'), { recursive: true });
  writeFileSync(file, fileOf(kind));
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
    ops: [{ op: 'add', entities: [cube, director(name)] }],
    label: 'TBK7 scene',
  });
  const state = (m: string, p?: object) => client.result<ApiTimelineState>(m, p);
  const live = (afterSeq?: number | null) =>
    client.result<SceneGetResult>('scene.get', {
      layer: 'live',
      ...(afterSeq == null ? {} : { afterSeq }),
    });
  const asset = async () => {
    const g = await client.result<TimelineGetResult>('timeline.get', { name });
    if (g.status !== 'ok') throw new Error(`timeline ${name}: ${g.status}`);
    return g.timeline as TimelineAsset;
  };
  const onDisk = () => JSON.parse(readFileSync(file, 'utf8')) as TimelineAsset;
  await live(applied.seq);
  return { ...launched, editor, output, file, state, live, asset, onDisk, name };
}
type Ctx = Awaited<ReturnType<typeof setup>>;

async function selectCube(editor: Page) {
  await activateTab(editor, 'Hierarchy');
  await editor.getByTestId(`hierarchy-row-${ID}`).click();
  await activateTab(editor, 'Inspector');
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

const marker = (c: Ctx, id: string) => c.editor.getByTestId(id);
const POS = 'inspector-key-transform-position';

/** The playhead at `frame`: one seek, then wait for the state to show it (no re-issuing). */
async function seek(c: Ctx, frame: number) {
  const s = await c.state('timeline.seek', { frame });
  await c.live(s.seq);
  await expect
    .poll(
      async () => {
        const at = await c.state('timeline.state');
        return at.frame === frame && at.seq !== null;
      },
      { timeout: 30_000 },
    )
    .toBe(true);
}

test('timeline keys: one seek issued right after Edit Preview turned on is not lost (RK2 seekTick)', async () => {
  test.setTimeout(120_000);
  const c = await setup('tbk0', 'empty');
  try {
    await selectCube(c.editor);
    await showTimeline(c); // Preview turns on here
    await seek(c, 30); // the very first seek, issued once
    expect((await c.state('timeline.state')).frame).toBe(30);
  } finally {
    await c.app.close();
  }
});

test('timeline keys: untracked -> click -> track + clip + key; animated -> click; keyed -> click removes (track stays); Undo', async () => {
  test.setTimeout(300_000);
  const c = await setup('tbk7a', 'empty');
  const { app, client, editor } = c;
  try {
    await selectCube(editor);
    await showTimeline(c);
    const authoredBefore = (await client.result<SceneGetResult>('scene.get', { layer: 'authored' }))
      .scene;

    // ---- untracked at frame 0: a click makes track + clip + a key on every channel
    await expect(marker(c, POS)).toHaveAttribute('data-state', 'untracked', { timeout: 30_000 });
    await expect(marker(c, POS)).not.toHaveAttribute('data-blocked', /.+/);
    expect((await c.asset()).tracks).toHaveLength(0);
    await marker(c, POS).click();
    await expect.poll(async () => (await c.asset()).tracks.length, { timeout: 30_000 }).toBe(1);
    const made = await c.asset();
    expect(propTracks(made)[0]!.clips).toHaveLength(1);
    expect(shapeOf(made, 'transform.t')).toEqual([
      { channel: 0, ticks: [0] },
      { channel: 1, ticks: [0] },
      { channel: 2, ticks: [0] },
    ]);
    expect(curvesOf(made, 'transform.t')[0]!.keys[0]!.value).toBe(0.5); // the value shown
    await expect(marker(c, POS)).toHaveAttribute('data-state', 'keyed');
    await expect.poll(() => shapeOf(c.onDisk(), 'transform.t').length, { timeout: 30_000 }).toBe(3);
    await expect(editor.getByTestId('inspector-key-notice')).toBeVisible();
    // a click never writes the scene (U1 a)
    expect((await client.result<SceneGetResult>('scene.get', { layer: 'authored' })).scene).toEqual(
      authoredBefore,
    );

    // ---- seek: animated (a track, no key at the tick) -> click keys the playhead frame
    await seek(c, 30);
    await expect(marker(c, POS)).toHaveAttribute('data-state', 'animated');
    await marker(c, POS).click();
    await expect(marker(c, POS)).toHaveAttribute('data-state', 'keyed');
    await expect
      .poll(async () => shapeOf(await c.asset(), 'transform.t')[0]!.ticks, { timeout: 30_000 })
      .toEqual([0, 30 * TPF]);
    expect(shapeOf(await c.asset(), 'transform.t').map((s) => s.ticks)).toEqual([
      [0, 30 * TPF],
      [0, 30 * TPF],
      [0, 30 * TPF],
    ]);

    // ---- keyed -> click removes the key; the clip and track stay (U3 a)
    await marker(c, POS).click();
    await expect(marker(c, POS)).toHaveAttribute('data-state', 'animated');
    await expect
      .poll(async () => shapeOf(await c.asset(), 'transform.t')[0]!.ticks, { timeout: 30_000 })
      .toEqual([0]);
    const afterRemove = await c.asset();
    expect(afterRemove.tracks).toHaveLength(1);
    expect(propTracks(afterRemove)[0]!.clips).toHaveLength(1);
    await expect
      .poll(() => shapeOf(c.onDisk(), 'transform.t')[0]!.ticks, { timeout: 30_000 })
      .toEqual([0]);

    // ---- Record off: the notice's Undo (Scene view) removes the key just made
    await seek(c, 60);
    await expect(marker(c, POS)).toHaveAttribute('data-state', 'animated');
    await marker(c, POS).click();
    await expect
      .poll(async () => shapeOf(await c.asset(), 'transform.t')[0]!.ticks, { timeout: 30_000 })
      .toEqual([0, 60 * TPF]);
    await expect(editor.getByTestId('inspector-key-notice')).toContainText('f60');
    await activateTab(editor, 'Scene view');
    await expect(editor.getByTestId('scene-view-key-notice')).toBeVisible();
    await editor.getByTestId('scene-view-key-undo').click();
    await expect
      .poll(async () => shapeOf(await c.asset(), 'transform.t')[0]!.ticks, { timeout: 30_000 })
      .toEqual([0]);
    await expect
      .poll(() => shapeOf(c.onDisk(), 'transform.t')[0]!.ticks, { timeout: 30_000 })
      .toEqual([0]);
    await activateTab(editor, 'Inspector');
    await expect(marker(c, POS)).toHaveAttribute('data-state', 'animated');
  } finally {
    await app.close();
  }
});

test('timeline keys: after an X-only record the marker is keyed there; a click elsewhere keys X only (U2 b)', async () => {
  test.setTimeout(300_000);
  const c = await setup('tbk7b', 'x-only');
  const { app, editor } = c;
  try {
    await selectCube(editor);
    await showTimeline(c);
    await setRecord(c, true);
    await seek(c, 30);
    await expect(marker(c, POS)).toHaveAttribute('data-state', 'animated');
    const px = editor.getByTestId('inspector-transform-position-x');
    await expect(px).not.toBeDisabled();
    await px.click();
    await editor.keyboard.press('ControlOrMeta+a');
    await editor.keyboard.type('1.25');
    await editor.keyboard.press('Enter');
    await expect
      .poll(async () => shapeOf(await c.asset(), 'transform.t')[0]!.ticks.length, {
        timeout: 30_000,
      })
      .toBe(4);
    await expect(marker(c, POS)).toHaveAttribute('data-state', 'keyed');

    // elsewhere (Record off, so the click is the only writer): X only, no Y / Z curve appears
    await setRecord(c, false);
    await seek(c, 90);
    await expect(marker(c, POS)).toHaveAttribute('data-state', 'animated');
    await marker(c, POS).click();
    await expect
      .poll(async () => shapeOf(await c.asset(), 'transform.t')[0]!.ticks, { timeout: 30_000 })
      .toEqual([0, 30, 60, 90, 120].map((f) => f * TPF));
    const shape = shapeOf(await c.asset(), 'transform.t');
    expect(shape.map((s) => s.channel)).toEqual([0]);
    await expect(marker(c, POS)).toHaveAttribute('data-state', 'keyed');
    await expect
      .poll(() => shapeOf(c.onDisk(), 'transform.t')[0]!.ticks.length, { timeout: 30_000 })
      .toBe(5);
  } finally {
    await app.close();
  }
});

test('timeline keys: a param row with a track keys and removes; timeline.keyField gives the same file result', async () => {
  test.setTimeout(300_000);
  const c = await setup('tbk7c', 'param');
  const { app, client, editor } = c;
  try {
    // nothing selected: the global param rows are listed only then (decision 0034)
    await activateTab(editor, 'Inspector');
    await showTimeline(c);

    // ---- the param row (a track exists): animated at frame 30 -> click keys -> click removes
    const param = 'param-key-fullpass-p0';
    await seek(c, 30);
    await expect(marker(c, param)).toHaveAttribute('data-state', 'animated', { timeout: 30_000 });
    const paramTicks = async () =>
      (
        (await c.asset()).tracks.find((t) => t.kind === 'param') as TimelineTrack & {
          clips: Array<{ curves: Array<{ keys: Array<{ tick: number }> }> }>;
        }
      ).clips[0]!.curves[0]!.keys.map((k) => k.tick);
    expect(await paramTicks()).toEqual([0, 60 * TPF]);
    await marker(c, param).click();
    await expect.poll(paramTicks, { timeout: 30_000 }).toEqual([0, 30 * TPF, 60 * TPF]);
    await expect(marker(c, param)).toHaveAttribute('data-state', 'keyed');
    await marker(c, param).click();
    await expect.poll(paramTicks, { timeout: 30_000 }).toEqual([0, 60 * TPF]);
    expect((await c.asset()).tracks.filter((t) => t.kind === 'param')).toHaveLength(1);

    // the transform marker below is the cube's own row: select it now (the globals above need nothing selected)
    await selectCube(editor);

    // ---- commands.run timeline.keyField: the same file result as the marker click (frame 30)
    const answer = await client.result<{ action: string; tick: number; frame: number }>(
      'commands.run',
      {
        id: 'timeline.keyField',
        args: {
          entity: ID,
          path: ['transform', 't'],
          director: { entity: `${c.name}-director`, component: 'dir' },
          frame: 30,
        },
      },
    );
    expect(JSON.stringify(answer)).toContain('add');
    await expect
      .poll(async () => shapeOf(await c.asset(), 'transform.t'), { timeout: 30_000 })
      .toEqual([0, 1, 2].map((channel) => ({ channel, ticks: [30 * TPF] })));
    expect(curvesOf(await c.asset(), 'transform.t')[0]!.keys[0]!.value).toBe(0.5);
    // the playhead is still at frame 30: the marker follows the API edit
    await expect(marker(c, POS)).toHaveAttribute('data-state', 'keyed');
    await client.result('commands.run', {
      id: 'timeline.removeFieldKey',
      args: {
        entity: ID,
        path: ['transform', 't'],
        director: { entity: `${c.name}-director`, component: 'dir' },
        frame: 30,
      },
    });
    await expect
      .poll(async () => curvesOf(await c.asset(), 'transform.t').flatMap((cv) => cv.keys).length, {
        timeout: 30_000,
      })
      .toBe(0);
    await expect
      .poll(() => curvesOf(c.onDisk(), 'transform.t').flatMap((cv) => cv.keys).length, {
        timeout: 30_000,
      })
      .toBe(0);
  } finally {
    await app.close();
  }
});

// ---- output frame budget with the marker Inspector open (0032 §3, the TBR2 method) --------------

const BENCH_WINDOW_MS = 8000;
const BENCH_TRACKS = 50;
const KEYS_PER_CURVE = 100;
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
const describeMeasure = (m: Measure) =>
  `frames ${m.ivs.length}, vsync ${m.vsync.toFixed(1)} ms, p95 ${m.p95.toFixed(1)} ms, max ${m.max.toFixed(1)} ms, over 2.5 vsync ${m.over.length}`;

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

/**
 * RK3 (review B2b M2 / L7): 0032 §3 names 30 marker rows; a plain cube's Inspector (selection only,
 * decision 0034) has 3 transform marker rows, and the core components (light, orbit, follow) have no
 * recordable props. bench-0 is therefore a cube carrying a project-script component `benchprops`
 * with 28 numeric props (scripts/benchprops.ts, written into the e2e sketch root): 31 rows.
 */
const BENCH_PROPS = 28;
const benchPropsScript = [
  "import { defineComponent, prop } from 'render-riff';",
  '',
  'export const BenchProps = defineComponent({',
  "  id: 'benchprops',",
  `  props: { ${Array.from({ length: BENCH_PROPS }, (_, i) => `p${i}: prop.number({ default: ${i} })`).join(', ')} },`,
  '});',
  '',
].join('\n');
const richEntity = (): Entity =>
  testEntity({
    id: 'bench-0',
    name: 'B0',
    transform: { t: [-2, -1, 0], r: rot(), s: [0.2, 0.2, 0.2] },
    role: 'mesh',
    sub: 'cube',
    data: { color: [0.2, 0.6, 1] },
    components: [{ id: 'bp', type: 'benchprops', data: {} }],
  });

/** Launch the app with the 50-track bench timeline (a `timeline.play` running in Edit Preview). */
async function startBench(rich: boolean) {
  const launched = await launchApiApp();
  const { app, client } = launched;
  const { editor, page: output, sketchRoot } = app.hook;
  try {
    mkdirSync(join(sketchRoot, 'timelines'), { recursive: true });
    writeFileSync(
      join(sketchRoot, 'timelines', 'bench.timeline.json'),
      serializeTimelineFile(benchTimeline()),
    );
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
    if (rich) {
      mkdirSync(join(sketchRoot, 'scripts'), { recursive: true });
      writeFileSync(join(sketchRoot, 'scripts', 'benchprops.ts'), benchPropsScript);
      await expect
        .poll(
          async () =>
            (
              await client.result<{ components: { id: string }[]; diagnostics: { load: number } }>(
                'scripts.status',
              )
            ).components.some((c) => c.id === 'benchprops'),
          { timeout: 30_000 },
        )
        .toBe(true);
    }
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await output.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    const entities = Array.from({ length: BENCH_TRACKS }, (_, i) =>
      i === 0 && rich
        ? richEntity()
        : testEntity({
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
    const applied = await client.result<SceneApplyResult>('scene.apply', {
      ops: [{ op: 'add', entities: [...entities, director('bench')] }],
    });
    await client.result('scene.get', { layer: 'live', afterSeq: applied.seq });
    await expect
      .poll(async () => (await client.result<ApiTimelineState>('timeline.state')).director !== null)
      .toBe(true);
    await toLayout(editor, 'production');
    await client.result('commands.run', { id: 'panel.show', args: { id: 'timeline' } });
    await activateTab(editor, 'Scene view');
    await expect
      .poll(() => editor.getByTestId('scene-view').getAttribute('data-status'), { timeout: 30_000 })
      .toBe('live');
    await client.result('timeline.preview', { on: true });
    await client.result('timeline.play');
    return { ...launched, editor, output };
  } catch (e) {
    await app.close();
    throw e;
  }
}
type Bench = Awaited<ReturnType<typeof startBench>>;

// same thresholds / pair rule as the TBR2 test in timeline.spec.ts
const withinBudget = (m: Measure) =>
  m.p95 <= TWO_VSYNC_FACTOR * m.vsync && m.over.length <= Math.ceil(m.ivs.length * 0.01);
const pairPasses = (ctl: Measure, t: Measure) =>
  withinBudget(t) ||
  (!withinBudget(ctl) &&
    t.p95 <= 1.25 * ctl.p95 &&
    t.over.length <= ctl.over.length + Math.ceil(t.ivs.length * 0.01));
const settleOutput = (b: Bench) =>
  b.output.evaluate(() => window.__renderRiffTest!.timing.ticks(500));

test('timeline keys: the output frame budget holds with the key-marker Inspector open on a timeline-driven selection', async () => {
  test.setTimeout(300_000);
  const b = await startBench(false);
  const { app, editor, output } = b;
  try {
    const markersShown = () => editor.locator('button[data-slot=key-marker]').count();
    const setSelected = async (on: boolean) => {
      await activateTab(editor, 'Hierarchy');
      if (on) await editor.getByTestId('hierarchy-row-bench-0').click();
      else await editor.getByTestId('hierarchy-tree').dispatchEvent('pointerdown', { button: 0 });
      await activateTab(editor, 'Inspector');
      await activateTab(editor, 'Scene view');
      await expect
        .poll(() => editor.getByTestId('scene-view').getAttribute('data-status'), {
          timeout: 30_000,
        })
        .toBe('live');
      await settleOutput(b);
    };
    const window8s = async () =>
      measure(
        await output.evaluate((ms) => window.__renderRiffTest!.timing.ticks(ms), BENCH_WINDOW_MS),
      );
    const pairs: { control: Measure; treated: Measure; markers: number }[] = [];
    await settleOutput(b);
    for (let pair = 0; pair < 3; pair++) {
      if (pair > 0) await setSelected(false);
      const control = await window8s();
      console.log(`[tbk7] pair ${pair + 1} nothing selected ${describeMeasure(control)}`);
      await setSelected(true);
      // the Inspector is mounted (hidden tab) with the markers of the selected, driven entity
      const markers = await markersShown();
      const treated = await window8s();
      console.log(
        `[tbk7] pair ${pair + 1} one selected, ${markers} markers in the DOM ${describeMeasure(treated)}`,
      );
      expect(control.ivs.length).toBeGreaterThan(200);
      expect(treated.ivs.length).toBeGreaterThan(200);
      pairs.push({ control, treated, markers });
      if (pairPasses(control, treated)) break;
    }
    expect(
      pairs.some((x) => pairPasses(x.control, x.treated)),
      `no pair inside the budget (load average ${loadavg()
        .map((x) => x.toFixed(1))
        .join(' ')}): ${pairs
        .map(
          (x, i) =>
            `#${i + 1} none [${describeMeasure(x.control)}] one (${x.markers} markers) [${describeMeasure(x.treated)}]`,
        )
        .join('; ')}`,
    ).toBe(true);
    expect(pairs.at(-1)!.markers).toBeGreaterThan(0);
  } finally {
    await app.close();
  }
});

// ---- RK3: Inspector visible, ~30 painted marker rows, Edit Preview playback and scrub -----------

const SCRUB_HZ = 30;
/** Editor renderer frame intervals (ms) over a window: a rAF loop in the editor page. */
const editorFrames = (editor: Page, ms: number): Promise<number[]> =>
  editor.evaluate(
    (window_ms) =>
      new Promise<number[]>((resolve) => {
        const ts: number[] = [];
        const t0 = performance.now();
        const tick = (t: number) => {
          ts.push(t);
          if (t - t0 < window_ms) requestAnimationFrame(tick);
          else resolve(ts.slice(1).map((x, i) => x - ts[i]!));
        };
        requestAnimationFrame(tick);
      }),
    ms,
  );
const describeEditor = (ivs: number[]) => {
  const sorted = [...ivs].sort((a, b) => a - b);
  return `editor frames ${ivs.length}, median ${medianOf(ivs).toFixed(1)} ms, p95 ${sorted[Math.floor(sorted.length * 0.95)]?.toFixed(1)} ms, max ${sorted.at(-1)?.toFixed(1)} ms`;
};

test('timeline keys: the output frame budget holds with the Inspector visible, ~30 painted marker rows, in Edit Preview playback and while scrubbing', async () => {
  test.setTimeout(420_000);
  const b = await startBench(true);
  const { app, client, editor, output } = b;
  try {
    const visibleMarkers = () =>
      editor.locator('button[data-slot=key-marker]').evaluateAll(
        (els) =>
          els.filter((e) => {
            const r = e.getBoundingClientRect();
            const cs = getComputedStyle(e);
            return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden';
          }).length,
      );
    // Production: Inspector has its own group (right), so it stays in front while Scene view /
    // Timeline are visible in the centre. Hierarchy (left) is only used for the selection.
    const select = async (on: boolean) => {
      await activateTab(editor, 'Hierarchy');
      if (on) await editor.getByTestId('hierarchy-row-bench-0').click();
      else await editor.getByTestId('hierarchy-tree').dispatchEvent('pointerdown', { button: 0 });
      await activateTab(editor, 'Inspector');
      if (on) {
        await expect(editor.locator('button[data-slot=key-marker]').first()).toBeVisible();
        await expect
          .poll(visibleMarkers, {
            timeout: 15_000,
            message: `inspector testids: ${(await editor.locator('[data-testid^=inspector-]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')))).join(' ')}\nvisible marker rows: ${(await editor.locator('button[data-slot=key-marker]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')))).join(' ')}`,
          })
          .toBeGreaterThanOrEqual(30);
      }
      await expect
        .poll(() => editor.getByTestId('scene-view').getAttribute('data-status'), {
          timeout: 30_000,
        })
        .toBe('live');
      await settleOutput(b);
    };
    /** One 8 s window; `scrub` drives timeline.seek at ~30 Hz meanwhile (paused, Edit Preview). */
    const window8s = async (scrub: boolean) => {
      let run = scrub;
      const driver = (async () => {
        let f = 0;
        while (run) {
          f = (f + 7) % 240;
          await client.result('timeline.seek', { frame: f });
          await new Promise((r) => setTimeout(r, 1000 / SCRUB_HZ));
        }
      })();
      const editorP = editorFrames(editor, BENCH_WINDOW_MS);
      const out = measure(
        await output.evaluate((ms) => window.__renderRiffTest!.timing.ticks(ms), BENCH_WINDOW_MS),
      );
      const ed = await editorP;
      run = false;
      await driver;
      return { out, ed };
    };
    type Pair = {
      control: Measure;
      treated: Measure;
      controlEditor: number[];
      treatedEditor: number[];
      markers: number;
    };
    const runCase = async (name: 'play' | 'scrub') => {
      if (name === 'scrub') await client.result('timeline.pause');
      else await client.result('timeline.play');
      const scrub = name === 'scrub';
      await settleOutput(b);
      const pairs: Pair[] = [];
      for (let pair = 0; pair < 3; pair++) {
        await select(false);
        const c = await window8s(scrub);
        await select(true);
        const markers = await visibleMarkers();
        const t = await window8s(scrub);
        console.log(
          `[rk3] ${name} pair ${pair + 1} none [${describeMeasure(c.out)}] [${describeEditor(c.ed)}]; one, ${markers} visible markers [${describeMeasure(t.out)}] [${describeEditor(t.ed)}]`,
        );
        expect(c.out.ivs.length).toBeGreaterThan(200);
        expect(t.out.ivs.length).toBeGreaterThan(200);
        pairs.push({
          control: c.out,
          treated: t.out,
          controlEditor: c.ed,
          treatedEditor: t.ed,
          markers,
        });
        if (pairPasses(c.out, t.out)) break;
      }
      expect(
        pairs.some((x) => pairPasses(x.control, x.treated)),
        `${name}: no pair inside the budget (load average ${loadavg()
          .map((x) => x.toFixed(1))
          .join(' ')}): ${pairs
          .map(
            (x, i) =>
              `#${i + 1} none [${describeMeasure(x.control)}] [${describeEditor(x.controlEditor)}] one (${x.markers} markers) [${describeMeasure(x.treated)}] [${describeEditor(x.treatedEditor)}]`,
          )
          .join('; ')}`,
      ).toBe(true);
      expect(pairs.at(-1)!.markers).toBeGreaterThanOrEqual(30);
    };
    await runCase('play');
    await runCase('scrub');
  } finally {
    await app.close();
  }
});
