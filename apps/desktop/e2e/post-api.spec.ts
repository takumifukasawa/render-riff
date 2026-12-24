// G5P4 (decision 0046): a post pass made and changed through the external API alone, on real
// WebGPU: post.create leaves the picture, params.set / post.apply change it, post.check changes
// neither the picture nor the files. Then its file is renamed in the Project panel: the MIDI slot
// and the timeline track on its params drive the pass under its new name. The methods' answers,
// refusals and conflicts are in renderer/src/api/output/post.test.ts, the rename's rules in
// main/project-files-rename.test.ts.
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serializeProjectFile } from '../src/shared/project';
import type {
  PostApplyResult,
  PostCreateResult,
  PostGetResult,
} from '../src/shared/api/methods-post';
import type { TimelineGetResult } from '../src/shared/api/methods-timeline';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook';
import { rot, testEntity } from '../../../packages/scene/src/test-builders';
import { launchApiApp } from './api-client';
import { expect, test } from './fixtures';
import { seedSketchRoot } from './sketch-root';
import { activateTab, openMidi, toLayout } from './ui';

const WASH = `/* rr-post
{"doc": "One grey.", "params": {"level": {"type": "float", "default": 0.5, "min": 0, "max": 1, "doc": "Linear."}}}
*/
vec3 post(vec3 color, vec2 uv, float level) {
    return vec3(level);
}
`;
const grey = (v: number) => [v, v, v];

test('G5P4: a pass is created, enabled and changed over the API; its rename keeps the MIDI slot and the timeline track', async () => {
  test.setTimeout(300_000);
  const sketchRoot = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-g5p4-sketch-')));
  // slot 1 of the MIDI map is on the pass this test creates
  writeFileSync(
    join(sketchRoot, 'project.json'),
    serializeProjectFile({
      name: 'g5p4',
      settings: { midi: { targets: { 0: 'post.wash.level' } } },
    }),
  );
  const { app, client, dir } = await launchApiApp({ sketchRoot });
  try {
    const { editor, page } = app.hook;
    const post = join(sketchRoot, 'post');
    const files = () =>
      Object.fromEntries(
        readdirSync(post)
          .sort()
          .map((f) => [f, readFileSync(join(post, f), 'utf8')]),
      );
    const mean = async () =>
      (await page.evaluate(() => window.__renderRiffTest!.graph.sample('stage1', 'graded'))).mean
        .slice(0, 3)
        .map((v) => Math.round(v * 100) / 100);
    const live = async (name: string) =>
      (await client.result<PostGetResult>('post.get', { name })).live;

    // create: written, compiled, off
    const made = await client.result<PostCreateResult>('post.create', {
      name: 'wash',
      point: 'final',
      glsl: WASH,
    });
    expect(made).toMatchObject({ status: 'applied', errors: [], pass: { enabled: false } });
    expect(await mean()).not.toEqual(grey(0.5));
    // on, live only; then in the file with another value
    await client.result('params.set', { id: 'post.wash.enabled', value: true });
    await expect.poll(mean).toEqual(grey(0.5));
    const applied = await client.result<PostApplyResult>('post.apply', {
      name: 'wash',
      ops: [
        { op: 'set', path: ['enabled'], value: true },
        { op: 'set', path: ['values'], value: { level: 0.25 } },
      ],
    });
    expect(applied).toMatchObject({ status: 'applied', errors: [], warnings: [] });
    await expect.poll(mean).toEqual(grey(0.25));

    // a check, right or wrong, changes nothing
    const before = files();
    for (const [level, ok] of [
      [0.9, true],
      [9, false],
    ])
      expect(
        await client.result('post.check', {
          name: 'wash',
          ops: [{ op: 'set', path: ['values', 'level'], value: level }],
        }),
      ).toMatchObject({ ok });
    expect(files()).toEqual(before);
    expect(await mean()).toEqual(grey(0.25));

    // a timeline track on its mix
    await client.result('timeline.create', { name: 'wash-show', duration: 120 });
    await client.result('timeline.apply', {
      name: 'wash-show',
      ops: [
        {
          op: 'insert',
          path: ['tracks'],
          value: {
            id: 'mix',
            kind: 'param',
            param: 'post.wash.mix',
            clips: [
              {
                id: 'c1',
                start: 0,
                duration: 48_000,
                curves: [{ keys: [{ tick: 0, value: 0.75, interpolation: 'constant' }] }],
              },
            ],
          },
        },
      ],
    });

    // rename the file in the Project panel, with the stage-3 view open (it binds the MIDI slots)
    await toLayout(editor, 'production');
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    await activateTab(editor, 'Project');
    const panel = editor.locator('[data-slot="project-panel"]');
    await panel.getByRole('button', { name: 'Refresh' }).click();
    const contents = panel.locator('[data-slot="project-contents"]');
    await contents.locator('[data-item-folder="post"]').dblclick();
    await contents.locator('[data-file-path="post/wash.post.json"]').focus();
    await editor.keyboard.press('F2');
    const input = panel.getByTestId('project-rename-input');
    await input.fill('veil.post.json');
    await input.press('Enter');
    await expect(panel.locator('[data-slot="project-op-status"]')).toContainText(
      '3 references updated (post/veil.post.json; MIDI slot 1; timeline wash-show)',
      { timeout: 15_000 },
    );
    expect(JSON.parse(files()['veil.post.json']!)).toMatchObject({ id: 'veil', enabled: true });
    await expect
      .poll(() => live('veil'), { timeout: 15_000 })
      .toMatchObject({ 'post.veil.enabled': true, 'post.veil.level': 0.25 });
    const t = await client.result<TimelineGetResult>('timeline.get', { name: 'wash-show' });
    expect(JSON.stringify(t)).toContain('"post.veil.mix"');

    // the knob of slot 1 moves the renamed pass
    await activateTab(editor, 'Game view');
    await expect(editor.getByTestId('game-view')).toHaveAttribute('data-status', 'live', {
      timeout: 30_000,
    });
    await openMidi(editor);
    await expect(editor.getByTestId('midi-target-0')).toHaveAttribute(
      'data-target',
      'post.veil.level',
    );
    const keys = editor.getByTestId('midi-keymap-toggle');
    if ((await keys.getAttribute('aria-checked')) !== 'true') await keys.click();
    await expect(keys).toHaveAttribute('aria-checked', 'true');
    await editor.getByTestId('game-view').focus();
    await editor.keyboard.press('0'); // full
    await expect.poll(async () => (await live('veil'))['post.veil.level']).toBe(1);

    // and so does the track
    expect(await live('veil')).toMatchObject({ 'post.veil.mix': 1 });
    const director = testEntity({
      id: 'g5p4-director',
      name: 'Director',
      parent: null,
      transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
      role: 'empty',
      data: {},
      components: [
        {
          id: 'dir',
          type: 'timelineDirector',
          data: { timeline: 'wash-show', playOnAwake: false, wrap: 'hold' },
        },
      ],
    });
    await client.result('scene.apply', {
      ops: [{ op: 'add', entities: [director] }],
      label: 'director',
    });
    await client.result('commands.run', { id: 'panel.show', args: { id: 'timeline' } });
    await expect
      .poll(async () => (await live('veil'))['post.veil.mix'], { timeout: 15_000 })
      .toBeCloseTo(0.75, 5);
  } finally {
    client.socket.destroy();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(sketchRoot, { recursive: true, force: true });
  }
});
