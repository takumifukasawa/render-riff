// @vitest-environment jsdom
import { EditorView as CmView } from '@codemirror/view';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SketchApi } from '../../../shared/preload-api';
import { EditorView } from '../editor/EditorView';
import { ErrorStrip } from '../editor/ErrorStrip';
import { LoadScreen } from './LoadScreen';
import { useSketchFile } from './useSketchFile';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface FakeApi extends Omit<SketchApi, 'load' | 'save'> {
  emit(text: string): void;
  load: ReturnType<typeof vi.fn>;
  save: ReturnType<typeof vi.fn>;
}

function fakeApi(initial: string | Error = 'disk v1'): FakeApi {
  let cb: (c: { name: string; text: string }) => void = () => {};
  const api = {
    load: vi.fn(() =>
      initial instanceof Error ? Promise.reject(initial) : Promise.resolve(initial),
    ),
    save: vi.fn(() => Promise.resolve()),
    onExternalChange: (f: typeof cb) => {
      cb = f;
      return () => {};
    },
    emit: (text: string) => cb({ name: 'default', text }),
  };
  return api as unknown as FakeApi;
}

function Probe({ api }: { api: SketchApi | undefined }) {
  const file = useSketchFile('default', api);
  if (!file.loaded) {
    return createElement(LoadScreen, {
      message: file.loadError,
      apiMissing: file.apiMissing,
      onRetry: file.retry,
    });
  }
  return createElement(
    'div',
    null,
    createElement(EditorView, {
      doc: file.loaded.text,
      reloadKey: file.loaded.seq,
      diagnostics: [],
      onApply: () => {},
      onSave: file.save,
      onChange: file.onEditorChange,
    }),
    // U04: the strip above the code carries what the old status bar showed
    createElement(ErrorStrip, {
      diagnostics: [],
      text: null,
      apiMissing: file.apiMissing,
      conflict: file.conflict,
      notice: file.notice,
      onReload: file.reload,
      onKeepMine: file.keepMine,
    }),
  );
}

let host: HTMLElement;
let root: Root;
const flush = () => act(async () => void (await Promise.resolve()));
async function mount(fake: FakeApi | undefined) {
  const api = fake as SketchApi | undefined;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(createElement(Probe, { api })));
  await flush();
}
const cm = () => CmView.findFromDOM(host.querySelector('.cm-editor') as HTMLElement)!;
const text = () => cm().state.doc.toString();
const type = (t: string) =>
  act(() => cm().dispatch({ changes: { from: cm().state.doc.length, insert: t } }));
const click = (label: string) =>
  act(() => {
    [...host.querySelectorAll('button')].find((b) => b.textContent === label)!.click();
  });

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
  vi.useRealTimers();
});

describe('sketch load', () => {
  it('shows the error with Retry instead of a blank window, and loads on retry', async () => {
    const api = fakeApi(new Error('EACCES'));
    await mount(api);
    expect(host.textContent).toContain('Could not load the sketch: EACCES');
    api.load.mockResolvedValueOnce('disk v2');
    await click('Retry');
    await flush();
    expect(text()).toBe('disk v2');
  });

  it('shows a visible banner when window.api is missing', async () => {
    await mount(undefined);
    expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/Preload API missing/);
  });
});

describe('save feedback', () => {
  it('shows Saved on success and Save failed on error', async () => {
    const api = fakeApi();
    await mount(api);
    const { save } = api;
    // Trigger save through the editor keymap path: Cmd+S on the content DOM.
    const press = () =>
      act(() => {
        cm().contentDOM.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 's',
            metaKey: true,
            bubbles: true,
            cancelable: true,
          }),
        );
      });
    await press();
    await flush();
    expect(save).toHaveBeenCalledWith('default', 'disk v1');
    expect(host.querySelector('[data-slot="notice"]')?.textContent).toBe('Saved');
    save.mockRejectedValueOnce(new Error('disk full'));
    await press();
    await flush();
    expect(host.querySelector('[data-slot="notice"]')?.textContent).toBe('Save failed: disk full');
  });
});

describe('external change vs unsaved edits', () => {
  it('reloads a clean editor and says so', async () => {
    const api = fakeApi();
    await mount(api);
    act(() => api.emit('disk v2'));
    expect(text()).toBe('disk v2');
    expect(host.querySelector('[data-slot="notice"]')?.textContent).toBe('Reloaded from disk');
    expect(host.querySelector('[data-slot="conflict"]')).toBeNull();
  });

  it('keeps unsaved edits and offers Reload / Keep mine when dirty', async () => {
    const api = fakeApi();
    await mount(api);
    await type(' + mine');
    act(() => api.emit('disk v2'));
    expect(text()).toBe('disk v1 + mine');
    expect(host.querySelector('[data-slot="conflict"]')?.textContent).toContain(
      'File changed on disk',
    );
    await click('Keep mine');
    expect(text()).toBe('disk v1 + mine');
    expect(host.querySelector('[data-slot="conflict"]')).toBeNull();
  });

  it('Reload takes the disk text', async () => {
    const api = fakeApi();
    await mount(api);
    await type(' + mine');
    act(() => api.emit('disk v2'));
    await click('Reload');
    expect(text()).toBe('disk v2');
    expect(host.querySelector('[data-slot="conflict"]')).toBeNull();
  });

  it('ignores the echo of our own save', async () => {
    const api = fakeApi();
    await mount(api);
    await type(' + mine');
    act(() => {
      cm().contentDOM.dispatchEvent(
        new KeyboardEvent('keydown', { key: 's', metaKey: true, bubbles: true, cancelable: true }),
      );
    });
    await flush();
    await type(' more');
    act(() => api.emit('disk v1 + mine')); // watcher echo of the save
    expect(text()).toBe('disk v1 + mine more');
    expect(host.querySelector('[data-slot="conflict"]')).toBeNull();
  });
});
