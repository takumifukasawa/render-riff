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
    const open = vi.fn(async () => true);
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
});
