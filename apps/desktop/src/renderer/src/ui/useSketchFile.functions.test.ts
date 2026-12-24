// @vitest-environment jsdom
// T309: one editor session switching between two sketch files (the editable functions) keeps each
// function's unsaved edits, loads the right file, and ignores another file's external changes.
import { EditorView as CmView } from '@codemirror/view';
import { act, createElement, useEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SketchApi } from '../../../shared/preload-api';
import { EditorView } from '../editor/EditorView';
import {
  FunctionSessions,
  createFunctionSessions,
  isDirtyFunctionSessions,
  dirtyIdsFunctionSessions,
  baselineFunctionSessions,
  fileGoneFunctionSessions,
  goneFunctionSessions,
} from '../editor/functions/sessions';
import { useSketchFile } from './useSketchFile';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const A = { id: 'a', sketch: 'default', file: 'acceleration.glsl' };
const B = { id: 'b', sketch: 'vfx-pointcloud', file: 'update.glsl' };
const disk: Record<string, string> = { a: 'disk A', b: 'disk B' };

function fakeApi() {
  let cb: (c: { name: string; file?: string; text: string }) => void = () => {};
  const load = vi.fn((name: string) =>
    Promise.resolve(name === 'default' ? disk['a']! : disk['b']!),
  );
  const api = {
    load,
    save: vi.fn(() => Promise.resolve()),
    watchFolder: () => () => {},
    onExternalChange: (f: typeof cb) => {
      cb = f;
      return () => {};
    },
  };
  return { api: api as unknown as SketchApi, load, emit: (c: Parameters<typeof cb>[0]) => cb(c) };
}

let host: HTMLElement;
let root: Root;
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const flush = () => act(async () => void (await Promise.resolve()));

/** Test handles, filled by the Probe's effect (not during render). */
const probe: { setFn: (f: typeof A) => void; current: { conflict: boolean } } = {
  setFn: () => {},
  current: { conflict: false },
};

const files: [string, string, string][] = [];

function Probe({ api, sessions }: { api: SketchApi; sessions: FunctionSessions }) {
  const [fn, set] = useState(A);
  const file = useSketchFile(fn.sketch, api, {
    file: fn.file,
    fallback: '// fallback',
    sessions,
    fnId: fn.id,
    onFile: (event, id, text) => void files.push([event, id, text]),
  });
  useEffect(() => {
    probe.setFn = set;
    probe.current = file;
  }, [set, file]);
  if (!file.loaded) return null;
  return createElement(EditorView, {
    doc: file.loaded.text,
    reloadKey: file.loaded.seq,
    docKey: fn.id,
    diagnostics: [],
    onApply: () => {},
    onSave: file.save,
    onChange: file.onEditorChange,
  });
}

async function mount() {
  const f = fakeApi();
  const sessions = createFunctionSessions('a');
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(createElement(Probe, { api: f.api, sessions })));
  await flush();
  await flush();
  return { ...f, sessions };
}

const view = () => CmView.findFromDOM(host.querySelector('.cm-editor') as HTMLElement)!;
const text = () => view().state.doc.toString();
const type = (t: string) =>
  act(() => view().dispatch({ changes: { from: 0, to: view().state.doc.length, insert: t } }));
const switchTo = async (f: typeof A) => {
  await act(async () => probe.setFn(f));
  await flush();
  await flush();
};

describe('useSketchFile with editable functions', () => {
  it('loads the other function file (with file + fallback) and keeps unsaved edits per function', async () => {
    const { load, sessions } = await mount();
    expect(text()).toBe('disk A');
    expect(load).toHaveBeenLastCalledWith('default'); // default file: unchanged call shape

    type('edited A');
    expect(isDirtyFunctionSessions(sessions, 'a')).toBe(true);

    await switchTo(B);
    expect(load).toHaveBeenLastCalledWith('vfx-pointcloud', 'update.glsl', '// fallback');
    expect(text()).toBe('disk B');
    expect(isDirtyFunctionSessions(sessions, 'b')).toBe(false);
    expect(isDirtyFunctionSessions(sessions, 'a')).toBe(true); // parked, not lost

    type('edited B');
    await switchTo(A);
    expect(text()).toBe('edited A');
    await switchTo(B);
    expect(text()).toBe('edited B');
    expect(dirtyIdsFunctionSessions(sessions).sort()).toEqual(['a', 'b']);
  });

  it('ignores an external change of the other function file and saves with the right file', async () => {
    const { emit, api, sessions } = await mount();
    await switchTo(B);
    emit({ name: 'default', text: 'external A' }); // function A's file: not the shown one
    await flush();
    expect(text()).toBe('disk B');
    expect(probe.current.conflict).toBe(false);

    emit({ name: 'vfx-pointcloud', file: 'update.glsl', text: 'external B' });
    await flush();
    expect(text()).toBe('external B');
    expect(isDirtyFunctionSessions(sessions, 'b')).toBe(false);

    type('mine');
    (probe.current as unknown as { save: (t: string) => void }).save('mine');
    expect(api.save).toHaveBeenLastCalledWith('vfx-pointcloud', 'mine', 'update.glsl');
  });

  it('M2c: says which file was loaded / saved, a save only once it is written', async () => {
    files.length = 0;
    const { api } = await mount();
    await switchTo(B);
    expect(files).toEqual([
      ['load', 'a', 'disk A'],
      ['load', 'b', 'disk B'],
    ]);
    const save = (t: string) =>
      act(async () => (probe.current as unknown as { save: (t: string) => void }).save(t));
    vi.mocked(api.save).mockRejectedValueOnce(new Error('read-only'));
    await save('lost');
    await save('mine');
    expect(files.slice(2)).toEqual([['save', 'b', 'mine']]);
  });

  it('a parked edit meets an external change on return: conflict, edit kept', async () => {
    const { sessions } = await mount();
    type('edited A');
    await switchTo(B);
    disk['a'] = 'disk A changed meanwhile';
    await switchTo(A);
    expect(text()).toBe('edited A');
    expect(probe.current.conflict).toBe(true);
    expect(baselineFunctionSessions(sessions, 'a')).toBe('disk A');
    disk['a'] = 'disk A';
  });

  it('PF01: the file was renamed / trashed in the Project panel: the first Save asks, the next writes', async () => {
    const { api, sessions } = await mount();
    fileGoneFunctionSessions(
      sessions,
      'a',
      'default/acceleration.glsl was renamed to default/x.glsl',
    );
    const file = probe.current as unknown as {
      save: (t: string) => void;
      notice: { kind: string; text: string } | null;
    };
    await act(async () => file.save('mine'));
    expect(api.save).not.toHaveBeenCalled();
    const n = (probe.current as unknown as { notice: { kind: string; text: string } }).notice;
    expect(n.kind).toBe('error');
    expect(n.text).toMatch(
      /Not saved: default\/acceleration\.glsl was renamed to default\/x\.glsl.*Save again/,
    );
    expect(goneFunctionSessions(sessions, 'a')).toBeNull();
    await act(async () => file.save('mine'));
    expect(api.save).toHaveBeenLastCalledWith('default', 'mine');
  });
});
