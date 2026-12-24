// M3a: the live params of a material (`material.<id>.<param>`) on the real GPU, read in the G-buffer:
// - a slot is put on a material value in the MIDI panel's picker (M3R1), and then
// - a MIDI slot moves the roughness of every mesh that has none of its own, builds no pipeline and
//   does not change what the editor knows of the file; one on `emissiveIntensity` (M3d) makes them
//   glow;
// - a param track drives it in Play, Stop gives the value back;
// - a reload of the output keeps the live value, a file edited while the output is away is drawn with
//   its new values (M3R2), Restart goes back to the file.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {} from '../src/renderer/src/live/test-hooks';
import type {} from '../src/renderer/src/stage3/test-hook';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import { rot, testEntity } from '../../../packages/scene/src/test-builders';
import { launchApiApp } from './api-client';
import { expect, test } from './fixtures';
import { seedSketchRoot } from './sketch-root';
import { activateTab, openMidi, toLayout } from './ui';

type Vec3 = [number, number, number];

const GLSL = `/* rr-material
{"params": {"shine": {"type": "float", "default": 0, "doc": "Metallic.", "min": 0, "max": 1}}}
*/
Surface surface(Surface s, float shine) { s.metallic = shine; return s; }
`;

test('M3a: MIDI and a param track drive a material; a mesh with its own value stays', async () => {
  test.setTimeout(240_000);
  const dir = mkdtempSync(join(tmpdir(), 'rr-m3a-'));
  const sketchRoot = seedSketchRoot(join(dir, 'project'));
  mkdirSync(join(sketchRoot, 'materials'), { recursive: true });
  const file = join(sketchRoot, 'materials/live.material.json');
  const text = JSON.stringify({
    version: 1,
    id: 'live',
    shader: 'shine.glsl',
    values: { roughness: 0.2, emissive: [0, 0.2, 0] },
  });
  writeFileSync(file, text);
  writeFileSync(join(sketchRoot, 'materials/shine.glsl'), GLSL);
  writeFileSync(
    join(sketchRoot, 'project.json'),
    JSON.stringify({
      kind: 'render-riff.project',
      version: 1,
      project: {
        name: 'm3a',
        settings: {
          surfaceMigrated: true,
          midi: {
            targets: { '1': 'material.live.emissiveIntensity' },
          },
        },
      },
    }),
  );
  const {
    app,
    client,
    dir: apiDir,
  } = await launchApiApp({ userData: join(dir, 'user'), sketchRoot });
  try {
    const { editor, page } = app.hook;
    await toLayout(editor, 'production');
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    const cameraReady = () =>
      expect
        .poll(
          () => page.evaluate(() => (window.__renderRiffStage3?.gameCamera() ?? null) !== null),
          {
            timeout: 60_000,
          },
        )
        .toBe(true);
    await cameraReady();
    const m = (await page.evaluate(() => window.__renderRiffStage3!.gameCamera()))!;
    const place = (x: number) =>
      [0, 1, 2].map((i) => m[12 + i]! - 3 * m[8 + i]! + x * m[i]!) as Vec3;
    const at = { shared: place(-0.4), own: place(0.4) };
    const cube = (id: keyof typeof at, params?: object) =>
      testEntity({
        id,
        name: id,
        transform: { t: at[id], r: rot(), s: [0.5, 0.5, 0.5] },
        role: 'mesh',
        sub: 'cube',
        data: { material: 'live', ...(params ? { params } : {}) },
      });
    await client.result('timeline.create', { name: 'shine', duration: 60 });
    const curves = [{ keys: [{ tick: 0, value: 1, interpolation: 'linear' }] }];
    await client.result('timeline.apply', {
      name: 'shine',
      ops: [
        {
          op: 'insert',
          path: ['tracks'],
          index: 0,
          value: {
            ...{ id: 'shine', kind: 'param', param: 'material.live.shine' },
            clips: [{ id: 'c', start: 0, duration: 24_000, curves }],
          },
        },
      ],
    });
    const data = { timeline: 'shine', playOnAwake: false, wrap: 'hold' };
    const director = testEntity({
      id: 'm3a-director',
      name: 'Director',
      components: [{ id: 'dir', type: 'timelineDirector', data }],
    });
    await client.result('scene.apply', {
      ops: [{ op: 'add', entities: [cube('shared'), cube('own', { roughness: 0.7 }), director] }],
    });
    /** The pixels at the middle of both cubes. */
    const sample = (texture: string) =>
      page.evaluate(
        async ({ at, texture }) => {
          const out: number[][] = [];
          for (const w of [at.shared, at.own]) {
            const t = window.__renderRiffTest!;
            const p = window.__renderRiffStage3?.project(w, 'game');
            const size = t.graph.json()?.views.find((v) => v.name === 'game')?.renderSize;
            if (!p || !size) return null;
            const x = Math.round(p.u * size.width) - 2;
            const y = Math.round(p.v * size.height) - 2;
            const rect = { x, y, width: 5, height: 5 };
            const { mean } = await t.graph.sample('game', texture, rect);
            out.push(mean);
          }
          return out;
        },
        { at, texture },
      );
    /** Roughness and metallic of both cubes. */
    const look = async () =>
      (await sample('gbuffer.normal'))?.map((m) => m.slice(2).map((v) => Math.round(v * 10) / 10));
    /** Green of the shared cube before the tonemap: its light + emissive 0.2 x the intensity. */
    const green = async () => (await sample('scene'))?.[0]?.[1] ?? NaN;
    const shows = (shared: number[], own: number[]) =>
      expect.poll(look, { timeout: 30_000 }).toEqual([shared, own]);
    const builds = () => page.evaluate(() => window.__renderRiffTest!.materials!.stats()!.builds);
    await shows([0.2, 0], [0.7, 0]);
    await expect.poll(builds, { timeout: 30_000 }).toBe(1); // the shader runs: it changes nothing yet

    // the knob: CC 16 at 127, then at 56
    await activateTab(editor, 'Game view');
    await expect(editor.getByTestId('game-view')).toHaveAttribute('data-status', 'live', {
      timeout: 30_000,
    });
    await openMidi(editor);
    const toggle = editor.getByTestId('midi-keymap-toggle');
    if ((await toggle.getAttribute('aria-checked')) !== 'true') await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    // M3R1: slot 1 is put on the roughness in the picker, not in project.json
    const slot = editor.getByTestId('midi-target-0');
    await slot.click();
    const picker = editor.getByTestId('midi-target-picker');
    await picker.getByRole('combobox').fill('material live');
    await expect(picker.getByText('roughness', { exact: true })).toBeVisible();
    await expect(picker.getByText('shine', { exact: true })).toBeVisible();
    await expect(picker.getByText('color', { exact: true })).toHaveCount(0); // MIDI takes no colour
    if (process.env['RR_SHOT_PICKER'])
      await editor.screenshot({ path: process.env['RR_SHOT_PICKER'] });
    await picker.getByRole('combobox').fill('material live roughness');
    await editor.keyboard.press('Enter');
    await expect(slot).toHaveAttribute('data-target', 'material.live.roughness');
    await expect(slot).not.toHaveAttribute('data-missing');
    await shows([0.2, 0], [0.7, 0]); // nothing jumps until the knob moves
    const knob = async (key: string) => {
      await editor.getByTestId('game-view').focus();
      await editor.keyboard.press(key);
    };
    await knob('0');
    await shows([1, 0], [0.7, 0]);
    await knob('5');
    await shows([0.4, 0], [0.7, 0]);
    // M3d: `t` = CC 17 at 127 (intensity 10), then at 0 (dark)
    const before = await green();
    await knob('t');
    await expect.poll(green, { timeout: 30_000 }).toBeCloseTo(before + 1.8, 1);
    await knob('t');
    await expect.poll(green, { timeout: 30_000 }).toBeCloseTo(before - 0.2, 1);
    expect(readFileSync(file, 'utf8')).toBe(text);
    expect(await builds()).toBe(1);
    expect(await client.result('material.get', { name: 'live' })).toMatchObject({ state: 'ready' });

    // Play starts the output from the files' values; the track drives the material until Stop
    await client.result('commands.run', { id: 'play.toggle' });
    await shows([0.2, 1], [0.7, 1]);
    await client.result('commands.run', { id: 'play.toggle' });
    await shows([0.2, 0], [0.7, 0]);

    // a reload keeps the live value, Restart goes back to the file
    await knob('0');
    await shows([1, 0], [0.7, 0]);
    await page.waitForTimeout(800); // the values reach main (<= 4 Hz)
    await page.reload();
    await cameraReady();
    await shows([1, 0], [0.7, 0]);
    // the file is edited while the output page is away: only the roughness was a live value
    const url = page.url();
    await page.waitForTimeout(800);
    await page.goto('about:blank');
    const { values, ...rest } = JSON.parse(text) as { values: object };
    const edited = JSON.stringify({ ...rest, values: { ...values, shine: 0.5 } });
    writeFileSync(file, edited);
    await page.goto(url);
    await cameraReady();
    await shows([1, 0.5], [0.7, 0.5]);
    // (Restart = Stop + Play: the track drives again)
    await client.result('commands.run', { id: 'scene.restart' });
    await shows([0.2, 1], [0.7, 1]);
    await expect.poll(builds).toBe(1);
    expect(readFileSync(file, 'utf8')).toBe(edited);
  } finally {
    await app.close();
    for (const d of [dir, apiDir]) rmSync(d, { recursive: true, force: true });
  }
});
