/**
 * M2e: the start screen stays until the look of the scene is complete. The service starts with the
 * start click and compiles then (material files, post passes, SDF maps, lanes); without the wait the first
 * frames would show meshes in the built-in look. "Complete" is the output's own answer, the one an
 * export waits for in the app (`export.ready`): nothing pending, no compile in flight. A shader
 * that failed counts as done (its line is on the page). Bounded: the scene starts either way.
 */
import type { ExportReady } from '../../desktop/src/renderer/src/host/protocol';

export const FIRST_COMPILE_WAIT_MS = 10_000;
const POLL_MS = 50;

export type FirstCompileDeps = {
  /** The output's `export.ready`. */
  ready: () => Promise<ExportReady>;
  /** Rejects when there is no GPU device: nothing will compile, the page says why. */
  device: Promise<unknown>;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
};

const sleepMs = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms));

/** Resolves (never rejects) with why the wait ended. */
export async function waitFirstCompile(
  d: FirstCompileDeps,
): Promise<'ready' | 'timeout' | 'failed'> {
  const sleep = d.sleep ?? sleepMs;
  let over = false;
  const complete = async (): Promise<'ready' | 'failed'> => {
    while (!over) {
      const r = await d.ready();
      if (r.stage3 && r.compiling === 0 && r.pending.length === 0) return 'ready';
      await sleep(POLL_MS);
    }
    return 'failed';
  };
  const result = await Promise.race([
    complete().catch(() => 'failed' as const),
    d.device.then(
      () => new Promise<never>(() => {}),
      () => 'failed' as const,
    ),
    sleepMs(d.timeoutMs ?? FIRST_COMPILE_WAIT_MS).then(() => 'timeout' as const),
  ]);
  over = true;
  return result;
}
