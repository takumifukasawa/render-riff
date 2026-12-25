// @vitest-environment jsdom
// UI04: the in-app folder browser in a DOM: navigation through main's listing (faked), the path
// field, the keyboard, New Folder, confirm refusals, Escape. The real-browser run is e2e/project-picker.spec.ts.
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FolderListing } from '../../../shared/folder-browse';
import { FolderPicker } from './FolderPicker';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tree: Record<string, FolderListing> = {
  '/work/me': {
    path: '/work/me',
    parent: '/work',
    entries: [
      { name: 'alpha', project: false, link: false },
      { name: 'show', project: true, link: false },
    ],
    truncated: null,
    project: false,
  },
  '/work/me/show': {
    path: '/work/me/show',
    parent: '/work/me',
    entries: [],
    truncated: null,
    project: true,
  },
  '/work': { path: '/work', parent: null, entries: [], truncated: null, project: false },
};
const list = vi.fn((path: string, ...rest: [boolean]) =>
  Promise.resolve(
    tree[path] && rest.length === 1
      ? { ok: true as const, listing: tree[path]! }
      : { ok: false as const, reason: 'That folder does not exist' },
  ),
);
const create = vi.fn((parent: string, name: string) =>
  Promise.resolve(
    name === 'dup'
      ? { ok: false as const, reason: 'A file or folder with that name already exists' }
      : { ok: true as const, path: `${parent}/${name}` },
  ),
);

Element.prototype.scrollIntoView = () => {}; // jsdom has none

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  (window as unknown as { api: unknown }).api = { project: { browse: { list, create } } };
  list.mockClear();
  create.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = '';
});

const flush = () => act(async () => void (await Promise.resolve()));
const render = async (node: ReactNode) => {
  act(() => root.render(node));
  await flush();
  await flush();
};
const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const qa = (sel: string) => [...document.querySelectorAll<HTMLElement>(sel)];
const key = (el: Element, k: string, init: KeyboardEventInit = {}) =>
  act(async () => {
    el.dispatchEvent(
      new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }),
    );
    await Promise.resolve();
  });
const click = (el: Element) =>
  act(async () => void el.dispatchEvent(new MouseEvent('click', { bubbles: true })));
const type = (el: HTMLInputElement, text: string) =>
  act(() => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    set.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });

const picker = (kind: 'open' | 'new', confirm = vi.fn(), onDone = vi.fn()) => ({
  confirm,
  onDone,
  node: (
    <FolderPicker
      kind={kind}
      start="/work/me"
      places={[{ name: 'Home', path: '/work/me' }]}
      confirm={confirm}
      onDone={onDone}
    />
  ),
});

describe('FolderPicker (UI04)', () => {
  it('lists the start folder: folders only, a project badged; a dialog with a path field', async () => {
    await render(picker('open').node);
    expect(q('[role="dialog"]').getAttribute('aria-modal')).toBe('true');
    expect(q<HTMLInputElement>('[data-testid="folder-picker-path"]').value).toBe('/work/me');
    const rows = qa('[data-testid="folder-picker-entry"]');
    expect(rows.map((r) => r.dataset['name'])).toEqual(['alpha', 'show']);
    expect(rows[1]!.dataset['project']).toBe('true');
    expect(q('[data-testid="folder-picker-count"]').textContent).toBe('2 folders');
    expect(list).toHaveBeenCalledWith('/work/me', false);
  });

  it('keyboard: Down selects, Enter goes in, Backspace goes up; the path field follows', async () => {
    await render(picker('open').node);
    const lb = q('[data-testid="folder-picker-list"]');
    await key(lb, 'ArrowDown');
    await key(lb, 'ArrowDown');
    expect(qa('[role="option"]')[1]!.getAttribute('aria-selected')).toBe('true');
    await key(lb, 'Enter');
    await flush();
    expect(q<HTMLInputElement>('[data-testid="folder-picker-path"]').value).toBe('/work/me/show');
    expect(q('[data-testid="folder-picker-count"]').textContent).toContain(
      'this folder is a project',
    );
    await key(q('[data-testid="folder-picker-list"]'), 'Backspace');
    await flush();
    expect(q<HTMLInputElement>('[data-testid="folder-picker-path"]').value).toBe('/work/me');
  });

  it('a typed path + Enter goes there; a bad one shows the reason and stays', async () => {
    await render(picker('open').node);
    const path = q<HTMLInputElement>('[data-testid="folder-picker-path"]');
    await type(path, '/work');
    await key(path, 'Enter');
    await flush();
    expect(path.value).toBe('/work');
    expect(q<HTMLButtonElement>('[data-testid="folder-picker-up"]').disabled).toBe(true); // a root
    await type(path, '/nope');
    await key(path, 'Enter');
    await flush();
    expect(q('[data-testid="folder-picker-error"]').textContent).toBe('That folder does not exist');
    await type(path, 'relative/dir');
    await key(path, 'Enter');
    expect(q('[data-testid="folder-picker-error"]').textContent).toMatch(/full path/);
  });

  it('Choose confirms the current folder through main; a refusal stays inside the browser', async () => {
    const m = picker(
      'open',
      vi
        .fn()
        .mockResolvedValueOnce({ ok: false, reason: 'No permission' })
        .mockResolvedValue({ ok: true, path: '/work/me' }),
    );
    await render(m.node);
    await click(q('[data-testid="folder-picker-choose"]'));
    await flush();
    expect(m.confirm).toHaveBeenCalledWith('/work/me');
    expect(m.onDone).not.toHaveBeenCalled();
    expect(q('[data-testid="folder-picker-error"]').textContent).toBe('No permission');
    await click(q('[data-testid="folder-picker-choose"]'));
    await flush();
    expect(m.onDone).toHaveBeenCalledWith('/work/me');
  });

  it('SH1: the button goes to a typed path first, never confirming the folder listed before', async () => {
    const m = picker('open', vi.fn().mockResolvedValue({ ok: true, path: '/work/me/show' }));
    await render(m.node);
    const path = q<HTMLInputElement>('[data-testid="folder-picker-path"]');
    const button = q('[data-testid="folder-picker-choose"]');
    for (const [typed, reason] of [
      ['/nope', /does not exist/],
      ['relative/dir', /full path/],
    ] as const) {
      await type(path, typed);
      await click(button);
      await flush();
      expect(q('[data-testid="folder-picker-error"]').textContent).toMatch(reason);
    }
    await type(path, ' "/work/me/show" ');
    await click(button);
    await flush();
    expect(m.confirm).not.toHaveBeenCalled();
    expect(path.value).toBe('/work/me/show');
    expect(button.textContent).toBe('Open "show"');
    await click(button);
    await flush();
    expect(m.confirm).toHaveBeenCalledExactlyOnceWith('/work/me/show');
    expect(m.onDone).toHaveBeenCalledWith('/work/me/show');
  });

  it('Escape and Cancel resolve null', async () => {
    const m = picker('open');
    await render(m.node);
    await key(q('[role="dialog"]'), 'Escape');
    expect(m.onDone).toHaveBeenLastCalledWith(null);
    await click(q('[data-testid="folder-picker-cancel"]'));
    expect(m.onDone).toHaveBeenCalledTimes(2);
  });

  it('New Project: New Folder creates a folder and goes into it; only New has the button', async () => {
    await render(picker('open').node);
    expect(document.querySelector('[data-testid="folder-picker-new-folder"]')).toBeNull();
    act(() => root.unmount());
    root = createRoot(host);
    const m = picker('new');
    await render(m.node);
    expect(q('[role="dialog"] h2').textContent).toBe('New Project');
    await click(q('[data-testid="folder-picker-new-folder"]'));
    const name = q<HTMLInputElement>('[data-testid="folder-picker-new-name"]');
    // SH2: Enter / Escape of an IME conversion neither create the folder nor close the field
    await type(name, 'にほん');
    for (const k of ['Enter', 'Escape']) await key(name, k, { isComposing: true });
    expect(create).not.toHaveBeenCalled();
    expect(name.isConnected).toBe(true);
    await type(name, 'dup');
    await key(name, 'Enter');
    await flush();
    expect(q('[data-testid="folder-picker-error"]').textContent).toMatch(/already exists/);
    await type(name, 'fresh');
    await key(name, 'Enter');
    await flush();
    expect(create).toHaveBeenLastCalledWith('/work/me', 'fresh');
    // the browser goes to the new folder (the fake lists it as missing: the reason shows, the folder stays)
    expect(list).toHaveBeenLastCalledWith('/work/me/fresh', false);
  });

  it('hidden folders are asked for through the checkbox', async () => {
    await render(picker('open').node);
    await click(q('[data-testid="folder-picker-hidden"]'));
    await flush();
    expect(list).toHaveBeenLastCalledWith('/work/me', true);
  });
});
