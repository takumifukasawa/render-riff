// Decision 0026 (CS05): helpers for frame-budget asserts that count only the over-2-vsync host tick
// intervals inside the measured action's time (scripts/vsync.mjs `attributeOverVsyncs`).
import type { Page } from '@playwright/test';
import { clockOffset, type AttributedInterval } from '../../../scripts/vsync.mjs';
import {
  describeExplained,
  explainInterval,
  explainOverVsyncs,
  summarizeVerdicts,
  type FrameTrace,
} from '../../../scripts/frame-trace.mjs';

/** A page's wall clock (ms since the epoch), the clock `timing.ticks` uses. */
export const wallNow = (p: Page): Promise<number> =>
  p.evaluate(() => performance.timeOrigin + performance.now());

/**
 * Offset of `other`'s wall clock from `base`'s (other = base + offset) and its error bound, from
 * `n` round trips through the test process. Two renderer processes each derive their
 * `performance.timeOrigin` on their own, so times from another page are shifted by this before
 * they are compared with `base`'s ticks. Do not call while either page's main thread is blocked.
 */
export async function alignClocks(
  base: Page,
  other: Page,
  n = 8,
): Promise<{ offset: number; err: number }> {
  const samples: Array<{ before: number; other: number; after: number }> = [];
  for (let i = 0; i < n; i++) {
    const before = await wallNow(base);
    const o = await wallNow(other);
    const after = await wallNow(base);
    samples.push({ before, other: o, after });
  }
  return clockOffset(samples);
}

/** Over-2-vsync intervals outside the action, for the log (ms, offset in the window, distance). */
export const describeOutside = (xs: AttributedInterval[], t0: number) =>
  xs.map((x) => ({
    ms: +x.ms.toFixed(1),
    at: +(x.start - t0).toFixed(0),
    fromAction: x.fromAction === null ? null : +x.fromAction.toFixed(0),
    action: x.action,
  }));

/** CS06: start the output's frame trace (test hooks; scripts/frame-trace.mjs explains the drops). */
export const traceStart = (p: Page): Promise<void> =>
  p.evaluate(() => window.__renderRiffTest!.timing.traceStart());
export const traceStop = (p: Page): Promise<FrameTrace> =>
  p.evaluate(() => window.__renderRiffTest!.timing.traceStop()) as Promise<FrameTrace>;

/**
 * CS06: what the output process did during each given over-2-vsync interval (verdict app-tick /
 * main-thread / gpu / drawable / no-frame, scripts/frame-trace.mjs), for the log; plus a count of
 * the verdicts of every 3+ vsync interval anywhere in the trace.
 */
export function explainForLog(
  trace: FrameTrace,
  intervals: Array<{ start: number; end: number }>,
  vsync: number,
  t0: number,
) {
  const each = intervals.map((iv) =>
    describeExplained({ start: iv.start, ...explainInterval(trace, iv, vsync) }, t0),
  );
  const all = explainOverVsyncs(trace, vsync);
  const q = (xs: number[]) => {
    const v = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
    if (v.length === 0) return null;
    return { med: +v[Math.floor(v.length / 2)]!.toFixed(2), max: +v.at(-1)!.toFixed(1) };
  };
  const tk = trace.ticks;
  return {
    each,
    all: summarizeVerdicts(all),
    allN: all.length,
    ticks: tk.length,
    submitted: tk.filter((t) => t.gpuDone !== null).length,
    tick: q(tk.map((t) => t.end - t.start)),
    gct: q(tk.map((t) => t.gct)),
    submit: q(tk.map((t) => t.submit)),
    gpu: q(tk.map((t) => (t.gpuDone === null ? NaN : t.gpuDone - t.end))),
    stalls: { n: trace.stalls.length, max: q(trace.stalls.map((s) => s[1]))?.max ?? 0 },
    longFrames: trace.longFrames.length,
    messages: trace.messages.length,
  };
}

/**
 * CS06, opt-in (`CS06_CDP_TRACE=1`): a Chromium trace (CDP Tracing) of the output page with the
 * timeline, V8 (GC) and GPU categories, for the drops the frame trace cannot name (a main-thread
 * stall outside the host tick). `stop` writes it to `e2e/.results/<name>.trace.json` with a
 * `cs06-sync` TimeStamp event whose wall clock is in `meta.syncWall` (trace ts are µs on the
 * monotonic clock: wall = syncWall + (ts - syncTs) / 1000). Returns null when not enabled.
 */
export async function cdpTraceStart(page: Page) {
  if (process.env['CS06_CDP_TRACE'] !== '1') return null;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Tracing.start', {
    transferMode: 'ReturnAsStream',
    traceConfig: {
      recordMode: 'recordContinuously',
      includedCategories: [
        'devtools.timeline',
        'disabled-by-default-devtools.timeline',
        'disabled-by-default-devtools.timeline.frame',
        'v8',
        'v8.execute',
        'disabled-by-default-v8.gc',
        'blink',
        'gpu',
        'viz',
        'cc',
        'toplevel',
      ],
    },
  } as never);
  return cdp;
}

export async function cdpTraceStop(
  page: Page,
  cdp: Awaited<ReturnType<typeof cdpTraceStart>>,
  file: string,
): Promise<void> {
  if (!cdp) return;
  const syncWall = await page.evaluate(() => {
    const w = performance.timeOrigin + performance.now();
    console.timeStamp('cs06-sync');
    return w;
  });
  const done = new Promise<{ stream: string }>((r) =>
    cdp.once('Tracing.tracingComplete', (e) => r(e as { stream: string })),
  );
  await cdp.send('Tracing.end');
  const { stream } = await done;
  const { writeFileSync } = await import('node:fs');
  let out = '';
  for (;;) {
    const c = (await cdp.send('IO.read', { handle: stream })) as {
      data: string;
      eof: boolean;
      base64Encoded?: boolean;
    };
    out += c.base64Encoded ? Buffer.from(c.data, 'base64').toString() : c.data;
    if (c.eof) break;
  }
  await cdp.send('IO.close', { handle: stream });
  writeFileSync(file, JSON.stringify({ meta: { syncWall }, trace: JSON.parse(out) }));
  await cdp.detach();
}
