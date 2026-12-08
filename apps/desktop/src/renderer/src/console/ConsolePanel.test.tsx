// @vitest-environment jsdom
// SB06: a Console line about a project script has an Open button (the same call as the
// inspector's Open in editor); other lines have none.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { appendConsoleLog, clearConsoleLog, getConsoleLog } from './console-log';
import { ConsolePanel } from './ConsolePanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  clearConsoleLog(getConsoleLog());
  document.body.innerHTML = '';
});

describe('ConsolePanel (SB06)', () => {
  it('Open on a script line opens that file; a plain line has no button', () => {
    const open = vi.fn(async () => ({ ok: true }));
    (window as unknown as { api: unknown }).api = { scriptTools: { open } };
    const log = getConsoleLog();
    appendConsoleLog(log, { level: 'info', source: 'file', message: 'saved' });
    appendConsoleLog(log, {
      level: 'error',
      source: 'script',
      file: 'scripts/boom.ts',
      message: 'boom at scripts/boom.ts:2:31',
    });
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    act(() => root.render(<ConsolePanel />));
    const buttons = host.querySelectorAll<HTMLButtonElement>('[data-testid="console-line-open"]');
    expect(buttons).toHaveLength(1);
    act(() => buttons[0]!.click());
    expect(open).toHaveBeenCalledWith('scripts/boom.ts');
    act(() => root.unmount());
  });

  // RB01 (review B completeness C2)
  it('a line about the scripts folder (trust denied, watchdog stop) has no Open button', () => {
    (window as unknown as { api: unknown }).api = { scriptTools: { open: vi.fn() } };
    const log = getConsoleLog();
    appendConsoleLog(log, {
      level: 'error',
      source: 'script',
      file: 'scripts',
      message: 'scripts Project scripts are off',
    });
    appendConsoleLog(log, {
      level: 'error',
      source: 'script',
      file: 'scripts/spin.js',
      message: 'scripts/spin.js is not loaded',
    });
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    act(() => root.render(<ConsolePanel />));
    expect(host.querySelectorAll('[data-testid="console-line-open"]')).toHaveLength(0);
    act(() => root.unmount());
  });

  it('an Open that fails leaves a Console line saying why', async () => {
    const open = vi.fn(async () => ({ ok: false, reason: 'the OS could not open it: no app' }));
    (window as unknown as { api: unknown }).api = { scriptTools: { open } };
    const log = getConsoleLog();
    appendConsoleLog(log, {
      level: 'error',
      source: 'script',
      file: 'scripts/boom.ts',
      message: 'boom',
    });
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    act(() => root.render(<ConsolePanel />));
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="console-line-open"]')!.click();
      await Promise.resolve();
    });
    const last = log.lines.at(-1)!;
    expect(last).toMatchObject({ level: 'warn', source: 'script' });
    expect(last.message).toMatch(/could not open scripts\/boom\.ts: the OS could not open it/);
    act(() => root.unmount());
  });
});
