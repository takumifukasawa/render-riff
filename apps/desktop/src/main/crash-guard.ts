import { isBackgroundMode, type Env } from './window-options';

/** The slice of `process` the guard uses (a fake in the tests). */
export interface CrashProcess {
  on(event: string, fn: (reason: unknown) => void): unknown;
  exit(code: number): unknown;
}

function describeError(e: unknown): string {
  if (e instanceof Error) return e.stack ?? `${e.name}: ${e.message}`;
  return String(e);
}

/**
 * X1-7: in background mode (agents / e2e) Electron's native "A JavaScript error occurred in the
 * main process" dialog would appear on the user's screen. Registering these listeners suppresses
 * it: the error goes to stderr (the dev / e2e log) and the process exits non-zero. Outside
 * background mode nothing is installed (Electron's default stays). Returns whether it installed.
 * Import order: `crash-guard-boot.ts` is main's first import, so only an ESM import-resolution
 * failure (which happens before any module runs) is not covered (docs/learnings.md 2026-12-13).
 */
export function installCrashGuard(
  proc: CrashProcess,
  env: Env,
  write: (text: string) => void,
): boolean {
  if (!isBackgroundMode(env)) return false;
  const die = (kind: string, e: unknown): void => {
    write(`[main] ${kind}: ${describeError(e)}\n`);
    proc.exit(1);
  };
  proc.on('uncaughtException', (e: unknown) => die('uncaughtException', e));
  proc.on('unhandledRejection', (e: unknown) => die('unhandledRejection', e));
  return true;
}
