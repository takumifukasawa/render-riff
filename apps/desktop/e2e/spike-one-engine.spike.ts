// SPIKE SV01 driver (decision 0014 Q142, draft 0018): one engine, several views. Not part of the
// e2e check (matches *.spike.ts, run by playwright.spike.config.ts only). Build + run:
//   cd apps/desktop
//   VITE_SPIKE_ONEENGINE=1 npx electron-vite build --mode e2e --outDir out/spike-sv01
//   RENDER_RIFF_BACKGROUND=1 npx playwright test -c playwright.spike.config.ts spike-one-engine
// Every result is a `[SV01] <name> <json>` line. SV01_ROWS=T,A,B limits the layouts.
// Findings: docs/references/one-engine-views-spike.md.
import { _electron as electron, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { loadavg, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { electronBgExecutable } from '../../../scripts/electron-bg.mjs';
import { e2eLaunchEnv } from '../../../scripts/e2e-launch.mjs';

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MAIN = 'out/spike-sv01/main/index.js';

type Api = {
  setup(c: unknown): Promise<unknown>;
  measure(ms: number): Promise<unknown>;
  info(): unknown;
  reopenOutput(): Promise<unknown>;
  teardown(): Promise<void>;
  load(k: string): void;
  stopLoads(): void;
  setCfg(c: unknown): void;
  firstFrameSinceNavMs(): Promise<number | null>;
  received(): number;
};
type MainApi = {
  state(): unknown;
  capture(w: string): Promise<unknown>;
  reloadEditor(): void;
  crashEditor(): void;
  evalEditor(code: string): Promise<unknown>;
};
declare global {
  interface Window {
    __sv01Spike?: Api;
  }
}

const log = (name: string, v: unknown) =>
  console.log(
    `[SV01] ${name} ${JSON.stringify({ ...(v as object), load1: +loadavg()[0]!.toFixed(2) })}`,
  );

const BASE = {
  out: [1920, 1080],
  scene: [960, 540],
  simN: 1 << 20,
  simK: 24,
  sceneView: true,
  divisor: 1,
};

async function launch(): Promise<{ app: ElectronApplication; userData: string }> {
  const userData = mkdtempSync(join(tmpdir(), 'rr-sv01-'));
  const app = await electron.launch({
    args: [MAIN, `--user-data-dir=${userData}`],
    cwd: appDir,
    executablePath: electronBgExecutable({ quiet: true }) ?? undefined,
    env: {
      ...process.env,
      ...e2eLaunchEnv(appDir),
      RENDER_RIFF_BACKGROUND: '1',
      RENDER_RIFF_E2E: '1',
      RENDER_RIFF_SPIKE_ONEENGINE: '1',
    } as Record<string, string>,
  });
  return { app, userData };
}

async function pageOf(app: ElectronApplication, role: string): Promise<Page> {
  // after a crash the old Page object stays crashed: retry on whatever page has the role now
  for (let i = 0; i < 300; i++) {
    for (const p of app.windows().filter((w) => w.url().includes(`role=${role}`))) {
      try {
        if (await p.evaluate(() => window.__sv01Spike !== undefined)) return p;
      } catch {
        /* crashed or navigating */
      }
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`no ${role} window`);
}

type Win = { pid: number; crashed: boolean; url: string } | null;
type St = { editor: Win; child: Win; output: Win; created: number; gone: string[] };
const brief = (x: unknown) => {
  const st = x as St;
  const w = (v: Win) => (v ? { pid: v.pid, crashed: v.crashed, url: v.url.slice(-30) } : null);
  return { editor: w(st.editor), child: w(st.child), created: st.created, gone: st.gone };
};

const mainApi = (app: ElectronApplication) => ({
  call: <T>(name: keyof MainApi, arg?: string): Promise<T> =>
    app.evaluate(
      (_e, [n, a]) => {
        const api = (globalThis as unknown as { __sv01Main: Record<string, (x?: string) => T> })
          .__sv01Main;
        return api[n]!(a);
      },
      [name, arg] as const,
    ) as Promise<T>,
});
const main = (app: ElectronApplication) => {
  const api = mainApi(app);
  return {
    state: async () => brief(await api.call('state')),
    capture: (w: string) => api.call('capture', w),
    reload: () => api.call('reloadEditor'),
    crash: () => api.call('crashEditor'),
    evalEditor: (code: string) => api.call('evalEditor', code),
  };
};

/** Moves the real (CDP) mouse over the scene-view canvas every ~8 ms while `run` is pending. */
async function withMouse<T>(editor: Page, run: Promise<T>): Promise<T> {
  let done = false;
  const moving = (async () => {
    let i = 0;
    while (!done) {
      const a = (i++ * 0.07) % (2 * Math.PI);
      await editor.mouse.move(320 + 200 * Math.cos(a), 180 + 120 * Math.sin(a));
      await new Promise((r) => setTimeout(r, 8));
    }
  })();
  const r = await run;
  done = true;
  await moving;
  return r;
}

async function row(editor: Page, name: string, ms = 5000) {
  await editor.waitForTimeout(1000);
  const r = await withMouse(
    editor,
    editor.evaluate((m) => window.__sv01Spike!.measure(m), ms),
  );
  log(name, r as object);
}

test('SV01 one engine, several views', async () => {
  test.setTimeout(1_500_000);
  const modes = (process.env['SV01_ROWS'] ?? 'T,A,B').split(',');
  // one app per layout: a crashed editor page cannot be driven by Playwright any more
  for (const mode of modes) {
    const { app, userData } = await launch();
    const m = main(app);
    try {
      const editor = await pageOf(app, 'editor');
      const output = await pageOf(app, 'output');
      const cfg = { ...BASE, mode };
      const s = await editor.evaluate((c) => window.__sv01Spike!.setup(c), cfg);
      log(`${mode} setup`, { setup: s, main: await m.state() });
      await editor.waitForTimeout(2000);
      if (process.env['SV01_LIFECYCLE_ONLY'] !== '1') {
        for (const load of ['idle', 'typing', 'react', 'longtask']) {
          if (load !== 'idle') await editor.evaluate((k) => window.__sv01Spike!.load(k), load);
          await row(editor, `${mode} ${load}`);
          await editor.evaluate(() => window.__sv01Spike!.stopLoads());
        }
        // second view off: the cost of the scene view
        await editor.evaluate(() => window.__sv01Spike!.setCfg({ sceneView: false }));
        await row(editor, `${mode} idle sceneView=off`);
        await editor.evaluate(() => window.__sv01Spike!.setCfg({ sceneView: true }));
        // 60 Hz pacing (render every 2nd tick) under React load
        await editor.evaluate(() => window.__sv01Spike!.setCfg({ divisor: 2 }));
        await editor.evaluate(() => window.__sv01Spike!.load('react'));
        await row(editor, `${mode} react divisor=2`);
        await editor.evaluate(() => window.__sv01Spike!.stopLoads());
        await editor.evaluate(() => window.__sv01Spike!.setCfg({ divisor: 1 }));
        // late encode: the frame is encoded lateMs after the tick so input posted at the tick
        // (B: main thread -> worker) still makes it
        if (mode !== 'T') {
          await editor.evaluate(() => window.__sv01Spike!.setCfg({ lateMs: 4 }));
          for (const load of ['idle', 'react', 'longtask']) {
            if (load !== 'idle') await editor.evaluate((k) => window.__sv01Spike!.load(k), load);
            await row(editor, `${mode} ${load} lateMs=4`);
            await editor.evaluate(() => window.__sv01Spike!.stopLoads());
          }
          await editor.evaluate(() => window.__sv01Spike!.setCfg({ lateMs: 0 }));
        }
        // DPR 2 large output canvas (3840x2160)
        await editor.evaluate((c) => window.__sv01Spike!.setup(c), { ...cfg, out: [3840, 2160] });
        await editor.waitForTimeout(1500);
        await row(editor, `${mode} idle out=4K`);
        await editor.evaluate(() => window.__sv01Spike!.load('react'));
        await row(editor, `${mode} react out=4K`);
        await editor.evaluate(() => window.__sv01Spike!.stopLoads());
      }
      // ---- lifecycle ----
      await editor.evaluate((c) => window.__sv01Spike!.setup(c), cfg);
      await editor.waitForTimeout(1500);
      if (mode === 'T') {
        // the output keeps its own process: measure its frames across an editor reload / crash
        for (const what of ['reload', 'crash'] as const) {
          const meas = output.evaluate(() =>
            (window.__sv01Spike as unknown as { measure(ms: number): Promise<unknown> }).measure(
              4000,
            ),
          );
          await new Promise((r) => setTimeout(r, 1000));
          await (what === 'reload' ? m.reload() : m.crash());
          const outStats = await meas;
          const ev = (code: string) => m.evalEditor(code);
          for (let i = 0; i < 300; i++) {
            if (await ev('window.__sv01Spike !== undefined').catch(() => false)) break;
            await new Promise((r) => setTimeout(r, 100));
          }
          const t0 = Date.now();
          await ev(`window.__sv01Spike.setup(${JSON.stringify(cfg)})`);
          while (!(await ev('window.__sv01Spike.received() > 0')) && Date.now() - t0 < 20_000)
            await new Promise((r) => setTimeout(r, 20));
          log(`T editor ${what}`, {
            outputDuring: outStats,
            sceneStreamBackMs: Date.now() - t0,
            main: await m.state(),
          });
          await new Promise((r) => setTimeout(r, 1000));
        }
      } else {
        log(
          `${mode} reopen output`,
          (await editor.evaluate(() => window.__sv01Spike!.reopenOutput())) as object,
        );
        for (const what of ['reload', 'crash'] as const) {
          const before = await m.capture('child');
          await (what === 'reload' ? m.reload() : m.crash());
          const shots: unknown[] = [];
          for (const [at, wait] of [
            [50, 50],
            [300, 250],
            [1000, 700],
          ] as const) {
            await new Promise((r) => setTimeout(r, wait));
            shots.push({ at, child: await m.capture('child'), main: await m.state() });
          }
          log(`${mode} editor ${what} shots`, { before, shots });
          // through main: Playwright cannot evaluate in a crashed + reloaded page
          const ev = (code: string) => m.evalEditor(code);
          for (let i = 0; i < 300; i++) {
            if (await ev('window.__sv01Spike !== undefined').catch(() => false)) break;
            await new Promise((r) => setTimeout(r, 100));
          }
          const s2 = await ev(`window.__sv01Spike.setup(${JSON.stringify(cfg)})`);
          await new Promise((r) => setTimeout(r, 500));
          log(`${mode} editor ${what}`, {
            setupAfter: s2,
            firstFrameSinceNavMs: await ev('window.__sv01Spike.firstFrameSinceNavMs()'),
            childAfter: await m.capture('child'),
            main: await m.state(),
          });
        }
      }
      await m.evalEditor('window.__sv01Spike.teardown()');
    } finally {
      await app.close();
      rmSync(userData, { recursive: true, force: true });
    }
  }
});
