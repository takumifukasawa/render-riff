// SB05 (decision 0022 E): the project scripts' safety net.
//  - Trust prompt (RENDER_RIFF_SCRIPT_TRUST=ask; e2e skips it otherwise): the editor asks before
//    the first load, listing what a script can do; "Don't Run" loads no scripts (the component is
//    Missing, the Console and diagnostics.get say why, the answer is kept in userData);
//    File > Run Project Scripts asks again and "Trust and Run" loads them.
//  - Panic Safe stops the project scripts (no instance, the plain scene; SB05b: the built-in Orbit
//    keeps running) until a Restart with Safe off.
//  - Watchdog (RENDER_RIFF_SCRIPT_WATCHDOG_MS=3000): a component that never returns hangs the
//    output in Play; main reloads it without scripts, the editor keeps answering, the Console and
//    the reloaded output say why, and the re-linked Play runs no script (fresh, nothing carried).
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Entity } from '@render-riff/scene';
import { discoveryFile, type ApiInstance } from '../src/main/api/discovery';
import { rawClient } from './api-client';
import { expect, launchApp, test, type Hook } from './fixtures';
import { seedSketchRoot } from './sketch-root';
import { rot, testEntity } from '../../../packages/scene/src/test-builders';

const SPIN = [
  "import { defineComponent } from 'render-riff';",
  'export const Spin = defineComponent({',
  "  id: 'spin',",
  '  update(self, ctx) {',
  '    self.entity.transform.t = [ctx.time, 1, 0];',
  '  },',
  '});',
  '',
].join('\n');

const HANG = [
  "import { defineComponent, prop } from 'render-riff';",
  'export const Hang = defineComponent({',
  "  id: 'hang',",
  '  props: { on: prop.boolean() },',
  '  update(self) {',
  '    if (self.props.on) for (;;) {}',
  '  },',
  '});',
  '',
].join('\n');

const entity = (id: string, type: string, data: Record<string, unknown> = {}): Entity =>
  testEntity({
    id,
    name: id,
    parent: null,
    transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
    role: 'empty',
    data: {},
    components: [{ id: 'c', type, data: data as never }],
  });

type Diag = { file: string; stage: string; message: string };

async function apiOf(hook: Hook, dir: string) {
  const pid = hook.app.process().pid!;
  await expect.poll(() => readdirSync(dir), { timeout: 30_000 }).toContain(`${pid}.json`);
  const inst = JSON.parse(readFileSync(discoveryFile(dir, pid), 'utf8')) as ApiInstance;
  const client = await rawClient(inst.socket);
  await client.result('rr.hello', { token: inst.token });
  return {
    client,
    scriptDiagnostics: async () =>
      (await client.result<{ diagnostics: Diag[] }>('diagnostics.get')).diagnostics.filter(
        (d) => d.stage === 'Script',
      ),
    consoleHas: async (text: string) =>
      (await client.result<{ lines: { message: string }[] }>('console.read', {})).lines.some((l) =>
        l.message.includes(text),
      ),
  };
}

const addEntities = (hook: Hook, entities: Entity[]) =>
  hook.editor.evaluate(
    (o) => window.__renderRiffTest!.scene!.apply!(o as never),
    [{ op: 'add', entities }],
  );

test('trust prompt: denied scripts do not load; File > Run Project Scripts asks again', async () => {
  test.setTimeout(240_000);
  const root = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-e2e-sb05-trust-')));
  mkdirSync(join(root, 'scripts'), { recursive: true });
  writeFileSync(join(root, 'scripts', 'spin.ts'), SPIN);
  const dir = mkdtempSync(join(tmpdir(), 'rr-e2e-sb05-api-'));
  const launched = await launchApp({
    sketchRoot: root,
    env: { RENDER_RIFF_API_ENDPOINT: '1', RENDER_RIFF_API: dir, RENDER_RIFF_SCRIPT_TRUST: 'ask' },
  });
  const { hook } = launched;
  const { editor } = hook;
  const api = await apiOf(hook, dir);
  const state = () => hook.page.evaluate(() => window.__renderRiffTest!.scripts!.state());
  try {
    // the editor asks before the first load; nothing loaded meanwhile
    const dialog = editor.getByTestId('script-trust-dialog');
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    await expect(editor.getByTestId('script-trust-powers')).toContainText('sketch files');
    await expect(editor.getByTestId('script-trust-powers')).toContainText('iPhones');
    await expect(editor.getByTestId('script-trust-powers')).toContainText('MIDI');
    await expect(dialog).toContainText('same rights as the app');
    expect((await state())?.generation ?? 0).toBe(0);

    await editor.getByTestId('script-trust-deny').click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(async () => (await state())?.generation ?? 0).toBeGreaterThan(0);
    expect((await state())!.components).toEqual([]);
    await expect
      .poll(api.scriptDiagnostics, { timeout: 15_000 })
      .toContainEqual(expect.objectContaining({ message: expect.stringContaining('not trusted') }));
    await expect.poll(() => api.consoleHas('not trusted on this machine')).toBe(true);
    // kept per project in userData
    const trust = JSON.parse(readFileSync(join(launched.userData, 'script-trust.json'), 'utf8'));
    expect(Object.values(trust.projects)).toEqual([expect.objectContaining({ decision: 'deny' })]);

    // denied: Play runs no script (the component stays Missing)
    await addEntities(hook, [entity('sb05-spin', 'spin')]);
    await editor.getByTestId('header-play').click();
    await hook.waitFrames(20);
    expect(
      await hook.page.evaluate(
        () => window.__renderRiffTest!.scripts!.patch()['sb05-spin'] ?? null,
      ),
    ).toBeNull();
    await editor.getByTestId('header-stop').click();

    // File > Run Project Scripts asks again; trusted, the scripts load (Edit: the schema)
    await hook.app.evaluate(({ Menu }) =>
      Menu.getApplicationMenu()!.getMenuItemById('scripts-run')!.click(),
    );
    await expect(dialog).toBeVisible({ timeout: 15_000 });
    await editor.getByTestId('script-trust-allow').click();
    await expect
      .poll(async () => (await state())?.components.map((c) => c.id), { timeout: 15_000 })
      .toEqual(['spin']);
    await editor.getByTestId('header-play').click();
    await expect
      .poll(
        () =>
          hook.page.evaluate(
            () => window.__renderRiffTest!.scripts!.patch()['sb05-spin']?.transform?.t?.[1] ?? null,
          ),
        { timeout: 20_000 },
      )
      .toBe(1);
  } finally {
    api.client.socket.destroy();
    await launched.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

/** The reloaded output page, read through main (Playwright's page is stale after a kill). */
const outputEval = <T>(hook: Hook, code: string): Promise<T | null> =>
  hook.app.evaluate(async ({ BrowserWindow }, js) => {
    const w = BrowserWindow.getAllWindows().find((x) =>
      x.webContents.getURL().includes('role=output'),
    );
    if (!w || w.webContents.isCrashed() || w.webContents.isLoading()) return null;
    try {
      return (await w.webContents.executeJavaScript(js)) as never;
    } catch {
      return null;
    }
  }, code) as Promise<T | null>;

test('Panic Safe stops the scripts; the watchdog reloads a hung output without them', async () => {
  test.setTimeout(300_000);
  const root = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-e2e-sb05-hang-')));
  mkdirSync(join(root, 'scripts'), { recursive: true });
  writeFileSync(join(root, 'scripts', 'spin.ts'), SPIN);
  writeFileSync(join(root, 'scripts', 'hang.ts'), HANG);
  const dir = mkdtempSync(join(tmpdir(), 'rr-e2e-sb05-api-'));
  const launched = await launchApp({
    sketchRoot: root,
    env: {
      RENDER_RIFF_API_ENDPOINT: '1',
      RENDER_RIFF_API: dir,
      RENDER_RIFF_SCRIPT_WATCHDOG_MS: '3000',
    },
  });
  const { hook } = launched;
  const { editor } = hook;
  const api = await apiOf(hook, dir);
  const spinY = () =>
    hook.page.evaluate(
      () => window.__renderRiffTest!.scripts!.patch()['sb05-spin']?.transform?.t?.[1] ?? null,
    );
  // SB05b: the built-in Orbit's pose (its patch entry) and the project instances now
  const orbitPose = () =>
    hook.page.evaluate(
      () => window.__renderRiffTest!.scripts!.patch()['sb05-orbit']?.transform?.t ?? null,
    );
  const instanceTypes = () =>
    hook.page.evaluate(() =>
      window
        .__renderRiffTest!.scripts!.status()
        .instances.map((i) => i.type)
        .sort(),
    );
  try {
    await expect
      .poll(() => editor.evaluate(() => window.__renderRiffTest!.scene?.state()?.origin ?? null), {
        timeout: 30_000,
      })
      .toBeTruthy();
    await expect
      .poll(
        async () =>
          (await hook.page.evaluate(() => window.__renderRiffTest!.scripts!.state()))?.components
            .length,
        { timeout: 30_000 },
      )
      .toBe(2);
    await addEntities(hook, [
      entity('sb05-spin', 'spin'),
      entity('sb05-orbit', 'orbit', { target: null, distance: 4, yaw: 0, pitch: 0, lag: 0 }),
    ]);

    // Play: spin runs
    await editor.getByTestId('header-play').click();
    await expect.poll(spinY, { timeout: 20_000 }).toBe(1);

    await expect.poll(orbitPose, { timeout: 20_000 }).not.toBeNull();
    expect(await instanceTypes()).toContain('spin');

    // Panic Safe (SB05b): the project's instance is stopped (the plain scene for it), the
    // built-in Orbit keeps driving its entity
    await editor.getByTestId('panic-bypass').click();
    await expect.poll(async () => (await instanceTypes()).includes('spin')).toBe(false);
    expect(await instanceTypes()).toContain('orbit');
    expect(await spinY()).toBeNull();
    expect(await orbitPose()).not.toBeNull();
    await hook.waitFrames(10);
    expect(await orbitPose()).not.toBeNull(); // still driven after more frames
    expect(
      (await hook.page.evaluate(() => window.__renderRiffTest!.scripts!.status())).instances.every(
        (i) => i.state === 'enabled',
      ),
    ).toBe(true);
    expect(hook.consoleLog.join('\n')).toContain('Panic Safe: the project scripts are stopped');
    // Safe off alone does not start them; Restart does
    await editor.getByTestId('panic-bypass').click();
    await hook.waitFrames(10);
    expect(await spinY()).toBeNull();
    await editor.getByTestId('header-restart').click();
    await expect.poll(spinY, { timeout: 20_000 }).toBe(1);
    expect(await instanceTypes()).toContain('spin');
    await editor.getByTestId('header-stop').click();

    // a component that never returns: Play hangs the output
    await addEntities(hook, [entity('sb05-hang', 'hang', { on: true })]);
    await editor.getByTestId('header-play').click();
    // the watchdog (3 s) reloads the output without scripts; the editor answers meanwhile
    await expect
      .poll(() => api.consoleHas('stopped answering'), { timeout: 60_000, intervals: [500] })
      .toBe(true);
    expect(await editor.evaluate(() => 1 + 1)).toBe(2);
    await expect
      .poll(
        () =>
          outputEval<{ generation: number; components: unknown[]; diagnostics: Diag[] }>(
            hook,
            'window.__renderRiffTest?.scripts?.state() ?? null',
          ),
        { timeout: 90_000, intervals: [500] },
      )
      .toMatchObject({
        components: [],
        diagnostics: [
          expect.objectContaining({ message: expect.stringContaining('Play or Restart') }),
        ],
      });
    await expect
      .poll(api.scriptDiagnostics, { timeout: 15_000 })
      .toContainEqual(
        expect.objectContaining({ message: expect.stringContaining('stopped answering') }),
      );
    // the re-linked Play runs no script, nothing carried over (a fresh page: no project script's patch; the built-in Orbit runs)
    await expect
      .poll(() => outputEval<boolean>(hook, 'window.__renderRiffTest?.play?.playing() ?? null'), {
        timeout: 30_000,
      })
      .toBe(true);
    await hook.editor.waitForTimeout(500);
    expect(
      await outputEval(
        hook,
        "Object.keys(window.__renderRiffTest.scripts.patch()).filter((k) => k === 'sb05-spin' || k === 'sb05-hang')",
      ),
    ).toEqual([]);
    expect(
      await outputEval(
        hook,
        "window.__renderRiffTest.scripts.status().instances.map((i) => i.type).filter((t) => t === 'spin' || t === 'hang')",
      ),
    ).toEqual([]);
  } finally {
    api.client.socket.destroy();
    await launched.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});
