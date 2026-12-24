import { afterEach, describe, expect, it, vi } from 'vitest';
import { guardedHandle, guardedOn, registerSenderRole, trustedOrigins } from './ipc-guard';

const electron = vi.hoisted(() => ({ app: { isPackaged: false } }));
vi.mock('electron', () => electron);

const PAGE = 'http://localhost:5173/?role=editor';

function harness() {
  const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
  const ipc = {
    handle: (ch: string, fn: (e: never, ...a: never[]) => unknown) =>
      void handlers.set(ch, fn as never),
  };
  const call = (ch: string, sender: object, url = PAGE) =>
    handlers.get(ch)!({ sender, senderFrame: { url } });
  return { ipc, call };
}

describe('guardedHandle roles', () => {
  process.env['ELECTRON_RENDERER_URL'] = 'http://localhost:5173';
  const editor = {};
  const output = {};
  const stranger = {};
  registerSenderRole(editor, 'editor');
  registerSenderRole(output, 'output');

  it('an output-only channel rejects the editor window even from the app page', () => {
    const { ipc, call } = harness();
    guardedHandle(ipc, 'last-good:save', () => 'ok', ['output']);
    expect(call('last-good:save', output)).toBe('ok');
    expect(() => call('last-good:save', editor)).toThrow(/not available to this window/);
    expect(() => call('last-good:save', stranger)).toThrow(/not available/);
  });

  it('the role is the registered window identity, not the ?role= the page puts in its URL', () => {
    const { ipc, call } = harness();
    guardedHandle(ipc, 'compiler:compile', () => 'ok', ['output']);
    expect(() => call('compiler:compile', editor, 'http://localhost:5173/?role=output')).toThrow(
      /not available/,
    );
  });

  it('a channel without roles stays open to both windows; a foreign URL is still rejected', () => {
    const { ipc, call } = harness();
    guardedHandle(ipc, 'sketch:load', () => 'ok');
    expect(call('sketch:load', editor)).toBe('ok');
    expect(call('sketch:load', output)).toBe('ok');
    expect(() => call('sketch:load', editor, 'https://evil.example/')).toThrow(/untrusted sender/);
  });
});

describe('guardedOn (AI01)', () => {
  process.env['ELECTRON_RENDERER_URL'] = 'http://localhost:5173';
  const editor = {};
  registerSenderRole(editor, 'editor');

  it('passes the registered role; drops strangers and foreign pages', () => {
    let listener: ((e: unknown, ...a: unknown[]) => void) | null = null;
    const got: unknown[] = [];
    guardedOn(
      { on: (_ch: string, fn: never) => void (listener = fn) } as never,
      'api:reply',
      (role, v) => got.push([role, v]),
    );
    listener!({ sender: editor, senderFrame: { url: PAGE } }, 1);
    listener!({ sender: {}, senderFrame: { url: PAGE } }, 2);
    listener!({ sender: editor, senderFrame: { url: 'https://evil.example/' } }, 3);
    expect(got).toEqual([['editor', 1]]);
  });
});

describe('a packaged app ignores ELECTRON_RENDERER_URL (MS1)', () => {
  afterEach(() => {
    electron.app.isPackaged = false;
  });

  it('a page of that origin is no page of the app; the built one is', () => {
    process.env['ELECTRON_RENDERER_URL'] = 'http://localhost:5173';
    const editor = {};
    registerSenderRole(editor, 'editor');
    const { ipc, call } = harness();
    guardedHandle(ipc, 'sketch:load', () => 'ok');
    const built = trustedOrigins().rendererFileUrl;
    expect(call('sketch:load', editor)).toBe('ok');
    electron.app.isPackaged = true;
    expect(trustedOrigins().devUrl).toBeUndefined();
    expect(() => call('sketch:load', editor)).toThrow(/untrusted sender/);
    expect(call('sketch:load', editor, `${built}?role=editor`)).toBe('ok');
  });
});
