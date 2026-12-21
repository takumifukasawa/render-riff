// SC03 (decision 0022 D): the MIDI debug keymap, a virtual MIDI device fed from the keyboard while
// the Game view has focus, so MIDI work needs no hardware. Off by default; with the MIDI section's
// Keyboard device on, the number keys step CC 16 on channel 1 (slot 1 -> vfx.pointcloud.throttle)
// and J plays note 60: the bound param moves and a project script reading `render-riff/midi` sees
// the CC and the note. Off again: keys no longer reach the device.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type { Entity } from '@render-riff/scene';
import { expect, launchApp, test, type Hook } from './fixtures';
import { seedSketchRoot } from './sketch-root';
import { activateTab, openInspector, openSettings, play, toLayout } from './ui';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook';
import { rot, testEntity } from '../../../packages/scene/src/test-builders';

const PROBE = [
  "import { defineComponent } from 'render-riff';",
  "import { ccRaw, notes } from 'render-riff/midi';",
  '',
  'let last = -1;',
  'let count = 0;',
  '',
  'export const Probe = defineComponent({',
  "  id: 'midiprobe',",
  '  update(self) {',
  "    for (const n of notes()) if (n.type === 'on') { last = n.note; count++; }",
  '    self.entity.transform.t = [ccRaw(1, 16), last, count];',
  '  },',
  '});',
  '',
].join('\n');

const probeEntity: Entity = testEntity({
  id: 'sc03-probe',
  name: 'sc03-probe',
  parent: null,
  transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
  role: 'empty',
  data: {},
  components: [{ id: 'c', type: 'midiprobe', data: {} }],
});

const probeT = (h: Hook) =>
  h.page.evaluate(
    () => window.__renderRiffTest!.scripts!.patch()['sc03-probe']?.transform?.t ?? null,
  );

const throttle = (page: Page) =>
  page.evaluate(
    () =>
      (
        window as unknown as { __renderRiffVfx: { stats(): { id: string; throttle: number }[] } }
      ).__renderRiffVfx
        .stats()
        .find((s) => s.id === 'pointcloud')?.throttle ?? null,
  );

test('SC03: keys in the Game view drive a CC-bound param and render-riff/midi; off = nothing', async () => {
  test.setTimeout(240_000);
  const root = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-e2e-midikeys-')));
  mkdirSync(join(root, 'scripts'), { recursive: true });
  writeFileSync(join(root, 'scripts', 'probe.ts'), PROBE);
  const launched = await launchApp({ sketchRoot: root });
  const { hook } = launched;
  const { editor, page } = hook;
  try {
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.__renderRiffTest!.scripts!.state()))?.components.map(
            (c) => c.id,
          ) ?? [],
        { timeout: 30_000 },
      )
      .toContain('midiprobe');
    await expect
      .poll(() => editor.evaluate(() => window.__renderRiffTest!.scene?.state()?.origin ?? null), {
        timeout: 30_000,
      })
      .toBeTruthy();
    await editor.evaluate(
      (o) => window.__renderRiffTest!.scene!.apply!(o as never),
      [{ op: 'add', entities: [probeEntity] }],
    );

    // the stage-3 view runs the slot -> param bindings; the Game view tab shows it
    await toLayout(editor, 'production');
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    await activateTab(editor, 'Game view');
    const view = editor.getByTestId('game-view');
    await expect(view).toHaveAttribute('data-status', 'live', { timeout: 30_000 });
    await play(hook);
    await expect.poll(() => probeT(hook), { timeout: 20_000 }).toEqual([0, -1, 0]);

    // off by default: keys never reach the device
    await openSettings(editor);
    const toggle = editor.getByTestId('midi-keymap-toggle');
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await view.focus();
    await editor.keyboard.press('0');
    await hook.waitFrames(20);
    expect(await probeT(hook)).toEqual([0, -1, 0]);

    // on: 0 = CC 16 at 127 (slot 1 -> pointcloud Throttle 1), 5 = 56, J = note 60
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await view.focus();
    await editor.keyboard.press('0');
    await expect.poll(async () => (await probeT(hook))?.[0]).toBe(127);
    await expect.poll(() => throttle(page)).toBe(1);
    await editor.keyboard.press('5');
    await expect.poll(async () => (await probeT(hook))?.[0]).toBe(56);
    await expect.poll(() => throttle(page)).toBeCloseTo(56 / 127, 3);
    await editor.keyboard.press('j');
    await expect.poll(async () => (await probeT(hook))?.slice(1)).toEqual([60, 1]);
    await expect(editor.getByTestId('midi-meter-0')).toBeVisible();

    // typing in a text field (the keymap field) is not the device
    await editor.getByTestId('midi-keymap-text').focus();
    await editor.keyboard.press('0');
    await hook.waitFrames(20);
    expect((await probeT(hook))?.[0]).toBe(56);

    // off again: nothing more
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await openInspector(editor);
    await view.focus();
    await editor.keyboard.press('0');
    await editor.keyboard.press('j');
    await hook.waitFrames(20);
    expect(await probeT(hook)).toEqual([56, 60, 1]);
  } finally {
    await launched.close();
  }
});
