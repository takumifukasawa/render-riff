// Launches the built app in BACKGROUND mode (RENDER_RIFF_BACKGROUND=1: no activation, no
// Dock icon, no focus steal) once per worker and exposes window.__renderRiffTest helpers.
// T411: the app has two windows. `hook.page` is the OUTPUT window (engine side: the
// `__renderRiffTest` engine hooks, `__renderRiffStage3` / `__renderRiffVfx` / `__renderRiffField`,
// canvases); `hook.editor` is the EDITOR window (code editor, HUD, operator panel, keys, and the
// editor half of `__renderRiffTest`: functions / underlines / adopt).
// On macOS the binary is the LSUIElement copy of Electron (scripts/electron-bg.mjs), so not even
// the launch itself can bring the app to the front.
import {
  _electron as electron,
  test as base,
  expect,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {} from '../src/renderer/src/live/test-hooks'; // Window.__renderRiffTest typing
import { seedSketchRoot } from './sketch-root';
import { lastGoodPath } from '../src/main/last-good-name';
import { electronBgExecutable } from '../../../scripts/electron-bg.mjs';
import { e2eLaunchArgs, e2eLaunchEnv } from '../../../scripts/e2e-launch.mjs';
import { checkMarker } from '../../../scripts/e2e-build-marker.mjs';

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** f32 per particle: position vec4 + velocity vec4 (ENGINE_LAYOUT.particle.size / 4). */
export const FLOATS = 8;

/**
 * NOT bounded: the tangential swirl does work, so this integration grows ~e^(0.45 t) and every
 * particle overflows f32 to Inf / NaN after ~200 s of running it (FAST_GLSL: ~60 s), measured
 * in the app (F406). A spec that reads particle state must not inherit minutes of it from earlier
 * specs: give it its own app (`test.use({ app: '<file>' })`, below).
 */
export const BASE_GLSL = `vec3 acceleration(vec3 position, vec3 velocity, float time) {
    // Swirl around the Y axis with a little drag.
    vec3 swirl = vec3(-position.z, 0.0, position.x) * 0.5;
    return swirl - velocity * 0.1;
}
`;
export const FAST_GLSL = BASE_GLSL.replace('* 0.5;', '* 4.0;').replace(
  'velocity * 0.1',
  'velocity * 0.0',
);
/** Naga rejects: `vel` is undeclared. */
export const UNDEFINED_VAR_GLSL = BASE_GLSL.replace('velocity * 0.1', 'vel * 0.1');
/** Naga rejects: assigning a vec3 to a float is a type error. */
export const TYPE_ERROR_GLSL = BASE_GLSL.replace(
  'return swirl - velocity * 0.1;',
  'float f = swirl;\n    return swirl;',
);
/** Naga accepts, WebGPU (Tint) rejects with a positioned message (natural, not a substitution). */
export const SMOOTHSTEP_GLSL = `vec3 acceleration(vec3 position, vec3 velocity, float time) {
    // natural WebGPU-only error
    return vec3(smoothstep(1.0, 1.0, 0.5)) - velocity;
}
`;

export interface Diag {
  stage: string;
  path: string;
  message: string;
  range: { from: number; to: number } | null;
}
export interface Outcome {
  revision: number;
  status: string;
  diagnostics: Diag[] | null;
  substitution: string | null;
}
export interface Stats {
  frames: number;
  computeRevision: number | null;
}
type Substitution = 'undefined-identifier' | 'no-entry-point';

export interface Hook {
  /** The OUTPUT window (T411): engine-side hooks, canvases. */
  page: Page;
  /** The EDITOR window (T411): code editor, HUD / operator panel, keyboard input. */
  editor: Page;
  app: ElectronApplication;
  /** Every console message of both pages since launch ("[type] text"). */
  consoleLog: string[];
  /** Temp sketch root the app reads/writes (seeded from the tracked sketches/). */
  sketchRoot: string;
  apply(text: string, opts?: { substitution?: Substitution }): Promise<Outcome>;
  /** Fire two applies without awaiting between them (overlapping in flight). */
  applyOverlapping(first: string, second: string): Promise<[Outcome, Outcome]>;
  diagnostics(): Promise<Diag[]>;
  underlines(): Promise<string[]>;
  stats(): Promise<Stats>;
  particles(n: number): Promise<number[]>;
  waitFrames(n: number): Promise<void>;
  /** Make the compiler host behave as if the crash cap tripped (main-process test hook). */
  forceCompilerCap(): Promise<void>;
}

/** Role of an app window page (`?role=` of the renderer URL), or null (monitor windows, ...). */
export function pageRole(p: Page): 'output' | 'editor' | null {
  const m = /[?&]role=(output|editor)\b/.exec(p.url());
  return (m?.[1] as 'output' | 'editor' | undefined) ?? null;
}

/**
 * Decision 0011 #16: one `capturePage` "not black" smoke per window. Captures every BrowserWindow
 * (output, editor, monitor windows) in the main process and returns the mean of its RGB bytes
 * (0..255) with the window's URL. The off-screen background windows keep rendering, so this does
 * not need a visible window; it never focuses anything.
 */
export async function captureWindows(
  app: ElectronApplication,
): Promise<Array<{ url: string; width: number; height: number; mean: number }>> {
  return app.evaluate(async ({ BrowserWindow }) => {
    const out: Array<{ url: string; width: number; height: number; mean: number }> = [];
    for (const w of BrowserWindow.getAllWindows()) {
      const img = await w.webContents.capturePage();
      const { width, height } = img.getSize();
      const bmp = img.toBitmap(); // BGRA
      let sum = 0;
      let n = 0;
      for (let i = 0; i + 3 < bmp.length; i += 4 * 7) {
        sum += bmp[i]! + bmp[i + 1]! + bmp[i + 2]!;
        n += 3;
      }
      out.push({ url: w.webContents.getURL(), width, height, mean: n ? sum / n : 0 });
    }
    return out;
  });
}

/** The two app windows (T411): waits until both exist. */
export async function appPages(
  app: ElectronApplication,
  timeoutMs = 90_000,
): Promise<{ output: Page; editor: Page }> {
  const t0 = Date.now();
  for (;;) {
    const ws = app.windows();
    const output = ws.find((w) => pageRole(w) === 'output');
    const editor = ws.find((w) => pageRole(w) === 'editor');
    if (output && editor) return { output, editor };
    if (Date.now() - t0 > timeoutMs) throw new Error('app windows (output + editor) not found');
    await app.waitForEvent('window', { timeout: 1000 }).catch(() => {});
  }
}

/** RV01: the last-good file of the project `sketchRoot` (one file per project folder). */
export function lastGoodFileOf(userData: string, sketchRoot: string): string {
  return lastGoodPath(userData, sketchRoot);
}

/** A launched app + its hook; `close()` quits it and removes the temp sketch root. */
export interface Launched {
  hook: Hook;
  /** The app's `--user-data-dir` (a temp dir: the last-good files live here). */
  userData: string;
  close(): Promise<void>;
}

/**
 * Launch the built app in background mode on a temp sketch root and a temp `--user-data-dir`
 * (T410: last-good persistence writes there, so a run never reads or writes the real userData).
 * Pass `userData` to restart an app on the same user data, `sketchRoot` (seeded by the caller with
 * `seedSketchRoot`, not removed on close) to restart it on the same sketch folder (SC01 scenes).
 * RV01: `userData` without `sketchRoot` restarts on the same project too (a folder seeded once
 * inside that user data, `e2e-project/`, removed with it), as the real app reopens its last
 * project: last-good is per project folder.
 */
export async function launchApp(
  opts: {
    userData?: string;
    sketchRoot?: string;
    env?: Record<string, string>;
    /** RF04: extra Chromium / Electron switches (e.g. `--force-device-scale-factor=2`). */
    args?: string[];
  } = {},
): Promise<Launched> {
  // The app's sketch root is a temp copy of the tracked sketches/, so a run never writes the
  // repo tree (RENDER_RIFF_SKETCH_ROOT is honoured by unpackaged builds only).
  const stale = checkMarker(appDir);
  if (stale) throw new Error(stale);
  const ownsSketchRoot = !opts.sketchRoot && !opts.userData;
  const ownsUserData = !opts.userData;
  const userData = opts.userData ?? mkdtempSync(join(tmpdir(), 'rr-e2e-userdata-'));
  const sameProject = join(userData, 'e2e-project');
  const sketchRoot =
    opts.sketchRoot ??
    (opts.userData
      ? existsSync(sameProject)
        ? sameProject
        : seedSketchRoot(sameProject)
      : seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-e2e-sketches-'))));
  const app = await electron.launch({
    args: [...e2eLaunchArgs(userData), ...(opts.args ?? [])],
    cwd: appDir,
    executablePath: electronBgExecutable({ quiet: true }) ?? undefined,
    env: {
      ...process.env,
      ...e2eLaunchEnv(appDir),
      RENDER_RIFF_BACKGROUND: '1',
      RENDER_RIFF_SKETCH_ROOT: sketchRoot,
      RENDER_RIFF_E2E: '1',
      // PJ02: New Project copies this (the e2e build's app path is out-e2e/main, not apps/desktop)
      RENDER_RIFF_SAMPLE_PROJECT: join(appDir, '..', '..', 'sketches'),
      ...opts.env,
    } as Record<string, string>,
  });
  const close = async () => {
    await app.close();
    if (ownsSketchRoot) rmSync(sketchRoot, { recursive: true, force: true });
    if (ownsUserData) rmSync(userData, { recursive: true, force: true });
  };
  try {
    const { output: page, editor } = await appPages(app);
    const consoleLog: string[] = [];
    for (const p of [page, editor])
      p.on('console', (m) => consoleLog.push(`[${m.type()}] ${m.text()}`));
    for (const p of [page, editor])
      await p.waitForFunction(() => window.__renderRiffTest !== undefined, null, {
        timeout: 90_000,
      });
    const hook: Hook = {
      page,
      editor,
      app,
      sketchRoot,
      consoleLog,
      forceCompilerCap: () =>
        app.evaluate(() => {
          (
            globalThis as unknown as { __renderRiffCompilerHost: { forceCap(): void } }
          ).__renderRiffCompilerHost.forceCap();
        }),
      // the editor shows the text (as before T411), the output side applies it
      apply: async (text, o) => {
        await editor.evaluate((t) => window.__renderRiffTest!.adopt!(t), text);
        return page.evaluate(([t, x]) => window.__renderRiffTest!.apply(t, x) as never, [
          text,
          o,
        ] as const);
      },
      applyOverlapping: async (first, second) => {
        // the editor ends up showing the second text (as two adopts did before T411)
        await editor.evaluate((t) => window.__renderRiffTest!.adopt!(t), second);
        return page.evaluate(
          ([a, b]) => {
            const h = window.__renderRiffTest!;
            return Promise.all([h.apply(a), h.apply(b)]) as never;
          },
          [first, second] as const,
        );
      },
      diagnostics: () => page.evaluate(() => [...window.__renderRiffTest!.diagnostics()] as never),
      underlines: () => editor.evaluate(() => window.__renderRiffTest!.underlines()),
      stats: () => page.evaluate(() => window.__renderRiffTest!.engineStats()),
      particles: (n) => page.evaluate((k) => window.__renderRiffTest!.readParticles(k), n),
      async waitFrames(n) {
        const start = (await hook.stats()).frames;
        await expect
          .poll(async () => (await hook.stats()).frames, { timeout: 20_000 })
          .toBeGreaterThanOrEqual(start + n);
      },
    };
    await expect
      .poll(async () => (await hook.stats()).frames, { timeout: 60_000 })
      .toBeGreaterThan(30);
    return { hook, userData, close };
  } catch (e) {
    await close();
    throw e;
  }
}

export const test = base.extend<object, { app: string; hook: Hook }>({
  /**
   * Which worker app a spec file runs in. Every file on the default `'shared'` shares one app (and
   * its state: live sources, particle state, layout). A file that sets its own value
   * (`test.use({ app: 'stage1' })`) runs in a worker of its own, i.e. a fresh app: Playwright
   * starts a new worker whenever a worker option differs (F406: stage-1 particle readbacks).
   */
  app: ['shared', { scope: 'worker', option: true }],
  hook: [
    async ({ app: group }, provide) => {
      void group; // a dependency only: a different value = a different worker = a new app
      const app = await launchApp();
      try {
        await provide(app.hook);
      } finally {
        await app.close();
      }
    },
    // App launch + first frames are slow on a loaded host: allow it its own generous budget.
    { scope: 'worker', timeout: 150_000 },
  ],
});
export { expect };
