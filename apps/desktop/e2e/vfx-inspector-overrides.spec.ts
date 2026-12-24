// VI2: the Inspector's Particles rows edit one entity's VFX overrides. Two entities on ONE effect:
// a drag of a colour param moves only the selected entity's lane and is one scene step (Mod+Z
// removes it), Esc writes nothing, Revert leaves nothing behind in the scene, and "Write to effect
// file" moves the value to the file. VO1: the colour field of the three params (Inspector and VFX
// panel): a picker drag moves this lane only and is one step of three values.
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Scene } from '@render-riff/scene';
import { createTimelineAsset, serializeTimelineFile } from '@render-riff/timeline';
import type { TimelineAsset } from '@render-riff/timeline';
import { testEntity } from '../../../packages/scene/src/test-builders';
import { legacyVfxLaneEntity } from '../../../packages/scene/src/vfx-instances';
import type { SceneApplyResult } from '../src/shared/api/methods-document';
import type { TimelineGetResult } from '../src/shared/api/methods-timeline';
import type { ParamsListResult } from '../src/shared/api/methods-params';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook';
import type {} from '../src/renderer/src/stage3/vfx/dev';
import { launchApiApp } from './api-client';
import { expect, test } from './fixtures';
import { seedSketchRoot } from './sketch-root';
import { activateTab, chooseOption, menuShowPanel, toLayout } from './ui';

const EFFECT = {
  schema: 'render-riff.vfx-effect',
  version: 2,
  id: 'twoLooks',
  name: 'Two looks',
  capacity: 1000,
  emitter: [{ id: 'fill', module: 'FillToCapacity' }],
  initialize: [
    { id: 'spawn', module: 'FreeSpawn', params: { seed: 1 } },
    { id: 'color', module: 'SetColor', params: { r: 1, g: 1, b: 1 } },
  ],
  update: [{ id: 'drag', module: 'Drag', params: { coefficient: 1 } }],
  render: [{ id: 'out', module: 'OutputPoint' }],
};
const IDS = ['e-one', 'e-two'] as const;

test('two entities on one effect: a colour dragged in the Inspector is saved on the selected one only', async () => {
  test.setTimeout(240_000);
  const sketchRoot = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-e2e-vi2-sk-')));
  const file = join(sketchRoot, 'vfx', 'twoLooks.vfx.json');
  writeFileSync(file, JSON.stringify(EFFECT, null, 2));
  const { app, client, dir } = await launchApiApp({ sketchRoot });
  try {
    const { editor, page } = app.hook;
    await toLayout(editor, 'production');
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    await client.result<SceneApplyResult>('scene.apply', {
      ops: [{ op: 'add', entities: IDS.map((id) => legacyVfxLaneEntity(id, EFFECT.id, id)) }],
      label: 'two entities',
    });
    const live = async (param: string) => {
      const { params } = await client.result<ParamsListResult>('params.list', {});
      return IDS.map((id) => params.find((p) => p.id === `vfx.${id}.${param}`)?.value);
    };
    await expect.poll(() => live('color.r'), { timeout: 60_000 }).toEqual([1, 1]);
    const data = async (id: string) => {
      const { scene } = await client.result<{ scene: Scene }>('scene.get', { layer: 'authored' });
      return scene.entities.find((e) => e.id === id)!.components[0]!.data;
    };
    const clean = { lane: EFFECT.id, enabled: true };

    await menuShowPanel(app.hook, 'hierarchy');
    await editor.getByTestId('hierarchy-row-e-one').click();
    await menuShowPanel(app.hook, 'inspector');
    await editor.getByTestId('param-vfx-e-one-color-rgb-open').click({ timeout: 30_000 });
    const red = editor.getByTestId('param-vfx-e-one-color-r');
    const field = editor.getByTestId('param-vfx-e-one-color-r-slider');
    const row = editor.locator('.rr-override', { has: red });
    await expect(field).toBeVisible({ timeout: 30_000 });
    await field.scrollIntoViewIfNeeded();
    /** Press on the field and move left; the caller lets go. */
    const drag = async () => {
      const box = (await field.boundingBox())!;
      const [x, y] = [box.x + box.width * 0.7, box.y + box.height / 2];
      await editor.mouse.move(x, y);
      await editor.mouse.down();
      for (let i = 1; i <= 10; i++) await editor.mouse.move(x - 4 * i, y);
      await expect.poll(async () => (await live('color.r'))[0], { timeout: 10_000 }).not.toBe(1);
      expect((await live('color.r'))[1]).toBe(1);
      expect(await data('e-one')).toEqual(clean); // the scene is written on release only
    };

    // Esc: the live value is back, nothing is saved
    await drag();
    await editor.keyboard.press('Escape');
    await editor.mouse.up();
    await expect.poll(() => live('color.r'), { timeout: 10_000 }).toEqual([1, 1]);
    expect(await data('e-one')).toEqual(clean);

    // released: saved on this entity, the other lane keeps the effect's value
    await drag();
    await editor.mouse.up();
    await expect.poll(async () => (await data('e-one'))['params']).toBeDefined();
    const saved = ((await data('e-one'))['params'] as { color: { r: number } }).color.r;
    expect(await data('e-one')).toEqual({ ...clean, params: { color: { r: saved } } });
    expect(await data('e-two')).toEqual(clean);
    await expect.poll(() => live('color.r'), { timeout: 10_000 }).toEqual([saved, 1]);
    await expect(row).toHaveAttribute('data-overridden', 'true');
    await expect(row).not.toHaveAttribute('data-live-differs', 'true');

    // a live write (as MIDI does) on another param: the dot, no override
    await page.evaluate(() => window.__renderRiffVfx!.setParam('e-one', 'color.b', 0.5));
    await expect(editor.getByTestId('param-vfx-e-one-color-b-live')).toBeVisible({
      timeout: 10_000,
    });
    const shot = test.info().outputPath('vi2-inspector.png');
    await editor.locator('[data-slot="inspector"]').screenshot({ path: shot });
    const copyTo = process.env.RENDER_RIFF_VI2_SHOT;
    if (copyTo) {
      mkdirSync(dirname(copyTo), { recursive: true });
      copyFileSync(shot, copyTo);
    }

    // one undo step
    await field.focus();
    await editor.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => data('e-one'), { timeout: 10_000 }).toEqual(clean);
    await expect.poll(async () => (await live('color.r'))[0], { timeout: 10_000 }).toBe(1);

    // Revert: no leftovers in the scene
    await editor.keyboard.press('ControlOrMeta+Shift+z');
    await expect.poll(async () => (await live('color.r'))[0], { timeout: 10_000 }).toBe(saved);
    await expect(row).toHaveAttribute('data-overridden', 'true');

    // VR1: a double-click on the number is the same Revert, one undo step (the effect's value is
    // read from the output: the field's title names it)
    await expect(field).toHaveAttribute('title', /double-click resets to 1\b/, { timeout: 10_000 });
    // the row shows the redone value (`vfx.live`, 2 Hz): a number that still reads 1 has no reset
    await expect(field).toHaveAttribute('aria-valuenow', String(saved), { timeout: 10_000 });
    // vernia-ui ignores a double-click within 0.5 s of a drag's release (the drag above)
    await editor.waitForTimeout(600);
    await field.dblclick();
    await expect.poll(() => data('e-one'), { timeout: 10_000 }).toEqual(clean);
    await expect.poll(() => live('color.r'), { timeout: 10_000 }).toEqual([1, 1]);
    await expect(row).not.toHaveAttribute('data-overridden', 'true');
    await editor.keyboard.press('ControlOrMeta+z');
    await expect.poll(async () => (await live('color.r'))[0], { timeout: 10_000 }).toBe(saved);
    await expect(row).toHaveAttribute('data-overridden', 'true');

    await editor.getByTestId('param-vfx-e-one-color-r-menu').click();
    await editor.getByTestId('param-override-revert').click();
    await expect.poll(() => data('e-one'), { timeout: 10_000 }).toEqual(clean);
    await expect.poll(() => live('color.r'), { timeout: 10_000 }).toEqual([1, 1]);

    // Write to effect file: the file and both entities get the value, the override goes
    await editor.keyboard.press('ControlOrMeta+z');
    await expect.poll(async () => (await live('color.r'))[0], { timeout: 10_000 }).toBe(saved);
    await expect(field).toHaveAttribute('aria-valuenow', String(saved), { timeout: 10_000 });
    await editor.getByTestId('param-vfx-e-one-color-r-menu').click();
    await editor.getByTestId('param-override-write').click();
    await expect.poll(() => data('e-one'), { timeout: 20_000 }).toEqual(clean);
    await expect.poll(() => live('color.r'), { timeout: 20_000 }).toEqual([saved, saved]);
    const written = JSON.parse(readFileSync(file, 'utf8')) as typeof EFFECT;
    expect(written.initialize[1]!.params).toMatchObject({ r: saved });

    // VO1: the colour field. A picker drag previews this lane; Esc puts it back, released = one step
    const rgb = async (i: 0 | 1) =>
      [await live('color.r'), await live('color.g'), await live('color.b')].map((v) => v[i]);
    await page.evaluate(() => window.__renderRiffVfx!.setParam('e-one', 'color.b', 1)); // the live write above
    await expect.poll(() => rgb(0), { timeout: 10_000 }).toEqual([saved, 1, 1]);
    const before = await rgb(0);
    const colour = 'param-vfx-e-one-color-rgb';
    const swatch = editor.getByTestId(`${colour}-hex-swatch`);
    await swatch.scrollIntoViewIfNeeded();
    await swatch.click();
    const plane = editor.locator('.vn-color-popover .vn-color-plane').first();
    const pick = async () => {
      const box = (await plane.boundingBox())!;
      await editor.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.5);
      await editor.mouse.down();
      for (let i = 1; i <= 8; i++)
        await editor.mouse.move(box.x + box.width * (0.3 + 0.05 * i), box.y + box.height * 0.4);
      await expect.poll(() => rgb(0), { timeout: 10_000 }).not.toEqual(before);
      expect(await rgb(1)).toEqual(before);
      expect(await data('e-one')).toEqual(clean);
    };
    await pick();
    await editor.keyboard.press('Escape');
    await editor.mouse.up();
    await expect.poll(() => rgb(0), { timeout: 10_000 }).toEqual(before);
    expect(await data('e-one')).toEqual(clean);
    await pick();
    await editor.mouse.up();
    await expect.poll(async () => (await data('e-one'))['params']).toBeDefined();
    const own = ((await data('e-one'))['params'] as { color: Record<string, number> }).color;
    expect(Object.keys(own)).toEqual(['r', 'g', 'b']);
    await expect.poll(() => rgb(0), { timeout: 10_000 }).toEqual([own['r'], own['g'], own['b']]);
    await editor.getByTestId('hierarchy-row-e-one').click(); // outside: closes the picker
    await expect(editor.locator('.vn-color-popover')).toHaveCount(0);
    const colourRow = editor.locator('.rr-override', {
      has: editor.getByTestId(`${colour}-hex`),
    });
    await expect(colourRow).toHaveAttribute('data-overridden', 'true');
    // the picked colour is darker than full: its intensity is still the file's
    const shownIntensity = Number(
      await editor.getByTestId(`${colour}-intensity`).getAttribute('aria-valuenow'),
    );
    expect(shownIntensity).toBeCloseTo(saved, 1);
    expect(Math.max(...Object.values(own))).toBeLessThan(saved * 0.9);
    await editor.getByTestId(`${colour}-open`).click();
    keepShot('RENDER_RIFF_VO1_SHOTS', await shotOf('vo1-inspector.png'), 'vo1-inspector.png');
    await swatch.focus();
    await editor.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => data('e-one'), { timeout: 10_000 }).toEqual(clean);
    await editor.keyboard.press('ControlOrMeta+Shift+z');
    await expect.poll(async () => (await data('e-one'))['params']).toEqual({ color: own });

    // VO1: the panel's colour row: a typed hex is one apply of the three values
    await menuShowPanel(app.hook, 'vfx-stack');
    const panel = editor.locator('[data-slot="vfx-stack"]');
    await chooseOption(editor, 'vfx-stack-effect', EFFECT.id);
    const module = panel.locator('[data-testid="vfx-module"][data-id="color"]');
    await module.getByTestId('vfx-module-open').click({ timeout: 30_000 });
    const hex = module.getByTestId('vfx-param-color-hex');
    // the file's colour has intensity `saved` (its red, above 1): the new hex keeps it
    const g = Math.round(0.2158605 * saved * 1e6) / 1e6;
    await hex.fill('#ff8000');
    await hex.press('Enter');
    const fileColour = () =>
      (JSON.parse(readFileSync(file, 'utf8')) as typeof EFFECT).initialize[1]!.params;
    await expect.poll(fileColour, { timeout: 20_000 }).toEqual({ r: saved, g, b: 0 });
    await expect.poll(() => rgb(1), { timeout: 20_000 }).toEqual([saved, g, 0]);
    expect(await rgb(0)).toEqual([own['r'], own['g'], own['b']]); // its own colour wins
    await expect(module.getByTestId('vfx-param-own')).toBeVisible();
    await expect(hex).toHaveValue('#ff8000');
    keepShot('RENDER_RIFF_VO1_SHOTS', await shotOf('vo1-panel.png'), 'vo1-panel.png');
    await expect(panel).not.toHaveAttribute('aria-busy', 'true', { timeout: 20_000 });
    await module.getByTestId('vfx-module-open').focus();
    await editor.keyboard.press('ControlOrMeta+z');
    await expect
      .poll(fileColour, { timeout: 20_000 })
      .toEqual({ r: before[0], g: before[1], b: before[2] });
    expect(await app.hook.diagnostics()).toEqual([]);

    async function shotOf(name: string): Promise<string> {
      const path = test.info().outputPath(name);
      await editor.screenshot({ path });
      return path;
    }
  } finally {
    client.socket.destroy();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(sketchRoot, { recursive: true, force: true });
  }
});

/** Copy a screenshot to `$<env>/<name>` when that folder is given. */
function keepShot(env: string, shot: string, name: string): void {
  const dir = process.env[env];
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  copyFileSync(shot, join(dir, name));
}

// FR2: what the editor says about two `free-particles` entities: why there are no live values, live
// values with both selected (U1), the key marker on a track that names the second id (U2), the VFX
// panel's mark on an overridden param (U6) and the names in the HUD (U11).
test('two free-particles entities: reasons, live rows with both selected, the old track, the panel mark, HUD names', async () => {
  test.setTimeout(240_000);
  const sketchRoot = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-e2e-fr2-sk-')));
  const NAME = 'fr2';
  const OLD = 'vfx.free-particles.throttle';
  const asset = createTimelineAsset(96_000);
  asset.tracks = [
    {
      id: 'old',
      kind: 'param',
      param: OLD,
      clips: [
        {
          id: 'c',
          start: 0,
          duration: 48_000,
          curves: [
            {
              keys: [
                { tick: 0, value: 0.2, interpolation: 'linear' as const },
                { tick: 24_000, value: 0.4, interpolation: 'linear' as const },
              ],
            },
          ],
        },
      ],
    },
  ];
  mkdirSync(join(sketchRoot, 'timelines'), { recursive: true });
  writeFileSync(
    join(sketchRoot, 'timelines', `${NAME}.timeline.json`),
    serializeTimelineFile(asset),
  );
  const { app, client, dir } = await launchApiApp({ sketchRoot });
  try {
    const { editor, page } = app.hook;
    await toLayout(editor, 'production');
    const dust = legacyVfxLaneEntity('e-x7k2m9q4zt', 'free-particles', 'Dust');
    dust.components[0]!.data['params'] = { out: { slowR: 0.5 } };
    await client.result<SceneApplyResult>('scene.apply', {
      ops: [
        {
          op: 'add',
          entities: [
            dust,
            testEntity({
              id: 'fr2-director',
              name: 'Director',
              components: [
                {
                  id: 'dir',
                  type: 'timelineDirector',
                  data: { timeline: NAME, playOnAwake: false, wrap: 'hold' },
                },
              ],
            }),
          ],
        },
      ],
      label: 'two clouds',
    });
    const enable = (on: boolean) =>
      client.result<SceneApplyResult>('scene.apply', {
        ops: [
          {
            op: 'set',
            id: dust.id,
            path: ['components', 'c-particles', 'data', 'enabled'],
            value: on,
          },
        ],
        label: 'enabled',
      });

    // U5: the reason, not only "Not running"
    await menuShowPanel(app.hook, 'inspector');
    await menuShowPanel(app.hook, 'hierarchy');
    const dustRow = editor.getByTestId(`hierarchy-row-${dust.id}`);
    await dustRow.click();
    const why = editor.getByTestId('inspector-particles-live-why');
    await expect(why).toHaveText('Not running: Stage 3 is closed', { timeout: 30_000 });
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    const field = (id: string, param: string) =>
      editor.getByTestId(`param-vfx-${id}-${param}-slider`);
    const openSlow = () =>
      editor.getByTestId(`param-vfx-${dust.id}-out-slow-open`).click({ timeout: 60_000 });
    await openSlow();
    await expect(field(dust.id, 'out-slowR')).toHaveAttribute('aria-valuenow', '0.5', {
      timeout: 60_000,
    });
    await enable(false);
    await expect(why).toHaveText('Not running: entity is off', { timeout: 20_000 });
    keepShot(
      'RENDER_RIFF_FR2_SHOTS',
      await shotOf('fr2-inspector-off.png'),
      'fr2-inspector-off.png',
    );
    await enable(true);
    await openSlow();
    await expect(field(dust.id, 'out-slowR')).toBeVisible({ timeout: 60_000 });
    // UD1: the live rows and the open colour's R / G / B rows stand 2 px apart, like any section's
    const gaps = await editor.getByTestId('inspector-particles-live').evaluate((live) => {
      const rows = [...live.querySelectorAll('.rr-field')].map((r) => r.getBoundingClientRect());
      const drawn = rows.filter((r) => r.height > 0);
      return drawn.slice(1).map((r, i) => Math.round((r.top - drawn[i]!.bottom) * 10) / 10);
    });
    expect(gaps.length).toBeGreaterThan(8);
    expect(new Set(gaps)).toEqual(new Set([2]));

    // U1: Particles, then Dust added to the selection: the rows shown follow the live values
    await editor.getByTestId('hierarchy-row-particles').click();
    await dustRow.click({ modifiers: ['ControlOrMeta'] });
    const shown = editor.locator('[data-testid$="-out-opacity-slider"]');
    await expect(shown).toHaveCount(1, { timeout: 30_000 });
    const entity = /^param-vfx-(.*)-out-opacity/.exec(
      (await shown.getAttribute('data-testid'))!,
    )![1]!;
    for (const v of [2, 3]) {
      await page.evaluate(
        ([id, value]) =>
          window.__renderRiffVfx!.setParam(id as string, 'out.opacity', value as number),
        [entity, v],
      );
      await expect(shown).toHaveAttribute('aria-valuenow', String(v), { timeout: 10_000 });
    }

    // U2: the track on the second id is this param's track: keyed at 0, the click removes that key
    await editor.getByTestId('hierarchy-row-particles').click();
    await client.result('commands.run', { id: 'panel.show', args: { id: 'timeline' } });
    const marker = editor.getByTestId('param-key-vfx-particles-throttle');
    await expect(marker).toHaveAttribute('data-state', 'keyed', { timeout: 60_000 });
    keepShot('RENDER_RIFF_FR2_SHOTS', await shotOf('fr2-inspector.png'), 'fr2-inspector.png');
    await marker.click();
    await expect(marker).not.toHaveAttribute('data-state', 'keyed', { timeout: 10_000 });
    const file = await client.result<TimelineGetResult>('timeline.get', { name: NAME });
    if (file.status !== 'ok') throw new Error(file.status);
    const tracks = (file.timeline as TimelineAsset).tracks;
    expect(tracks).toHaveLength(1);
    expect(tracks[0]).toMatchObject({ kind: 'param', param: OLD });
    expect(JSON.stringify(tracks[0])).toContain('24000');

    // U6: the VFX panel marks the param Dust overrides, in the fixed column (no box moves)
    await menuShowPanel(app.hook, 'vfx-stack');
    await editor.getByTestId('hierarchy-row-particles').click();
    const panel = editor.locator('[data-slot="vfx-stack"]');
    const out = panel.locator('[data-testid="vfx-module"][data-id="out"]');
    await out.getByTestId('vfx-module-open').click({ timeout: 30_000 });
    await out.locator('[data-row="slow"]').getByTestId('vfx-param-color-open').click();
    const slowR = out.locator('.rr-vfx-param[data-param="slowR"]');
    await slowR.scrollIntoViewIfNeeded();
    await expect(slowR.getByTestId('vfx-param-own')).toHaveCount(0);
    const before = await slowR.getByTestId('vfx-param-box').boundingBox();
    await dustRow.click();
    const own = slowR.getByTestId('vfx-param-own');
    await expect(own).toHaveAttribute('aria-label', /^Dust has its own value 0\.5/);
    const after = await slowR.getByTestId('vfx-param-box').boundingBox();
    expect([after!.x, after!.width, after!.height]).toEqual([
      before!.x,
      before!.width,
      before!.height,
    ]);
    await own.hover();
    const tip = editor.getByRole('tooltip');
    await expect(tip).toHaveCount(1); // the row's; the mark has none of its own on top of it
    await expect(tip).toContainText('Dust has its own value 0.5');
    keepShot('RENDER_RIFF_FR2_SHOTS', await shotOf('fr2-panel.png'), 'fr2-panel.png');

    // U11: the HUD names the entities; the row ids stay
    await activateTab(editor, 'Stage 3');
    await expect(editor.getByTestId(`vfx-row-${dust.id}`)).toContainText('Dust');
    await expect(editor.getByTestId('vfx-row-free-particles')).toContainText('Particles');
    keepShot('RENDER_RIFF_FR2_SHOTS', await shotOf('fr2-hud.png'), 'fr2-hud.png');
    expect(await app.hook.diagnostics()).toEqual([]);

    async function shotOf(name: string): Promise<string> {
      const path = test.info().outputPath(name);
      await editor.screenshot({ path });
      return path;
    }
  } finally {
    client.socket.destroy();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(sketchRoot, { recursive: true, force: true });
  }
});
