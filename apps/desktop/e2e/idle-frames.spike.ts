// CS06: dropped output frames while the app does nothing. Samples the output's host ticks for
// IDLE_SECONDS (default 60) IDLE_ROUNDS times (default 3) with the frame trace on, and logs per
// round the over-2-vsync count (3+ vsyncs, scripts/vsync.mjs) and what the output process did in
// each (scripts/frame-trace.mjs verdicts). Not part of the e2e check (`*.spike.ts`):
//   npm run build:e2e -w @render-riff/desktop
//   cd apps/desktop && RENDER_RIFF_BACKGROUND=1 npx playwright test -c playwright.spike.config.ts e2e/idle-frames.spike.ts
// IDLE_FRONT=1 (a person at the Mac only: it takes the focus): the output window goes full screen on
// display IDLE_DISPLAY (index in screen.getAllDisplays(), default the last one = an external
// display when attached) and the app comes to the front before sampling: production-like
// conditions. Refused when CLAUDECODE is set (agents must never take the focus).
// CS06_CDP_TRACE=1 adds a Chromium trace per round (e2e/.results; read with scripts/trace-window.mjs).
// Take the machine-wide e2e lock around it (scripts/e2e-lock.sh) when other worktrees may run e2e.
import { test } from './fixtures';
import { classifyVsyncs, intervalsOfTicks } from '../../../scripts/vsync.mjs';
import {
  cdpTraceStart,
  cdpTraceStop,
  explainForLog,
  traceStart,
  traceStop,
} from './frame-attribution';

const SECONDS = Number(process.env['IDLE_SECONDS'] ?? 60);
const ROUNDS = Number(process.env['IDLE_ROUNDS'] ?? 3);

test.use({ app: 'idle-frames' });

test('idle output: host tick intervals over 2 vsync', async ({ hook }) => {
  test.setTimeout((SECONDS * ROUNDS + 60) * 1000);
  const { page } = hook;
  if (process.env['IDLE_FRONT'] === '1') {
    if (process.env['CLAUDECODE'])
      throw new Error('IDLE_FRONT takes the focus: a person runs it, not an agent');
    const shown = await hook.app.evaluate(
      async ({ app, BrowserWindow, screen }, idx) => {
        const win = BrowserWindow.getAllWindows().find((w) =>
          /[?&]role=output\b/.test(w.webContents.getURL()),
        );
        if (!win) return 'no output window';
        const ds = screen.getAllDisplays();
        const d = ds[idx < 0 ? ds.length - 1 : Math.min(idx, ds.length - 1)]!;
        if (process.platform === 'darwin') app.setActivationPolicy('regular');
        win.setBounds(d.bounds);
        win.show();
        win.setFullScreen(true);
        app.focus({ steal: true });
        await new Promise((r) => setTimeout(r, 1500)); // the full-screen animation
        return `display ${d.id} ${d.bounds.width}x${d.bounds.height} @${d.displayFrequency} Hz, full screen ${win.isFullScreen()}`;
      },
      Number(process.env['IDLE_DISPLAY'] ?? -1),
    );
    console.log(`[cs06] idle front: ${shown}`);
  }
  await hook.waitFrames(60);
  let total = 0;
  let totalOver = 0;
  for (let r = 0; r < ROUNDS; r++) {
    await traceStart(page);
    // CS06_CDP_TRACE=1: also a Chromium trace per round (keep rounds short: ~13 MB/s)
    const cdp = await cdpTraceStart(page);
    const ticks = await page.evaluate(
      (ms) => window.__renderRiffTest!.timing.ticks(ms),
      SECONDS * 1000,
    );
    const trace = await traceStop(page);
    await cdpTraceStop(page, cdp, test.info().outputPath(`idle-${r + 1}.trace.json`));
    const ivs = intervalsOfTicks(ticks);
    const { vsync, over, twoVsync } = classifyVsyncs(ivs.map((x) => x.ms));
    const overIvs = ivs.filter((x) => x.ms > 2.5 * vsync);
    total += ivs.length;
    totalOver += over.length;
    console.log(
      `[cs06] idle round ${r + 1}/${ROUNDS}: ${SECONDS} s, n ${ivs.length}, vsync ${vsync.toFixed(2)} ms, 2 vsync ${twoVsync.length}, over 2 vsync ${over.length} ${JSON.stringify(over.map((x) => +x.toFixed(1)))}`,
    );
    console.log(
      `[cs06] idle round ${r + 1} frame trace: ${JSON.stringify(explainForLog(trace, overIvs, vsync, ticks[0] ?? 0))}`,
    );
  }
  console.log(
    `[cs06] idle total: n ${total}, over 2 vsync ${totalOver} (${((totalOver / Math.max(1, total)) * 1e4).toFixed(2)} per 10k intervals, ${(totalOver / ((SECONDS * ROUNDS) / 60)).toFixed(2)} per minute)`,
  );
});
