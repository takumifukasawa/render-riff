// RV01 (review try-out F3): a project switch while a capture recording runs. The switch asks
// first (no = nothing happens, the recording goes on); yes = the recording is stopped and its
// file finalized (not "recovered") before the app switches. Fake iPhone sender, as capture.spec.
// PF04: the question is the editor's notice strip (scene-notice), never a native dialog.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, connect as netConnect } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import type {} from '../src/renderer/src/preload-check'; // Window.api typing
import { expect, launchApp, test, type Hook } from './fixtures';
import { seedSketchRoot } from './sketch-root';

test.describe.configure({ mode: 'serial' });

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

async function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const s = createServer();
    s.once('error', rej);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => res(port));
    });
  });
}

async function startSender(): Promise<{ port: number; proc: ChildProcess }> {
  const port = await freePort();
  const proc = spawn(
    process.execPath,
    [join(repoRoot, 'scripts/fake-sender.mjs'), '--port', String(port), '--no-bonjour', '--quiet'],
    { cwd: repoRoot, stdio: 'ignore' },
  );
  const deadline = Date.now() + 40_000;
  for (;;) {
    const ok = await new Promise<boolean>((res) => {
      const c = netConnect(port, '127.0.0.1');
      c.once('connect', () => (c.destroy(), res(true)));
      c.once('error', () => res(false));
    });
    if (ok) return { port, proc };
    if (Date.now() > deadline) {
      proc.kill();
      throw new Error('fake sender did not start');
    }
    await new Promise((r) => setTimeout(r, 100));
  }
}

const answer = (hook: Hook, a: { open?: string | null }) =>
  hook.app.evaluate((_e, v) => {
    (globalThis as { __renderRiffProjectDialogs?: unknown }).__renderRiffProjectDialogs = v;
  }, a);
const switches = (hook: Hook) =>
  hook.app.evaluate(
    () =>
      (globalThis as { __renderRiffProjectSwitches?: string[] }).__renderRiffProjectSwitches ?? [],
  );
const clickMenu = (hook: Hook, id: string) =>
  hook.app.evaluate(({ Menu }, itemId) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById(itemId);
    if (!item) throw new Error(`no menu item ${itemId}`);
    item.click();
  }, id);
const recording = (editor: Page) =>
  editor.evaluate(async () => {
    const r = await window.api!.capture.listRecordings();
    return r;
  });

test('switching project during a recording asks, then stops and finalizes the clip first', async () => {
  test.setTimeout(240_000);
  const tmp = mkdtempSync(join(tmpdir(), 'rr-e2e-rv01-rec-'));
  const other = join(tmp, 'other-show');
  mkdirSync(other);
  const sender = await startSender();
  const app = await launchApp({ sketchRoot: seedSketchRoot(join(tmp, 'Current')) });
  try {
    const { hook } = app;
    const { editor } = hook;
    await editor.evaluate(
      (p) => window.api!.capture.connect({ kind: 'tcp', host: '127.0.0.1', port: p }),
      sender.port,
    );
    const rec = await editor.evaluate(() => window.api!.capture.startRecording({ maxSeconds: 60 }));
    expect(rec.active).toBe(true);
    // the editor's status store sees the recording (what the switch flow asks about)
    await expect
      .poll(
        () =>
          editor.evaluate(async () => {
            const st = await new Promise<{ recording?: { active: boolean; frames: number } }>(
              (res) => {
                const off = window.api!.capture.onStatus((s) => {
                  off();
                  res(s);
                });
              },
            );
            return (st.recording?.active ?? false) && (st.recording?.frames ?? 0) > 5;
          }),
        { timeout: 30_000 },
      )
      .toBe(true);

    // no = stay: no switch, still recording
    const dialogs: string[] = []; // PF04: a native dialog would come to the front: none may open
    editor.on('dialog', (d) => {
      dialogs.push(d.message());
      void d.dismiss();
    });
    const notice = editor.locator('[data-slot="scene-notice"]');
    await answer(hook, { open: other });
    await clickMenu(hook, 'project-open');
    await expect(notice).toHaveAttribute('data-kind', 'ask');
    await expect(notice).toContainText('A recording is running');
    await expect(editor.getByTestId('scene-notice-ok')).toBeFocused();
    await editor.getByTestId('scene-notice-cancel').click();
    await expect(notice).toHaveCount(0);
    await editor.waitForTimeout(500);
    expect(await switches(hook)).toEqual([]);
    const before = await recording(editor);

    // yes = stop + finalize, then switch
    await clickMenu(hook, 'project-open');
    await expect(notice).toContainText('A recording is running');
    await editor.getByTestId('scene-notice-ok').click();
    await expect.poll(() => switches(hook), { timeout: 30_000 }).toEqual([other]);
    expect(dialogs).toEqual([]);
    const clips = await recording(editor);
    const clip = clips.find((c) => c.file === rec.file);
    expect(clip, JSON.stringify({ before, clips })).toBeTruthy();
    expect(clip!.recovered).toBe(false); // the footer index was written (not an interrupted clip)
    expect(clip!.frames).toBeGreaterThan(5);
  } finally {
    sender.proc.kill();
    await app.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});
