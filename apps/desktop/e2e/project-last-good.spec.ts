// RV01 (review try-out F1): last-good is per project folder. An applied (never saved) shader
// edit in project A is restored when A opens again, and never shows up in project B, which
// starts from its own file text with nothing dirty (Cmd/Ctrl+S cannot write A's code into B).
// A project switch relaunches the app on the same userData; here that is a second launch on the
// same userData with the other project folder.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, FAST_GLSL, lastGoodFileOf, launchApp, test, type Hook } from './fixtures';
import { seedSketchRoot } from './sketch-root';

test.describe.configure({ mode: 'serial' });

const FREE_FN = 'free-particles.acceleration';
const applyFn = (h: Hook, text: string) =>
  h.editor.evaluate(([id, t]) => window.__renderRiffTest!.functions!.apply(id!, t!), [
    FREE_FN,
    text,
  ] as const);
const editorText = (h: Hook) =>
  h.editor.evaluate((id) => window.__renderRiffTest!.functions!.text(id), FREE_FN);
const dirty = (h: Hook) => h.editor.evaluate(() => window.__renderRiffTest!.functions!.dirty());

test('an applied edit in project A stays in A: project B opens with its own text, nothing dirty', async () => {
  test.setTimeout(300_000);
  const tmp = mkdtempSync(join(tmpdir(), 'rr-e2e-rv01-lg-'));
  const userData = join(tmp, 'userData');
  const a = seedSketchRoot(join(tmp, 'A'));
  const b = seedSketchRoot(join(tmp, 'B'));
  const diskText = readFileSync(join(b, 'default', 'acceleration.glsl'), 'utf8');
  expect(diskText).not.toBe(FAST_GLSL);
  try {
    const first = await launchApp({ userData, sketchRoot: a });
    try {
      const h = first.hook;
      expect((await applyFn(h, FAST_GLSL)).status).toBe('applied');
      const file = lastGoodFileOf(userData, a);
      await expect
        .poll(
          () =>
            existsSync(file)
              ? (JSON.parse(readFileSync(file, 'utf8')) as { sources: Record<string, string> })
                  .sources[FREE_FN]
              : null,
          { timeout: 15_000 },
        )
        .toBe(FAST_GLSL);
    } finally {
      await first.close();
    }

    // "switch" to B: same userData, other project folder
    const second = await launchApp({ userData, sketchRoot: b });
    try {
      const h = second.hook;
      await h.page.evaluate(() => window.__renderRiffTest!.lastGood.restored());
      await expect.poll(() => editorText(h), { timeout: 30_000 }).toBe(diskText);
      expect(await dirty(h)).toEqual([]);
      expect(h.consoleLog.join('\n')).not.toContain('last-good restored: 1 sources');
    } finally {
      await second.close();
    }

    // back to A: its own last-good is still there (the unsaved draft comes back, as before)
    const third = await launchApp({ userData, sketchRoot: a });
    try {
      const h = third.hook;
      await h.page.evaluate(() => window.__renderRiffTest!.lastGood.restored());
      await expect.poll(() => editorText(h), { timeout: 30_000 }).toBe(FAST_GLSL);
      expect(await dirty(h)).toContain(FREE_FN);
    } finally {
      await third.close();
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
