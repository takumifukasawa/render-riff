// VM1: the param a MIDI slot drives is picked in the MIDI panel and saved in project.json
// `settings.midi.targets`: slot 1 goes to a SECOND free-particles entity's Throttle, the virtual
// knob moves that entity's lane and not the first one's, nothing jumps when it is assigned, an
// entity that leaves the scene is said, and a restart finds the assignment again.
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { legacyVfxLaneEntity } from '../../../packages/scene/src/vfx-instances';
import type { SceneApplyResult } from '../src/shared/api/methods-document';
import type { ParamsListResult } from '../src/shared/api/methods-params';
import type { VfxApplyApiResult } from '../src/shared/api/methods-vfx';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/live/test-hooks';
import type {} from '../src/renderer/src/stage3/test-hook';
import type {} from '../src/renderer/src/stage3/vfx/dev';
import { launchApiApp } from './api-client';
import { expect, test } from './fixtures';
import { seedSketchRoot } from './sketch-root';
import { activateTab, openMidi, toLayout } from './ui';

/** The default scene's free-particles entity, and the one this test adds. */
const FIRST = 'particles';
const SECOND = 'e-dust';
const TARGET = `vfx.${SECOND}.throttle`;

const waitStage3 = (page: Page) =>
  page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, { timeout: 30_000 });

/** Lane id -> Throttle of the free lanes and of slot 1's default target. */
const throttles = (page: Page) =>
  page.evaluate(() =>
    Object.fromEntries(
      (window.__renderRiffVfx?.stats() ?? [])
        .filter((s) => s.effect === 'freeParticles' || s.id === 'pointcloud')
        .map((s) => [s.id, Math.round(s.throttle * 100) / 100]),
    ),
  );

/** The keyboard device on, and a knob key: '0' = CC 16 at 127, '5' = 56, '1' = 11. */
async function knob(editor: Page, key: string): Promise<void> {
  await editor.getByTestId('game-view').focus();
  await editor.keyboard.press(key);
}
async function openRig(editor: Page): Promise<void> {
  await activateTab(editor, 'Game view');
  await expect(editor.getByTestId('game-view')).toHaveAttribute('data-status', 'live', {
    timeout: 30_000,
  });
  await openMidi(editor);
  const toggle = editor.getByTestId('midi-keymap-toggle');
  if ((await toggle.getAttribute('aria-checked')) !== 'true') await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
}

test('a slot is put on the second free-particles entity in the MIDI panel, saved, and found again', async () => {
  test.setTimeout(300_000);
  const userData = mkdtempSync(join(tmpdir(), 'rr-e2e-vm1-'));
  const sketchRoot = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-e2e-vm1-sk-')));
  const projectFile = join(sketchRoot, 'project.json');
  const project = () =>
    JSON.parse(readFileSync(projectFile, 'utf8')) as {
      project: { settings: Record<string, unknown> };
    };
  writeFileSync(
    projectFile,
    JSON.stringify({
      kind: 'render-riff.project',
      version: 1,
      // surfaceMigrated: without it the app marks the project at its start (F4R)
      project: { name: 'vm1', later: 1, settings: { surfaceMigrated: true, mine: { a: 1 } } },
    }),
  );
  const untouched = readFileSync(projectFile, 'utf8');
  try {
    const first = await launchApiApp({ userData, sketchRoot });
    try {
      const { client } = first;
      const { editor, page } = first.app.hook;
      await toLayout(editor, 'production');
      await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
      await waitStage3(page);
      const dust = legacyVfxLaneEntity(SECOND, 'free-particles', 'Dust');
      Object.assign(dust.components[0]!.data, { throttle: 0.3 });
      await client.result<SceneApplyResult>('scene.apply', {
        ops: [{ op: 'add', entities: [dust] }],
        label: 'dust',
      });
      // VX1b: a named value of the effect with a range is a target too
      const gain = await client.result<VfxApplyApiResult>('vfx.apply', {
        name: 'freeParticles',
        ops: [
          { op: 'insert', path: ['update'], value: { id: 'gain', module: 'Value', range: [1, 3] } },
          { op: 'insert', path: ['update'], value: { id: 'loose', module: 'Value' } },
        ],
        label: 'values',
      });
      expect(gain.errors).toEqual([]);
      const start = { pointcloud: 0, [FIRST]: 0, [SECOND]: 0.3 };
      await expect.poll(() => throttles(page), { timeout: 60_000 }).toEqual(start);

      await openRig(editor);
      const slot = editor.getByTestId('midi-target-0');
      await expect(slot).toHaveAttribute('data-target', 'vfx.pointcloud.throttle');
      await knob(editor, '0'); // the default target follows
      await expect.poll(() => throttles(page)).toEqual({ ...start, pointcloud: 1 });
      expect(readFileSync(projectFile, 'utf8')).toBe(untouched);

      await slot.click();
      const picker = editor.getByTestId('midi-target-picker');
      const gains = async () =>
        (await client.result<ParamsListResult>('params.list', {})).params
          .filter((p) => p.id.endsWith('.gain.value'))
          .map((p) => [p.id, Math.round(Number(p.value) * 100) / 100]);
      const noGain = [`vfx.${FIRST}.gain.value`, 1];
      await picker.getByRole('combobox').fill('loose');
      await expect(picker.getByText(/loose/i)).toHaveCount(0); // no range: not offered
      await picker.getByRole('combobox').fill('dust gain');
      await editor.keyboard.press('Enter');
      await expect(slot).toHaveAttribute('data-target', `vfx.${SECOND}.gain.value`);
      await knob(editor, '5'); // 56 / 127 of 1..3
      await expect.poll(gains).toEqual([noGain, [`vfx.${SECOND}.gain.value`, 1.88]]);
      await knob(editor, '0');
      await expect.poll(gains).toEqual([noGain, [`vfx.${SECOND}.gain.value`, 3]]);

      await slot.click();
      await picker.getByRole('combobox').fill('dust throttle');
      if (process.env['RR_SHOT_PICKER'])
        await editor.screenshot({ path: process.env['RR_SHOT_PICKER'] });
      await editor.keyboard.press('Enter');
      await expect(slot).toHaveText('Dust Throttle');
      await expect(editor.getByTestId('midi-target-0-menu')).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      expect(project()).toMatchObject({
        project: { later: 1, settings: { mine: { a: 1 }, midi: { targets: { '0': TARGET } } } },
      });
      // the knob stands at 1: nothing jumps until it moves
      await first.app.hook.waitFrames(20);
      expect(await throttles(page)).toEqual({ ...start, pointcloud: 1 });
      await knob(editor, '5');
      const moved = { pointcloud: 1, [FIRST]: 0, [SECOND]: 0.44 };
      await expect.poll(() => throttles(page)).toEqual(moved);
      const shot = test.info().outputPath('midi.png');
      await editor.screenshot({ path: shot });
      if (process.env['RR_SHOT']) copyFileSync(shot, process.env['RR_SHOT']);

      // the Show deck names the same target
      await toLayout(editor, 'show');
      await expect(editor.getByTestId('deck-fader-label-0')).toHaveText('Dust Throttle');
      await toLayout(editor, 'production');
      await openMidi(editor);

      // the entity goes: said and kept, the knob moves nothing; it comes back: the slot drives it
      await client.result('scene.apply', { ops: [{ op: 'remove', id: SECOND }], label: 'gone' });
      await expect(slot).toHaveText(`Not in scene: ${TARGET}`);
      await expect.poll(() => throttles(page)).toEqual({ pointcloud: 1, [FIRST]: 0 });
      await knob(editor, '0');
      await first.app.hook.waitFrames(20);
      expect(await throttles(page)).toEqual({ pointcloud: 1, [FIRST]: 0 });
      expect(project().project.settings['midi']).toEqual({ targets: { '0': TARGET } });
      await client.result('scene.apply', {
        ops: [{ op: 'add', entities: [dust] }],
        label: 'back',
      });
      await expect(slot).toHaveText('Dust Throttle');
      await editor.evaluate(() => window.__renderRiffTest!.scene!.flush!());
    } finally {
      await first.app.close();
    }

    const again = await launchApiApp({ userData, sketchRoot });
    try {
      const { editor, page } = again.app.hook;
      await waitStage3(page);
      await expect
        .poll(async () => (await throttles(page))[SECOND], { timeout: 60_000 })
        .toBeDefined();
      await openRig(editor);
      await expect(editor.getByTestId('midi-target-0')).toHaveText('Dust Throttle');
      await expect(editor.getByTestId('midi-target-3')).toHaveAttribute(
        'data-target',
        'vfx.voxels.throttle',
      );
      const before = await throttles(page);
      await knob(editor, '5');
      await expect.poll(() => throttles(page)).toEqual({ ...before, [SECOND]: 0.44 });
      // back to the default: the file has no entry of its own any more
      await editor.getByTestId('midi-target-0-menu').click();
      await editor.getByTestId('midi-target-0-menu-list').getByRole('menuitem').first().click();
      await expect(editor.getByTestId('midi-target-0')).toHaveAttribute(
        'data-target',
        'vfx.pointcloud.throttle',
      );
      expect(project().project.settings).toEqual({ surfaceMigrated: true, mine: { a: 1 } });
    } finally {
      await again.app.close();
    }
  } finally {
    rmSync(userData, { recursive: true, force: true });
    rmSync(sketchRoot, { recursive: true, force: true });
  }
});
