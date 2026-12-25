// @vitest-environment jsdom
// UI04: the designed title bar in a DOM: only for Windows / Linux kinds, the caption buttons call
// the chrome API, the menu comes from main's model, Left / Right switch menus, a leaf runs by path.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppMenuModel } from '../../../shared/app-menu';
import { TitleBar } from './TitleBar';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const model: AppMenuModel = [
  {
    label: 'File',
    entries: [
      { kind: 'item', label: 'New Project...', enabled: true, shortcut: 'Ctrl+Shift+N' },
      { kind: 'separator' },
      {
        kind: 'item',
        label: 'Open Recent',
        enabled: true,
        submenu: [{ kind: 'item', label: 'proj-a', enabled: true }],
      },
    ],
  },
  { label: 'Edit', entries: [{ kind: 'item', label: 'Copy', enabled: true, shortcut: 'Ctrl+C' }] },
];
const chrome = {
  minimize: vi.fn(() => Promise.resolve()),
  toggleMaximize: vi.fn(() => Promise.resolve()),
  close: vi.fn(() => Promise.resolve()),
  isMaximized: vi.fn(() => Promise.resolve(false)),
  menuModel: vi.fn(() => Promise.resolve(model)),
  runMenu: vi.fn((path: number[]) => Promise.resolve(path.length > 0)),
  onMaximizedChanged: vi.fn(() => () => {}),
};

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  (window as unknown as { api: unknown }).api = { chrome };
  for (const f of Object.values(chrome)) f.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = '';
  delete document.documentElement.dataset['titlebar'];
});

const flush = () => act(async () => void (await Promise.resolve()));
const mount = async (kind: string) => {
  document.documentElement.dataset['titlebar'] = kind;
  act(() => root.render(<TitleBar />));
  await flush();
  await flush();
};
const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const click = (el: Element) =>
  act(async () => void el.dispatchEvent(new MouseEvent('click', { bubbles: true })));
const key = (el: Element, k: string) =>
  act(
    async () =>
      void el.dispatchEvent(
        new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }),
      ),
  );

describe('TitleBar (UI04)', () => {
  it('draws nothing for macOS (traffic lights + OS menu bar) and none (background mode)', async () => {
    for (const kind of ['mac', 'none']) {
      await mount(kind);
      expect(document.querySelector('[data-testid="titlebar"]')).toBeNull();
    }
  });

  it('Windows / Linux: the name, the menus from main and the three caption buttons', async () => {
    for (const kind of ['win', 'linux']) {
      await mount(kind);
      expect(q('[data-testid="titlebar"]').dataset['kind']).toBe(kind);
      expect(q('[data-testid="titlebar-name"]').textContent).toBe('render-riff');
      expect(
        [...document.querySelectorAll('[role="menubar"] [role="menuitem"]')].map(
          (b) => b.textContent,
        ),
      ).toEqual(['File', 'Edit']);
      for (const id of ['minimize', 'maximize', 'close'])
        expect(q(`[data-testid="caption-${id}"]`)).toBeTruthy();
    }
  });

  it('the caption buttons ask main (minimise / toggle maximise / close)', async () => {
    await mount('win');
    await click(q('[data-testid="caption-minimize"]'));
    await click(q('[data-testid="caption-maximize"]'));
    await click(q('[data-testid="caption-close"]'));
    expect(chrome.minimize).toHaveBeenCalledTimes(1);
    expect(chrome.toggleMaximize).toHaveBeenCalledTimes(1);
    expect(chrome.close).toHaveBeenCalledTimes(1);
  });

  it('the maximise button follows the window state (Restore while maximised)', async () => {
    chrome.isMaximized.mockResolvedValueOnce(true);
    await mount('win');
    expect(q('[data-testid="caption-maximize"]').getAttribute('aria-label')).toBe('Restore');
  });

  it('File opens a menu with the entries and accelerators; a leaf runs by its path and closes', async () => {
    await mount('win');
    await click(q('[data-testid="titlebar-menu-File"]'));
    await flush();
    const items = [...document.querySelectorAll('[role="menu"] [role="menuitem"]')];
    expect(items.map((i) => i.querySelector('.rr-menu-label')!.textContent)).toEqual([
      'New Project...',
      'Open Recent',
    ]);
    expect(items[0]!.textContent).toContain('Ctrl+Shift+N');
    expect(document.querySelectorAll('[role="separator"]')).toHaveLength(1);
    await click(q('[data-testid="titlebar-item-New Project..."]'));
    expect(chrome.runMenu).toHaveBeenCalledWith([0, 0]);
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });

  it('a sub-menu is drilled into (Back returns) and its leaf runs by the full path', async () => {
    await mount('win');
    await click(q('[data-testid="titlebar-menu-File"]'));
    await click(q('[data-testid="titlebar-item-Open Recent"]'));
    expect(document.querySelector('[data-testid="titlebar-item-proj-a"]')).toBeTruthy();
    await click(q('[data-testid="titlebar-item-back"]'));
    expect(document.querySelector('[data-testid="titlebar-item-New Project..."]')).toBeTruthy();
    await click(q('[data-testid="titlebar-item-Open Recent"]'));
    await click(q('[data-testid="titlebar-item-proj-a"]'));
    expect(chrome.runMenu).toHaveBeenLastCalledWith([0, 2, 0]);
  });

  it('ArrowRight / ArrowLeft move between the open menus; Escape closes and refocuses the menu button', async () => {
    await mount('win');
    await click(q('[data-testid="titlebar-menu-File"]'));
    await key(q('[role="menu"]'), 'ArrowRight');
    await flush();
    expect(q('[role="menu"]').getAttribute('aria-label')).toBe('Edit');
    await key(q('[role="menu"]'), 'ArrowLeft');
    await flush();
    expect(q('[role="menu"]').getAttribute('aria-label')).toBe('File');
    await key(q('[role="menu"]'), 'Escape');
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(q('[data-testid="titlebar-menu-File"]'));
  });

  it('SH1: a menu item runs with the focus back in the text field (Edit > Copy acts on it)', async () => {
    const input = document.createElement('input');
    document.body.append(input);
    await mount('win');
    let focused: Element | null = null;
    chrome.runMenu.mockImplementation(() => {
      focused = document.activeElement;
      return Promise.resolve(true);
    });
    input.focus();
    await click(q('[data-testid="titlebar-menu-Edit"]'));
    expect(document.activeElement).not.toBe(input);
    await click(q('[data-testid="titlebar-item-Copy"]'));
    expect(focused).toBe(input);
    // through another menu, and with the bar's button taking the focus (a real press does)
    q('[data-testid="titlebar-menu-File"]').focus();
    await click(q('[data-testid="titlebar-menu-File"]'));
    await key(q('[role="menu"]'), 'ArrowRight');
    await flush();
    focused = null;
    await click(q('[data-testid="titlebar-item-Copy"]'));
    expect(focused).toBe(input);
    // no field had the focus: an old one is not brought back
    input.blur();
    q('[data-testid="titlebar-menu-Edit"]').focus();
    await click(q('[data-testid="titlebar-menu-Edit"]'));
    await click(q('[data-testid="titlebar-item-Copy"]'));
    expect(focused).not.toBe(input);
  });
});
