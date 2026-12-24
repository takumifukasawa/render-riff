// @vitest-environment jsdom
// VX1b: `Value` and `local.*` in the VFX panel, on the engine's own `vfx.blocks` descriptions: the
// row, the ops (add with a name, range), the name dialog, the bind Select and the range row.
import { applyDoc, createDocHistory, undoDoc, type DocOp } from '@render-riff/timeline';
import { vfxBlocksInfo } from '@render-riff/vfx';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VfxGetResult } from '../../../shared/api/methods-vfx';
import {
  buildStackModel,
  createStackOps,
  firstRange,
  moduleIdProblem,
  type StackDoc,
  type StackEdit,
  type StackModule,
  type StackModuleInfo,
} from './model';
import { addChoices } from './panel-model';
import * as store from './store';
import { bindOptions } from './strip-model';
import { VfxStackView } from './VfxStackPanel';

vi.mock('./store', async (orig) => {
  const real = await orig<typeof import('./store')>();
  return { ...real, applyVfxEdit: vi.fn(() => Promise.resolve(true)) };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const MODULES = vfxBlocksInfo().modules as StackModuleInfo[];
const GAIN: StackModule = { id: 'gain', module: 'Value', range: [2, 4], params: { value: 3 } };
const doc = (update: StackModule[] = [GAIN]): StackDoc => ({
  emitter: [{ id: 'rate', module: 'SpawnRate' }],
  initialize: [
    { id: 'spawn', module: 'PositionFromDepth' },
    { id: 'life', module: 'SetLifetime' },
  ],
  update: [
    ...update,
    { id: 'drag', module: 'Drag', params: { coefficient: { bind: 'local.gain' } } },
    { id: 'age', module: 'AgeAndKill' },
  ],
  render: [{ id: 'out', module: 'OutputQuad' }],
});
const ops = createStackOps(MODULES);
const ids = (d: unknown, stage: 'initialize' | 'update' = 'update') =>
  (d as StackDoc)[stage].map((m) => m.id);

/** As `vfx.apply` does it: the document after the edit, and after its undo. */
function run(d: StackDoc, e: StackEdit | null) {
  const h = createDocHistory({ doc: structuredClone(d) });
  expect(applyDoc(h, e!.ops as DocOp[], e!.label).ok).toBe(true);
  const after = h.doc as StackDoc;
  undoDoc(h);
  expect(h.doc).toEqual(d);
  return after;
}

describe('model', () => {
  const rowOf = (m: StackModule) =>
    buildStackModel(doc([m]), MODULES).stages[2]!.rows.find((r) => r.id === m.id)!;

  it('a Value row names its local and takes its range from the entry', () => {
    const r = rowOf(GAIN);
    expect(r.value).toEqual({ local: 'local.gain', range: [2, 4] });
    expect(r.writes).toEqual(['local.gain']);
    expect(r.doc).not.toContain('<id>');
    expect(r.params[0]).toMatchObject({ name: 'value', value: 3, min: 2, max: 4, default: 2 });
    const plain = rowOf({ id: 'k', module: 'Value' });
    expect(plain.value).toEqual({ local: 'local.k', range: null });
    expect(plain.params[0]).toMatchObject({ value: 0, default: 0 });
    expect(plain.params[0]!.min).toBeUndefined();
    expect(buildStackModel(doc(), MODULES).stages[2]!.rows[1]!.value).toBeUndefined();
  });

  it('is offered in initialize and update only', () => {
    expect(addChoices(MODULES, 'initialize').filter((m) => m === 'Value')).toEqual(['Value']);
    expect(addChoices(MODULES, 'update').filter((m) => m === 'Value')).toEqual(['Value']);
    expect(addChoices(MODULES, 'render')).not.toContain('Value');
  });

  it('adds a named Value after the leading values, before the modules that can read it', () => {
    expect(ids(run(doc(), ops.addValue(doc(), 'update', 'fade')))).toEqual([
      'gain',
      'fade',
      'drag',
      'age',
    ]);
    const init = run(doc(), ops.addValue(doc(), 'initialize', 'k'));
    expect(ids(init, 'initialize')).toEqual(['spawn', 'k', 'life']);
    expect(ops.addValue(doc(), 'update', 'life')).toBeNull();
    expect(ops.addValue(doc(), 'render', 'k')).toBeNull();
  });

  it('checks a name by the id rule and against all four stacks', () => {
    expect(moduleIdProblem('fade_2', doc())).toBeNull();
    for (const bad of ['', '2x', 'a-b', 'a.b', 'a'.repeat(33)])
      expect(moduleIdProblem(bad, doc())).toMatch(/letter/);
    expect(moduleIdProblem('out', doc())).toMatch(/already/);
  });

  it('sets and removes a range in one undo step each; a copy keeps its name', () => {
    const set = run(doc(), ops.setRange(doc(), 'update', 'gain', [0, 8]));
    expect(set.update[0]!.range).toEqual([0, 8]);
    const none = run(doc(), ops.setRange(doc(), 'update', 'gain', null));
    expect(none.update[0]).toEqual({ id: 'gain', module: 'Value', params: { value: 3 } });
    expect(ops.setRange(none, 'update', 'gain', null)).toBeNull();
    expect(ops.setRange(doc(), 'update', 'drag', [0, 1])).toBeNull();
    expect(ids(run(doc(), ops.duplicateModule(doc(), 'update', 'gain')))[1]).toBe('gain2');
    expect(firstRange(0.5)).toEqual([0, 1]);
    expect(firstRange(3)).toEqual([0, 3]);
    expect(firstRange(-2)).toEqual([-2, 1]);
  });

  it('the bind options: binds, readable locals, and a bind that is gone kept but not choosable', () => {
    const of = (current?: string) => bindOptions([{ name: 'time' }], ['gain'], current);
    expect(of('local.gain').map((o) => o.value)).toEqual(['time', 'local.gain']);
    expect(of('local.old').at(-1)).toMatchObject({ value: 'local.old', disabled: true });
  });
});

let host: HTMLDivElement;
let root: Root;
const q = (sel: string, el: ParentNode = document.body) => el.querySelector<HTMLElement>(sel);
const id = (testId: string, el?: ParentNode) => q(`[data-testid="${testId}"]`, el);
const row = (m: string) => q(`[data-testid="vfx-module"][data-id="${m}"]`)!;
const applied = () => vi.mocked(store.applyVfxEdit);

function draw(d: StackDoc, get: Partial<VfxGetResult> = {}, errors: string[] = []) {
  const s = store.createVfxStackStore({ call: vi.fn(), send: vi.fn(() => true) });
  s.linked = true;
  s.state = {
    ...s.state,
    name: 'fx',
    status: 'ready',
    doc: d,
    modules: MODULES,
    binds: [{ name: 'time', doc: '' }],
    errors,
    get: {
      name: 'fx',
      status: 'ok',
      problems: [],
      lanes: [],
      canUndo: false,
      canRedo: false,
      modules: [],
      locals: { drag: ['gain'] },
      ...get,
    },
  };
  act(() =>
    root.render(
      <VfxStackView s={s} st={s.state} effects={[]} users={[]} onSelectEntity={() => {}} />,
    ),
  );
  return s;
}
const open = (m: string) => act(() => id('vfx-module-open', row(m))!.click());
const type = (el: HTMLInputElement, text: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
const key = (el: HTMLElement, k: string) =>
  act(async () => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })));

beforeEach(() => {
  vi.clearAllMocks();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
});

describe('panel', () => {
  it('[+] Value asks for a name, checks it in the dialog and adds once', async () => {
    const s = draw(doc());
    act(() => id('vfx-stage-add-update')!.click());
    type(id('vfx-add-update') as HTMLInputElement, 'Value');
    act(() => id('vfx-add-update-option-Value')!.click());
    expect(applied()).not.toHaveBeenCalled();
    const name = id('vfx-new-value-name') as HTMLInputElement;
    const ok = id('vfx-new-value-ok') as HTMLButtonElement;
    expect(ok.disabled).toBe(true);
    for (const [bad, why] of [
      ['gain', /already/],
      ['1x', /letter/],
    ] as const) {
      type(name, bad);
      expect(ok.disabled).toBe(true);
      expect(id('vfx-new-value-msg')!.textContent).toMatch(why);
    }
    type(name, 'fade');
    await act(async () => ok.click());
    expect(applied()).toHaveBeenCalledTimes(1);
    expect(applied().mock.calls[0]![1]).toEqual(
      store.vfxStackOps(s).addValue(doc(), 'update', 'fade'),
    );
    expect(id('vfx-new-value')).toBeNull();
  });

  it('the row says local.<name>; the bind Select lists the readable locals', () => {
    draw(doc());
    expect(id('vfx-module-local', row('gain'))!.textContent).toBe('local.gain');
    open('drag');
    const bind = id('vfx-param-bind', row('drag'))!;
    expect(bind.textContent).toContain('local.gain');
    act(() => bind.click());
    expect(id('vfx-param-bind-option-local.gain')).not.toBeNull();
    expect(id('vfx-param-bind-option-time')).not.toBeNull();
  });

  it('a local that is gone stays in the row with its error', () => {
    const why = 'reads local.gain, but no earlier update module writes it';
    draw(doc([]), { locals: {}, problems: [`vfx/fx.vfx.json: update.drag.coefficient: ${why}`] });
    open('drag');
    const bind = id('vfx-param-bind', row('drag'))!;
    expect(bind.dataset.value).toBe('local.gain');
    expect(bind.textContent).toContain('local.gain');
    expect(bind.getAttribute('aria-invalid')).toBe('true');
    const field = q('[data-param="coefficient"]', row('drag'))!;
    expect(document.getElementById(field.getAttribute('aria-describedby')!)!.textContent).toBe(why);
    expect(applied()).not.toHaveBeenCalled();
  });

  it('C3: a range dragged back while an edit of it is on its way is sent', async () => {
    let done: (ok: boolean) => void = () => {};
    applied().mockImplementationOnce(() => new Promise((r) => (done = r)));
    const pointer = (type: string, x: number) =>
      act(async () => {
        const el = id('vfx-range-max')!;
        el.setPointerCapture ??= () => {};
        el.releasePointerCapture ??= () => {};
        el.hasPointerCapture ??= () => true;
        const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, button: 0 });
        el.dispatchEvent(Object.assign(e, { pointerId: 1, pointerType: 'mouse' }));
      });
    const dragBack = async (to: number) => {
      await pointer('pointerdown', 0);
      await pointer('pointermove', 40);
      await pointer('pointermove', to);
      await pointer('pointerup', to);
    };
    draw(doc());
    open('gain');
    await dragBack(0);
    expect(applied()).not.toHaveBeenCalled(); // the file's range, nothing on its way
    await key(id('vfx-range-max')!, 'ArrowUp');
    expect(applied()).toHaveBeenCalledTimes(1);
    await dragBack(-10); // 4.1 -> 4
    expect(applied()).toHaveBeenCalledTimes(2);
    expect(applied().mock.lastCall![1]!.ops[0]).toMatchObject({ value: [2, 4] });
    await act(async () => done(true));
  });

  it('range: add, remove, edit; a refused one stays, invalid, until Esc', async () => {
    const plain: StackModule = { id: 'gain', module: 'Value', params: { value: 3 } };
    draw(doc([plain]));
    open('gain');
    expect(id('vfx-range-remove')).toBeNull();
    await act(async () => id('vfx-range-add')!.click());
    expect(applied().mock.lastCall![1]!.ops[0]).toMatchObject({ value: [0, 3] });

    draw(doc());
    expect(id('vfx-range-min')!.getAttribute('aria-valuenow')).toBe('2');
    await act(async () => id('vfx-range-remove')!.click());
    expect(applied().mock.lastCall![1]!.ops[0]).toMatchObject({ op: 'remove' });

    applied().mockResolvedValue(false);
    draw(doc());
    await key(id('vfx-range-max')!, 'ArrowUp');
    const sent = applied().mock.lastCall![1]!.ops[0] as { value: number[] };
    expect(sent.value[0]).toBe(2);
    expect(sent.value[1]).toBeGreaterThan(4);
    const range = q('[data-param="range"]')!;
    expect(range.dataset.invalid).toBe('true');
    expect(id('vfx-range-max')!.getAttribute('aria-valuenow')).toBe(String(sent.value[1]));
    await key(range, 'Escape');
    expect(range.dataset.invalid).toBeUndefined();
    expect(id('vfx-range-max')!.getAttribute('aria-valuenow')).toBe('4');
  });
});
