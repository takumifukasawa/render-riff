// AT5 (decision 0036 test plan): adding tracks in two steps, end to end. The toolbar `+ Track`
// picker adds an entity (Enter on the search) and opens its row's property picker; a param leaf
// adds a param track; the row `+` adds properties; Remove on an empty row; the empty row of a
// `+ Track`-made entity survives its last real track, a marker-made one does not; and the output
// frame budget (TBR2 paired-window method, thresholds as timeline-keys.spec) with the picker open.
import { mkdirSync, writeFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type { Entity } from '@render-riff/scene';
import { createTimelineAsset, serializeTimelineFile } from '@render-riff/timeline';
import type { TimelineAsset, TimelineTrack } from '@render-riff/timeline';
import type { SceneApplyResult } from '../src/shared/api/methods-document';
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
import { activateTab, dockTab } from './ui';

const NAME = 'at5';
const TPF = 400; // ticks per display frame (24000 ticks/s at 60 fps)
const mesh = (id: string, name: string, x: number): Entity =>
  testEntity({
    id,
    name,
    transform: { t: [x, 0, 0], r: rot(), s: [1, 1, 1] },
    role: 'mesh',
    sub: 'cube',
    data: { color: [1, 0, 0] },
  });
const cube = mesh('at5-cube', 'Cube', 0.5);
const ball = mesh('at5-ball', 'Ball', -0.5);
const director: Entity = testEntity({
  id: 'at5-director',
  name: 'Director',
  components: [
    {
      id: 'dir',
      type: 'timelineDirector',
      data: { timeline: NAME, playOnAwake: false, wrap: 'hold' },
    },
  ],
});

/** A real (marker-style) track: the cube's x keyed at frames 0 / 60, no placeholder. */
function xTrack(): TimelineTrack {
  return {
    id: 'cube-x',
    kind: 'property',
    binding: 'Cube',
    clips: [
      {
        id: 'c1',
        start: 0,
        duration: 240 * TPF,
        curves: [
          {
            property: 'transform.t',
            channel: 0,
            keys: [
              { tick: 0, value: 0, interpolation: 'linear' as const },
              { tick: 60 * TPF, value: 1, interpolation: 'linear' as const },
            ],
          },
        ],
      },
    ],
  };
}

/**
 * RA1 (review S5): empty entities that push the `+ Track` picker past the kit's windowing threshold
 * (TreePicker `WINDOW_MIN` = 80 rows), so the frame budget covers the windowed list.
 */
const PROP_COUNT = 120;
const props = (): Entity[] =>
  Array.from({ length: PROP_COUNT }, (_, i) =>
    testEntity({ id: `at5-prop-${i}`, name: `Prop ${String(i + 1).padStart(3, '0')}` }),
  );

async function setup(tracks: TimelineTrack[], stage3 = false, extra: Entity[] = []) {
  const launched = await launchApiApp();
  const { app, client } = launched;
  const { editor, page: output, sketchRoot } = app.hook;
  try {
    const asset = createTimelineAsset(240 * TPF);
    asset.tracks = tracks;
    mkdirSync(join(sketchRoot, 'timelines'), { recursive: true });
    writeFileSync(
      join(sketchRoot, 'timelines', `${NAME}.timeline.json`),
      serializeTimelineFile(asset),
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
    if (stage3) {
      await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
      await output.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
        timeout: 30_000,
      });
    }
    await client.result<SceneApplyResult>('scene.apply', {
      ops: [{ op: 'add', entities: [cube, ball, director, ...extra] }],
      label: 'AT5 scene',
    });
    await expect
      .poll(async () => (await client.result<ApiTimelineState>('timeline.state')).director !== null)
      .toBe(true);
    await client.result('commands.run', { id: 'panel.show', args: { id: 'timeline' } });
    await expect(editor.getByTestId('timeline-add-track')).toBeVisible({ timeout: 30_000 });
    const file = async (): Promise<TimelineAsset> => {
      const g = await client.result<TimelineGetResult>('timeline.get', { name: NAME });
      if (g.status !== 'ok') throw new Error(`timeline ${NAME}: ${g.status}`);
      return g.timeline as TimelineAsset;
    };
    const tracks_ = async () => (await file()).tracks;
    /** `binding / kind` per track, a clipless property track as `Cube (empty)`. */
    const shape = async () =>
      (await tracks_()).map((t) =>
        t.kind === 'param'
          ? `param ${t.param}`
          : t.kind === 'property'
            ? `${t.binding}${t.clips.length === 0 ? ' (empty)' : ` [${[...new Set(t.clips.flatMap((c) => c.curves.map((cv) => cv.property)))].join(',')}]`}`
            : t.kind,
      );
    return { ...launched, editor, output, file, shape };
  } catch (e) {
    await app.close();
    throw e;
  }
}

const picker = (e: Page) => e.getByTestId('timeline-add-track-picker');
const rowOf = (e: Page, id: string) => e.getByTestId(`timeline-row-${id}`);

/** `+ Track`, type `query`, Enter: adds the first match. */
async function addEntity(editor: Page, query: string) {
  await editor.getByTestId('timeline-add-track').click();
  await expect(picker(editor)).toBeVisible();
  // the query is kept for the session: replace it
  const search = editor.getByTestId('timeline-add-track-picker-search');
  await search.fill(query);
  await expect.poll(() => search.inputValue()).toBe(query);
  await editor.keyboard.press('Enter');
}

const undo = (e: Page) => e.keyboard.press('ControlOrMeta+z');
const redo = (e: Page) => e.keyboard.press('ControlOrMeta+Shift+z');

test('timeline add track: + Track > search > Enter adds the entity, its property picker opens, Position keys it; an Escaped add leaves an empty row through undo / redo / remount', async () => {
  test.setTimeout(240_000);
  const c = await setup([]);
  const { app, editor, client, shape } = c;
  try {
    // an empty timeline: the explanation (0036 §7)
    await expect(editor.getByTestId('timeline-no-tracks')).toBeVisible();

    await addEntity(editor, 'Cub');
    await expect.poll(shape, { timeout: 30_000 }).toEqual(['Cube (empty)']);
    await expect(rowOf(editor, 'binding:Cube')).toBeVisible();
    // the property picker is open; Position
    const props = editor.getByTestId('timeline-prop-picker');
    await expect(props).toBeVisible();
    await editor.getByTestId('timeline-prop-picker-item-prop:transform.t').click();
    await expect.poll(shape, { timeout: 30_000 }).toEqual(['Cube (empty)', 'Cube [transform.t]']);
    await expect(rowOf(editor, 'binding:Cube/prop:transform.t/ch:0')).toBeVisible();
    await expect(props).toBeHidden();

    // the position pick is one undo step; so was the entity add
    await rowOf(editor, 'binding:Cube').click();
    await undo(editor);
    await expect.poll(shape, { timeout: 30_000 }).toEqual(['Cube (empty)']);
    await redo(editor);
    await expect.poll(shape, { timeout: 30_000 }).toEqual(['Cube (empty)', 'Cube [transform.t]']);

    // another entity, Escape: an empty row stays
    await addEntity(editor, 'Ball');
    await expect
      .poll(shape, { timeout: 30_000 })
      .toEqual(['Cube (empty)', 'Cube [transform.t]', 'Ball (empty)']);
    await expect(props).toBeVisible();
    await editor.keyboard.press('Escape');
    await expect(props).toBeHidden();
    await expect(rowOf(editor, 'binding:Ball')).toBeVisible();
    await expect(editor.getByTestId('timeline-lane-hint-binding:Ball')).toBeVisible();

    // undo / redo of that add (the focus in the panel)
    await rowOf(editor, 'binding:Ball').click();
    await undo(editor);
    await expect.poll(shape, { timeout: 30_000 }).toEqual(['Cube (empty)', 'Cube [transform.t]']);
    await expect(rowOf(editor, 'binding:Ball')).toHaveCount(0);
    await redo(editor);
    await expect.poll(shape, { timeout: 30_000 }).toHaveLength(3);
    await expect(rowOf(editor, 'binding:Ball')).toBeVisible();

    // a panel remount keeps it (it is in the file)
    await dockTab(editor, 'Timeline').locator('.dv-default-tab-action').click();
    await expect(editor.getByTestId('timeline-panel')).toHaveCount(0);
    await client.result('commands.run', { id: 'panel.show', args: { id: 'timeline' } });
    await expect(rowOf(editor, 'binding:Ball')).toBeVisible({ timeout: 30_000 });
    await expect(rowOf(editor, 'binding:Cube/prop:transform.t/ch:0')).toBeVisible();
  } finally {
    await app.close();
  }
});

test('timeline add track: a scene param leaf from the toolbar tree creates a param track under the Scene params row', async () => {
  test.setTimeout(240_000);
  const c = await setup([], true);
  const { app, editor, shape } = c;
  try {
    await editor.getByTestId('timeline-add-track').click();
    await expect(picker(editor)).toBeVisible();
    await editor.getByTestId('timeline-add-track-picker-item-params').click(); // expand
    // the first enabled leaf under Scene params (the output answers `params.declared` first)
    const leaf = editor.locator(
      '[data-testid^="timeline-add-track-picker-item-param:"]:not([data-disabled])',
    );
    await expect(leaf.first()).toBeVisible({ timeout: 60_000 });
    const id = (await leaf.first().getAttribute('data-testid'))!.replace(
      'timeline-add-track-picker-item-',
      '',
    );
    await leaf.first().click();
    await expect.poll(shape, { timeout: 30_000 }).toEqual([`param ${id.slice('param:'.length)}`]);
    await expect(picker(editor)).toBeHidden();
    await expect(rowOf(editor, 'params')).toBeVisible();
    await expect(rowOf(editor, `param:${(await c.file()).tracks[0]!.id}`)).toBeVisible();
    // no empty row came with it (a param leaf adds one track)
    expect(await shape()).toHaveLength(1);
  } finally {
    await app.close();
  }
});

// CA6 (decision 0037 §4): the Tempo button and the Frames | Beats switch sit left of the toolbar's
// info slot, so a tempo changes nothing right of it: `+ Track` and `+ Key` keep their boxes, and
// the toolbar's own controls stay inside the panel.
test('timeline add track: setting a tempo (the Tempo button and Frames | Beats slots) does not move + Track', async () => {
  test.setTimeout(240_000);
  const c = await setup([xTrack()]);
  const { app, editor, client } = c;
  try {
    const add = editor.getByTestId('timeline-add-track');
    const key = editor.getByTestId('timeline-add-key');
    // an edit adds the save status slot (older than the tempo slots; a gap wide when the toolbar
    // is full): the first tempo is that edit, so the comparison below is one tempo against another
    await expect(editor.getByTestId('timeline-tempo')).toHaveText('No tempo');
    await client.result('commands.run', { id: 'timeline.setTempo', args: { bpm: 100 } });
    await expect(editor.getByTestId('timeline-tempo')).toHaveText('100 BPM');
    // the status slot has no width in a full toolbar: attached, not visible
    await expect(editor.getByTestId('timeline-save-status')).toBeAttached({ timeout: 30_000 });
    const before = { add: await add.boundingBox(), key: await key.boundingBox() };
    await client.result('commands.run', { id: 'timeline.setTempo', args: { bpm: 128.5 } });
    await expect(editor.getByTestId('timeline-tempo')).toHaveText('128.5 BPM');
    await client.result('commands.run', { id: 'timeline.setTimeUnit', args: { unit: 'beats' } });
    await expect(
      editor.getByTestId('timeline-unit').locator('button[data-unit="beats"]'),
    ).toHaveAttribute('aria-pressed', 'true');
    const after = { add: await add.boundingBox(), key: await key.boundingBox() };
    expect(after.add).toEqual(before.add);
    expect(after.key).toEqual(before.key);
    // the popover opens and closes with Escape, the focus returns to the button
    await editor.getByTestId('timeline-tempo').click();
    await expect(editor.getByTestId('timeline-tempo-popover')).toBeVisible();
    await editor.keyboard.press('Escape');
    await expect(editor.getByTestId('timeline-tempo-popover')).toBeHidden();
    // the picker still opens and a click lands on its rows (no sash over it)
    await add.click();
    await expect(picker(editor)).toBeVisible();
  } finally {
    await app.close();
  }
});

test('timeline add track: the row + adds Rotation; a taken property is disabled; Remove on an empty row removes it', async () => {
  test.setTimeout(240_000);
  const c = await setup([xTrack()]);
  const { app, editor, shape } = c;
  try {
    // the marker-style row has a `+` too; Position is taken, Rotation is not
    const plus = editor.getByTestId('timeline-plus-binding:Cube');
    await expect(plus).toBeVisible({ timeout: 30_000 });
    await rowOf(editor, 'binding:Cube').hover();
    await plus.click();
    const props = editor.getByTestId('timeline-prop-picker');
    await expect(props).toBeVisible();
    const taken = editor.getByTestId('timeline-prop-picker-item-prop:transform.t');
    await expect(taken).toHaveAttribute('data-disabled', 'true');
    await taken.click({ force: true });
    await expect(props).toBeVisible(); // a disabled leaf does nothing
    expect(await shape()).toEqual(['Cube [transform.t]']);
    await editor.getByTestId('timeline-prop-picker-item-prop:transform.r').click();
    await expect
      .poll(shape, { timeout: 30_000 })
      .toEqual(['Cube [transform.t]', 'Cube [transform.r]']);
    await expect(props).toBeHidden();

    // Remove on an empty row
    await addEntity(editor, 'Ball');
    await expect.poll(shape, { timeout: 30_000 }).toContain('Ball (empty)');
    await editor.keyboard.press('Escape');
    await rowOf(editor, 'binding:Ball').click();
    await editor.getByTestId('timeline-remove-track').click();
    await expect
      .poll(shape, { timeout: 30_000 })
      .toEqual(['Cube [transform.t]', 'Cube [transform.r]']);
    await expect(rowOf(editor, 'binding:Ball')).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test('timeline add track: removing the last real track keeps a + Track-made row and drops a marker-made one', async () => {
  test.setTimeout(240_000);
  // Cube: marker-made (a real track only). Ball: added through + Track, then Position.
  const c = await setup([xTrack()]);
  const { app, editor, shape } = c;
  try {
    await addEntity(editor, 'Ball');
    await editor.getByTestId('timeline-prop-picker-item-prop:transform.t').click();
    await expect
      .poll(shape, { timeout: 30_000 })
      .toEqual(['Cube [transform.t]', 'Ball (empty)', 'Ball [transform.t]']);
    // remove Ball's position track: the row stays (its placeholder)
    await rowOf(editor, 'binding:Ball/prop:transform.t').click();
    await editor.getByTestId('timeline-remove-track').click();
    await expect.poll(shape, { timeout: 30_000 }).toEqual(['Cube [transform.t]', 'Ball (empty)']);
    await expect(rowOf(editor, 'binding:Ball')).toBeVisible();
    // remove Cube's: the row goes with its last track
    await rowOf(editor, 'binding:Cube/prop:transform.t').click();
    await editor.getByTestId('timeline-remove-track').click();
    await expect.poll(shape, { timeout: 30_000 }).toEqual(['Ball (empty)']);
    await expect(rowOf(editor, 'binding:Cube')).toHaveCount(0);
    await expect(rowOf(editor, 'binding:Ball')).toBeVisible();
  } finally {
    await app.close();
  }
});

// ---- output frame budget with the picker open (0036 test plan, the TBR2 method) ---------------

const BENCH_WINDOW_MS = 8000;
type Measure = { ivs: number[]; vsync: number; p95: number; over: number[] };
function measure(ticks: Parameters<typeof intervalsOfTicks>[0]): Measure {
  const ivs = intervalsOfTicks(ticks).map((x: { ms: number }) => x.ms);
  const sorted = [...ivs].sort((a, b) => a - b);
  const vsync = medianOf(ivs);
  return {
    ivs,
    vsync,
    p95: sorted[Math.floor(sorted.length * 0.95)]!,
    over: ivs.filter((x) => x > OVER_FACTOR * vsync),
  };
}
const describeMeasure = (m: Measure) =>
  `frames ${m.ivs.length}, vsync ${m.vsync.toFixed(1)} ms, p95 ${m.p95.toFixed(1)} ms, over 2.5 vsync ${m.over.length}`;
// same thresholds / pair rule as the TBR2 test in timeline.spec.ts
const withinBudget = (m: Measure) =>
  m.p95 <= TWO_VSYNC_FACTOR * m.vsync && m.over.length <= Math.ceil(m.ivs.length * 0.01);
const pairPasses = (ctl: Measure, t: Measure) =>
  withinBudget(t) ||
  (!withinBudget(ctl) &&
    t.p95 <= 1.25 * ctl.p95 &&
    t.over.length <= ctl.over.length + Math.ceil(t.ivs.length * 0.01));

test('timeline add track: the output frame budget holds with the + Track picker open and typing (full declared set, windowed list)', async () => {
  test.setTimeout(300_000);
  const c = await setup([], true, props());
  const { app, editor, output, client } = c;
  try {
    await activateTab(editor, 'Scene view');
    await client.result('commands.run', { id: 'panel.show', args: { id: 'timeline' } });
    await client.result('timeline.preview', { on: true });
    await client.result('timeline.play');
    const settle = () => output.evaluate(() => window.__renderRiffTest!.timing.ticks(500));
    const window8s = () =>
      output
        .evaluate((ms) => window.__renderRiffTest!.timing.ticks(ms), BENCH_WINDOW_MS)
        .then(measure);
    await settle();
    const pairs: { control: Measure; treated: Measure; leaves: number }[] = [];
    for (let pair = 0; pair < 3; pair++) {
      // Escape clears a non-empty query first, then closes
      for (let i = 0; i < 3 && (await picker(editor).isVisible()); i++) {
        await editor.getByTestId('timeline-add-track-picker-search').focus();
        await editor.keyboard.press('Escape');
      }
      await expect(picker(editor)).toBeHidden();
      const control = await window8s();
      console.log(`[at5] pair ${pair + 1} picker closed ${describeMeasure(control)}`);
      await editor.getByTestId('timeline-add-track').click();
      await expect(picker(editor)).toBeVisible();
      // expand the param tree: its header is past the drawn window. Go to the end, then walk up
      // until the row named by its test id is the active one (not an assumed position: other
      // groups, such as Events, may follow it).
      await editor.keyboard.press('End');
      const paramsRow = editor.getByTestId('timeline-add-track-picker-item-params');
      for (let i = 0; i < 40; i++) {
        if (
          (await paramsRow.count()) > 0 &&
          (await paramsRow.getAttribute('data-active')) === 'true'
        )
          break;
        await editor.keyboard.press('ArrowUp');
      }
      await expect(paramsRow).toHaveAttribute('data-active', 'true');
      if (
        (await editor
          .getByTestId('timeline-add-track-picker-item-params')
          .getAttribute('aria-expanded')) !== 'true'
      )
        await editor.keyboard.press('Enter');
      // the list is windowed: rows say the full count (aria-setsize), only a slice is drawn
      const leaves = Number(
        await editor
          .locator('[data-testid^="timeline-add-track-picker-item-"]')
          .first()
          .getAttribute('aria-setsize'),
      );
      expect(leaves).toBeGreaterThan(80);
      // type and clear while the window is measured (`prop` keeps the result list windowed)
      const typing = (async () => {
        const end = Date.now() + BENCH_WINDOW_MS - 1000;
        for (let n = 0; Date.now() < end; n++) {
          const word = n % 2 === 0 ? 'prop' : 'vfx';
          await editor.keyboard.type(word, { delay: 60 });
          for (let i = 0; i < word.length; i++) await editor.keyboard.press('Backspace');
          await editor.waitForTimeout(120);
        }
      })();
      const treated = await window8s();
      await typing;
      console.log(
        `[at5] pair ${pair + 1} picker open + typing, ${leaves} rows ${describeMeasure(treated)}`,
      );
      expect(control.ivs.length).toBeGreaterThan(200);
      expect(treated.ivs.length).toBeGreaterThan(200);
      pairs.push({ control, treated, leaves });
      if (pairPasses(control, treated)) break;
    }
    expect(
      pairs.some((x) => pairPasses(x.control, x.treated)),
      `no pair inside the budget (load average ${loadavg()
        .map((x) => x.toFixed(1))
        .join(' ')}): ${pairs
        .map(
          (x, i) =>
            `#${i + 1} closed [${describeMeasure(x.control)}] open (${x.leaves} rows) [${describeMeasure(x.treated)}]`,
        )
        .join('; ')}`,
    ).toBe(true);
  } finally {
    await app.close();
  }
});
