// SC05 (decision 0022 F, "F1 use cases (acceptance)"): the demo in sketches/ (scenes/f1-demo +
// scripts/f1-demo/*.ts) end to end, with no hardware: the MIDI keyboard device (SC03) and the
// fake sender's demo clip.
//  - The demo scripts load with no diagnostic and type-check against the `.render-riff/types/` and
//    `tsconfig.json` the app writes (what VS Code reports).
//  - Use case 3: while the clip plays, Pose Follower moves Pose Cube to the iPhone pose + offset
//    (the iPhone Camera is posed with the same sample).
//  - Use case 1: keys 0 / 5 in the Game view set CC 16: MIDI Mover lifts MIDI Cube to cc * height.
//  - Use case 2: a note (J, then K) turns the Main Camera's Orbit yaw by `step` through
//    ref(Orbit) and bursts Sparks (Trails lane, Throttle 0): its alive count goes up.
// Values come from the override patch and the VFX stats hook, not from pixels.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { expect, launchApp, test, type Hook } from './fixtures';
import { seedSketchRoot } from './sketch-root';
import { activateTab, openInspector, openMidi, play, toLayout } from './ui';
import { generateDemoClip } from '../../../packages/frame-format/tools/demo-clip';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook';

type Patch = {
  transform?: { t?: number[]; r?: number[]; s?: number[] };
  components?: Record<string, { data: Record<string, unknown> }>;
};

const patchOf = (h: Hook, id: string) =>
  h.page.evaluate(
    (x) => (window.__renderRiffTest!.scripts!.patch()[x] ?? null) as Patch | null,
    id,
  );

// the Sparks entity's own lane of the Trails effect (G1d: lane id = entity id)
const trails = (h: Hook) =>
  h.page.evaluate(() => {
    const s = (
      window as unknown as {
        __renderRiffVfx?: { stats(): { id: string; alive: number | null; throttle: number }[] };
      }
    ).__renderRiffVfx
      ?.stats()
      .find((x) => x.id === 'demo-sparks');
    return s ? { alive: s.alive ?? 0, throttle: s.throttle } : null;
  });

/** tsc over the project as VS Code sees it (the app-written tsconfig.json and types). */
function typeErrors(root: string): string[] {
  const cfg = ts.parseJsonConfigFileContent(
    ts.readConfigFile(join(root, 'tsconfig.json'), ts.sys.readFile).config,
    ts.sys,
    root,
  );
  const program = ts.createProgram({ rootNames: cfg.fileNames, options: cfg.options });
  return ts
    .getPreEmitDiagnostics(program)
    .map(
      (d) =>
        `${d.file?.fileName ?? ''} TS${d.code} ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`,
    );
}

test('SC05: the F1 demo scene: MIDI motion, Orbit + VFX burst on a note, iPhone pose, no hardware', async () => {
  test.setTimeout(240_000);
  const root = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-e2e-f1demo-')), undefined, {
    withDemo: true,
  });
  const userData = mkdtempSync(join(tmpdir(), 'rr-e2e-f1demo-ud-'));
  mkdirSync(join(userData, 'recordings'), { recursive: true });
  writeFileSync(
    join(userData, 'recordings', 'demo.rrclip'),
    await generateDemoClip({ seconds: 3 }),
  );
  const launched = await launchApp({ sketchRoot: root, userData });
  const { hook } = launched;
  const { editor, page } = hook;
  try {
    // the three demo scripts load cleanly and type-check against the written types
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.__renderRiffTest!.scripts!.state()))?.components
            .map((c) => c.id)
            .sort() ?? [],
        { timeout: 30_000 },
      )
      .toEqual(expect.arrayContaining(['midiMover', 'orbitConductor', 'poseFollower']));
    expect(
      (await page.evaluate(() => window.__renderRiffTest!.scripts!.state()))!.diagnostics,
    ).toEqual([]);
    await expect.poll(() => typeErrors(root), { timeout: 30_000 }).toEqual([]);

    // open the demo scene; the output follows
    await expect
      .poll(() => editor.evaluate(() => window.__renderRiffTest!.scene?.state()?.origin ?? null), {
        timeout: 30_000,
      })
      .toBeTruthy();
    expect(
      await editor.evaluate(() =>
        window.__renderRiffTest!.scene!.open!('scenes/f1-demo.scene.json'),
      ),
    ).toEqual({ ok: true, name: 'f1-demo' });
    await expect
      .poll(() => page.evaluate(() => window.__renderRiffTest!.scene!.state()?.name ?? null), {
        timeout: 30_000,
      })
      .toBe('f1-demo');

    // the stage-3 view (capture + VFX lanes + MIDI bindings) in the Game view; the clip plays
    await toLayout(editor, 'production');
    await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
    await page.waitForFunction(() => window.__renderRiffStage3 !== undefined, null, {
      timeout: 30_000,
    });
    await activateTab(editor, 'Game view');
    const view = editor.getByTestId('game-view');
    await expect(view).toHaveAttribute('data-status', 'live', { timeout: 30_000 });
    await page.evaluate(() => window.api!.capture.play({ file: 'demo.rrclip', loop: true }));
    await expect.poll(() => trails(hook), { timeout: 30_000 }).toMatchObject({ throttle: 0 });
    await play(hook);

    // use case 3: Pose Cube = the iPhone pose + offset [0, 0, -1], turned like the phone
    await expect
      .poll(async () => (await patchOf(hook, 'demo-pose-cube'))?.transform?.t ?? null, {
        timeout: 20_000,
      })
      .not.toBeNull();
    const pose = await page.evaluate(() => {
      const p = window.__renderRiffTest!.scripts!.patch();
      return { cube: p['demo-pose-cube']?.transform, cam: p['iphone-camera']?.transform };
    });
    expect(pose.cam?.t).toBeDefined();
    const offset = [0, 0, -1];
    for (let i = 0; i < 3; i++) {
      expect(pose.cube!.t![i]).toBeCloseTo(pose.cam!.t![i]! + offset[i]!, 6);
      expect(pose.cube!.r![i]).toBeCloseTo(pose.cam!.r![i]!, 6);
    }

    // use case 1: the keyboard device (off by default) sets CC 16; MIDI Cube y = cc * height (2)
    const cubeY = async () => (await patchOf(hook, 'demo-midi-cube'))?.transform?.t?.[1] ?? null;
    await expect.poll(cubeY, { timeout: 20_000 }).toBe(0);
    await openMidi(editor);
    const toggle = editor.getByTestId('midi-keymap-toggle');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await openInspector(editor);
    await view.focus();
    await editor.keyboard.press('0');
    await expect.poll(cubeY).toBeCloseTo(2, 6);
    await editor.keyboard.press('5');
    await expect.poll(cubeY).toBeCloseTo((56 / 127) * 2, 6);

    // use case 2: a note turns the camera's Orbit (ref(Orbit)) and bursts Sparks
    const yaw = async () => {
      const v = (await patchOf(hook, 'main-camera'))?.components?.['c-orbit']?.data['yaw'];
      return typeof v === 'number' ? v : null;
    };
    expect(await yaw()).toBeNull();
    expect((await trails(hook))!.alive).toBe(0);
    await editor.keyboard.press('j');
    await expect.poll(yaw).not.toBeNull();
    const first = (await yaw())!;
    await expect
      .poll(async () => (await trails(hook))?.alive ?? 0, { timeout: 20_000 })
      .toBeGreaterThan(0);
    await editor.keyboard.press('k');
    await expect.poll(yaw).toBeCloseTo((first + 30) % 360, 6);
    // every demo instance is still running (none threw)
    const states = await page.evaluate(() =>
      window
        .__renderRiffTest!.scripts!.status()
        ?.instances.filter((i) => i.entity.startsWith('demo-'))
        .map((i) => `${i.entity}:${i.state}`)
        .sort(),
    );
    expect(states).toEqual([
      'demo-conductor:enabled',
      'demo-midi-cube:enabled',
      'demo-pose-follower:enabled',
    ]);
  } finally {
    await launched.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(userData, { recursive: true, force: true });
  }
});
