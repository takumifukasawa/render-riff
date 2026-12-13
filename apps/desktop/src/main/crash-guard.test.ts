import { describe, expect, it, vi } from 'vitest';
import { installCrashGuard, type CrashProcess } from './crash-guard';

function fakeProcess() {
  const handlers = new Map<string, (...a: unknown[]) => void>();
  const proc: CrashProcess = {
    on: (event, fn) => {
      handlers.set(event, fn as (...a: unknown[]) => void);
    },
    exit: vi.fn(),
  };
  return { proc, handlers };
}

describe('installCrashGuard (X1-7)', () => {
  it('does nothing outside background mode (Electron keeps its default behaviour)', () => {
    const { proc, handlers } = fakeProcess();
    const write = vi.fn();
    expect(installCrashGuard(proc, {}, write)).toBe(false);
    expect(handlers.size).toBe(0);
    expect(installCrashGuard(proc, { CLAUDECODE: '1', RENDER_RIFF_BACKGROUND: '0' }, write)).toBe(
      false,
    );
  });

  it('background: an uncaught exception goes to stderr and exits with code 1', () => {
    const { proc, handlers } = fakeProcess();
    const write = vi.fn();
    expect(installCrashGuard(proc, { RENDER_RIFF_BACKGROUND: '1' }, write)).toBe(true);
    handlers.get('uncaughtException')?.(new Error('boom'), 'uncaughtException');
    expect(write).toHaveBeenCalledTimes(1);
    expect(String(write.mock.calls[0]?.[0])).toContain('[main] uncaughtException');
    expect(String(write.mock.calls[0]?.[0])).toContain('boom');
    expect(proc.exit).toHaveBeenCalledWith(1);
  });

  it('background (CLAUDECODE): an unhandled rejection exits with code 1, non-Error reasons too', () => {
    const { proc, handlers } = fakeProcess();
    const write = vi.fn();
    installCrashGuard(proc, { CLAUDECODE: '1' }, write);
    handlers.get('unhandledRejection')?.('plain string');
    expect(String(write.mock.calls[0]?.[0])).toContain('[main] unhandledRejection');
    expect(String(write.mock.calls[0]?.[0])).toContain('plain string');
    expect(proc.exit).toHaveBeenCalledWith(1);
  });
});
