// @vitest-environment jsdom
// SB06: a Console line about a project script has an Open button (the same call as the
// inspector's Open in editor); other lines have none.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { appendConsoleLog, clearConsoleLog, getConsoleLog } from './console-log';
import { ConsolePanel } from './ConsolePanel';
import { createViewKeeper, restoreViewKeeper } from '../shell/view-keeper';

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

describe('ConsolePanel following the newest line (SH2)', () => {
  /** jsdom has no layout: 10 px a line in a 50 px list; an element outside the document has none. */
  function layout(list: HTMLElement, host: HTMLElement) {
    let top = 0;
    const full = () => (list.isConnected ? list.querySelectorAll('[data-level]').length * 10 : 0);
    const max = () => Math.max(0, full() - 50);
    Object.defineProperties(list, {
      scrollHeight: { get: full },
      clientHeight: { get: () => (list.isConnected ? 50 : 0) },
      scrollTop: {
        get: () => (list.isConnected ? Math.min(top, max()) : 0),
        set: (v: number) => {
          if (list.isConnected) top = Math.min(Math.max(0, v), max());
        },
      },
    });
    host.getClientRects = () => (host.isConnected ? [{}] : []) as unknown as DOMRectList;
    return { lose: () => void (top = 0) };
  }
  const add = (n: number) =>
    act(() => {
      for (let i = 0; i < n; i++)
        appendConsoleLog(getConsoleLog(), { level: 'info', source: 'file', message: `m${i}` });
    });

  function setup() {
    const host = document.createElement('div');
    document.body.append(host);
    const keeper = createViewKeeper(host);
    const root = createRoot(host);
    act(() => root.render(<ConsolePanel />));
    const list = host.querySelector<HTMLElement>('[role="log"]')!;
    const { lose } = layout(list, host);
    const scrolled = () => act(() => void list.dispatchEvent(new Event('scroll')));
    return {
      list,
      scrolled,
      /** Another tab is chosen, `n` lines arrive, the Console's tab is chosen again. */
      hideAddShow: (n: number) => {
        host.remove();
        lose(); // the browser drops the offset with the layout box
        add(n);
        document.body.append(host);
        restoreViewKeeper(keeper);
        scrolled();
        restoreViewKeeper(keeper); // the shell's next frame
        scrolled();
      },
      end: () => list.scrollHeight - 50,
      done: () => {
        act(() => root.unmount());
        keeper.dispose();
      },
    };
  }

  it('shown again it stands at its end and goes on following', () => {
    for (const before of [3, 20]) {
      clearConsoleLog(getConsoleLog());
      const c = setup(); // 3 lines: never scrolled before it was hidden
      add(before);
      if (before === 20) c.scrolled();
      c.hideAddShow(15);
      expect(c.list.scrollTop).toBe(c.end());
      add(5);
      expect(c.list.scrollTop).toBe(c.end());
      c.done();
    }
  });

  it('scrolled up by the user it stays where it was', () => {
    const c = setup();
    add(20);
    c.scrolled();
    c.list.scrollTop = 40;
    c.scrolled();
    c.hideAddShow(15);
    expect(c.list.scrollTop).toBe(40);
    add(5);
    expect(c.list.scrollTop).toBe(40);
    c.list.scrollTop = 10_000; // back at the end: it follows again
    c.scrolled();
    add(5);
    expect(c.list.scrollTop).toBe(c.end());
    c.done();
  });
});
