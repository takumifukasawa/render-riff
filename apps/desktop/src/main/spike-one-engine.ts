// SPIKE SV01 (dev-only): main-process side of the one-engine-several-views experiment (decision
// 0014 Q142, draft 0018). Active only when RENDER_RIFF_SPIKE_ONEENGINE=1 and the app is not
// packaged. It lets the EDITOR window open one same-origin `window.open` child (the output window
// of layouts A / B) with the off-screen background options, and exposes `globalThis.__sv01Main`
// for e2e/spike-one-engine.spike.ts (reload / crash the editor, inspect / capture the child).
// Findings: docs/references/one-engine-views-spike.md.
import { BrowserWindow, screen, type WebContents } from 'electron';
import { isOffscreen, windowOptionsFor, type Env } from './window-options';

export function isSpikeOneEngine(env: Env, packaged: boolean): boolean {
  return !packaged && env['RENDER_RIFF_SPIKE_ONEENGINE'] === '1';
}

const displays = () => screen.getAllDisplays().map((d) => d.bounds);

export function installSpikeOneEngine(
  editor: BrowserWindow,
  env: Env,
  output: () => BrowserWindow | null,
): void {
  const opts = windowOptionsFor(env, displays());
  let child: BrowserWindow | null = null;
  let created = 0;
  const gone: string[] = [];
  editor.webContents.setWindowOpenHandler(() => ({
    action: 'allow',
    overrideBrowserWindowOptions: {
      width: 1280,
      height: 720,
      ...opts.offscreen,
      show: opts.show,
      backgroundColor: '#000000',
      webPreferences: { backgroundThrottling: false },
    },
  }));
  editor.webContents.on('did-create-window', (w) => {
    child = w;
    created++;
    w.webContents.on('render-process-gone', (_e, d) => gone.push(`child:${d.reason}`));
    if (opts.showInactiveOnReady) w.showInactive();
  });
  editor.webContents.on('render-process-gone', (_e, d) => gone.push(`editor:${d.reason}`));

  const info = (w: BrowserWindow | null) =>
    w && !w.isDestroyed()
      ? {
          pid: w.webContents.getOSProcessId(),
          crashed: w.webContents.isCrashed(),
          url: w.webContents.getURL(),
          visible: w.isVisible(),
          focused: w.isFocused(),
          offscreen: isOffscreen(w.getBounds(), displays()),
        }
      : null;

  /** Mean RGB and centre pixel of a window (capturePage; never focuses). */
  const capture = async (wc: WebContents | undefined) => {
    if (!wc || wc.isDestroyed()) return null;
    try {
      const img = await wc.capturePage();
      const { width, height } = img.getSize();
      const bmp = img.toBitmap(); // BGRA
      let sum = 0;
      for (let i = 0; i < bmp.length; i += 16) sum += bmp[i]! + bmp[i + 1]! + bmp[i + 2]!;
      const mean = sum / ((bmp.length / 16) * 3);
      return { width, height, mean: +mean.toFixed(1), empty: img.isEmpty() };
    } catch (e) {
      return { error: String(e) };
    }
  };

  const api = {
    state: () => ({
      editor: info(editor),
      child: info(child),
      output: info(output()),
      created,
      gone: gone.slice(),
    }),
    capture: async (which: 'editor' | 'child' | 'output') => {
      const w = which === 'editor' ? editor : which === 'child' ? child : output();
      return w && !w.isDestroyed() ? capture(w.webContents) : null;
    },
    reloadEditor: () => editor.webContents.reload(),
    crashEditor: () => editor.webContents.forcefullyCrashRenderer(),
    /** Runs `code` in the editor page (Playwright cannot re-attach to a crashed + reloaded page). */
    evalEditor: (code: string): Promise<unknown> => editor.webContents.executeJavaScript(code),
  };
  (globalThis as { __sv01Main?: typeof api }).__sv01Main = api;
}
