// @vitest-environment jsdom
// VI2: the Inspector's VFX rows edit the entity's overrides: a drag previews this lane and is one
// undo step, Esc writes nothing, the three states, the row Menu, the Throttle, read-only and Play.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ParamDecl } from '@render-riff/params';
import { testEntity } from '@render-riff/scene/src/test-builders';
import type { EngineCommand, VfxLiveLane } from '../host/protocol';
import {
  beginPlayEditorScene,
  createEditorScene,
  editorSceneBusy,
  endPlayEditorScene,
  setKeepEditorScene,
  undoEditorScene,
  type EditorScene,
} from '../scene/scene-store';
import type { EntityRowCtx } from './EntityRows';
import { ParticlesOverrideRows, type OverrideIo } from './ParticlesOverrideRows';
import { overrideAt, overridePath, particlesOf } from './particles-overrides';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let sent: EngineCommand[];
let writeEffect: ReturnType<typeof vi.fn<OverrideIo['writeEffect']>>;
let report: ReturnType<typeof vi.fn<OverrideIo['report']>>;

beforeEach(() => {
  Element.prototype.setPointerCapture ??= () => {};
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  sent = [];
  writeEffect = vi.fn<OverrideIo['writeEffect']>(() => Promise.resolve(null));
  report = vi.fn<OverrideIo['report']>();
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
});

const DECLS: ParamDecl[] = [
  { id: 'color.r', label: 'color r', type: 'float', default: 1, min: 0, max: 4 },
  { id: 'wind.on', label: 'wind on', type: 'bool', default: false },
  { id: 'wind.shape', label: 'wind shape', type: 'enum', default: 'a', options: ['a', 'b'] },
];

function setup(data: object = {}, over: Partial<EntityRowCtx> = {}) {
  const entity = testEntity({
    id: 'p',
    name: 'p',
    parent: null,
    role: 'particles',
    data: { lane: 'fx', ...data },
    components: [],
  });
  const store: EditorScene = createEditorScene('main', { version: 8, entities: [entity] } as never);
  const now = () => store.doc.scene.entities[0]!;
  /** `saved` / `live`: the lane's default and live value per id (a `vfx.live` answer). */
  const draw = (
    saved: Record<string, number | boolean | string> = {},
    live: Record<string, number | boolean | string> = saved,
    more: Partial<VfxLiveLane> = {},
  ) => {
    const decls = DECLS.map((d) => ({ ...d, default: saved[d.id] ?? d.default }) as ParamDecl);
    const values = Object.fromEntries(decls.map((d) => [d.id, live[d.id] ?? d.default])) as never;
    const ctx: EntityRowCtx = { entity: now(), store, readOnly: false, ...over };
    act(() =>
      root.render(
        <ParticlesOverrideRows
          ctx={ctx}
          lane={{ decls, values, ...more }}
          io={{ send: (c) => void sent.push(c), client: 'w', writeEffect, report }}
        />,
      ),
    );
  };
  return { store, draw, data: () => particlesOf(now())!.data, steps: () => store.doc.undo.length };
}

const q = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const RED = 'param-vfx-p-color-r';
const box = (id = RED) => q(id)!.closest<HTMLElement>('.rr-override')!;
const shown = (id = RED) => q(`${id}-slider`)!.getAttribute('aria-valuenow');
const pointer = (type: string, clientX: number) => {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, button: 0 });
  Object.defineProperty(e, 'pointerId', { value: 1 });
  return e;
};
const fire = (e: Event, id = RED) => act(() => void q(`${id}-slider`)!.dispatchEvent(e));
const dragTo = (id = RED) => {
  fire(pointer('pointerdown', 0), id);
  fire(pointer('pointermove', 10), id);
  fire(pointer('pointermove', 20), id);
};
const escape = () =>
  new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
const menu = (id = RED) => act(() => q(`${id}-menu`)!.click());
const item = (id: 'revert' | 'write') => q(`param-override-${id}`)!;
const lastPreview = () =>
  sent.filter((c) => c.type === 'vfx.preview').at(-1) as Extract<
    EngineCommand,
    { type: 'vfx.preview' }
  >;

describe('editing', () => {
  it('a drag previews this lane, then writes one undo step and ends the preview', () => {
    const s = setup();
    s.draw();
    dragTo();
    const p = lastPreview();
    expect(p).toMatchObject({ name: 'fx', module: 'color', param: 'r', lane: 'p', client: 'w' });
    expect(p.value).not.toBe(1);
    expect(s.data()['params']).toBeUndefined();
    expect(editorSceneBusy(s.store)).toBe(true); // R412: the drag owns the scene
    fire(pointer('pointerup', 20));
    expect(editorSceneBusy(s.store)).toBe(false);
    expect(s.data()['params']).toEqual({ color: { r: p.value } });
    expect(s.steps()).toBe(1);
    expect(sent.at(-1)).toEqual({
      type: 'vfx.previewEnd',
      name: 'fx',
      module: 'color',
      param: 'r',
      lane: 'p',
      client: 'w',
      restore: false,
    });
    undoEditorScene(s.store);
    expect(s.data()).toEqual({ lane: 'fx' });
  });

  it('Esc restores the live value and writes nothing; so does a row that goes away', () => {
    const s = setup();
    s.draw();
    dragTo();
    fire(escape());
    expect(sent.at(-1)).toMatchObject({ type: 'vfx.previewEnd', lane: 'p', restore: true });
    expect(shown()).toBe('1');
    fire(pointer('pointerup', 20));
    dragTo();
    act(() => root.render(null));
    expect(sent.at(-1)).toMatchObject({ type: 'vfx.previewEnd', restore: true });
    expect(editorSceneBusy(s.store)).toBe(false);
    expect(s.steps()).toBe(0);
  });

  it('Play started under a drag: nothing is written', () => {
    const s = setup();
    s.draw();
    dragTo();
    act(() => beginPlayEditorScene(s.store));
    fire(pointer('pointerup', 20));
    expect(sent.at(-1)).toMatchObject({ type: 'vfx.previewEnd', restore: true });
    expect(s.data()).toEqual({ lane: 'fx' });
  });

  it('a toggle and an enum write the op directly', () => {
    const s = setup();
    s.draw();
    act(() => q('param-vfx-p-wind-on')!.click());
    s.draw();
    act(() => q('param-vfx-p-wind-shape-b')!.click());
    expect(s.data()['params']).toEqual({ wind: { on: true, shape: 'b' } });
    expect(s.steps()).toBe(2);
    expect(sent).toEqual([]);
  });

  it('back to the saved value while the live one differs: no scene step, the live value is set', () => {
    const s = setup({ params: { wind: { on: true } } });
    s.draw({ 'wind.on': true }, { 'wind.on': false });
    act(() => q('param-vfx-p-wind-on')!.click());
    expect(s.steps()).toBe(0);
    expect(sent).toEqual([{ type: 'param.set', id: 'vfx.p.wind.on', value: true }]);
  });
});

describe('the three states', () => {
  const state = () => [box().dataset['overridden'], box().dataset['liveDiffers'], shown()];
  it('effect value, overridden, live differs; the field shows the live value', () => {
    const s = setup();
    s.draw();
    expect(state()).toEqual([undefined, undefined, '1']);
    expect(q(`${RED}-menu`)!.getAttribute('aria-pressed')).toBe('false');
    s.draw({}, { 'color.r': 2 });
    expect(state()).toEqual([undefined, 'true', '2']);
    expect(q(`${RED}-live`)!.getAttribute('aria-label')).toBe('live: 2 (saved: 1)');

    const o = setup({ params: { color: { r: 3 } } });
    o.draw({ 'color.r': 3 });
    expect(state()).toEqual(['true', undefined, '3']);
    expect(q(`${RED}-menu`)!.getAttribute('aria-pressed')).toBe('true');
    o.draw({ 'color.r': 3 }, { 'color.r': 2 });
    expect(state()).toEqual(['true', 'true', '2']);
  });

  it('a timeline hold is what the field shows', () => {
    const s = setup();
    s.draw({}, {}, { held: { 'color.r': 3.5 } });
    expect(state()).toEqual([undefined, 'true', '3.5']);
  });

  it('after an edit the value stays until the lane answers with it, without a dot', () => {
    const s = setup();
    s.draw();
    dragTo();
    fire(pointer('pointerup', 20));
    const v = lastPreview().value;
    s.draw({}, { 'color.r': v }); // the preview's live value, the old default
    expect(state()).toEqual(['true', undefined, String(shown())]);
    s.draw({ 'color.r': v });
    s.draw({ 'color.r': v }, { 'color.r': 0 }); // MIDI: shown at once, the edit is over
    expect(state()).toEqual(['true', 'true', '0']);
  });
});

describe('the row Menu', () => {
  it('Revert removes the override and its empty objects in one undo step', () => {
    const s = setup({ params: { color: { r: 3 } } });
    s.draw({ 'color.r': 3 });
    menu();
    act(() => item('revert').click());
    expect(s.data()).toEqual({ lane: 'fx' });
    expect(s.steps()).toBe(1);
  });

  it('no override and the live value of the file: both items are disabled with a reason', () => {
    const s = setup();
    s.draw();
    menu();
    for (const id of ['revert', 'write'] as const) {
      expect(item(id).getAttribute('aria-disabled')).toBe('true');
      act(() => item(id).click());
    }
    expect(writeEffect).not.toHaveBeenCalled();
    expect(s.steps()).toBe(0);
  });

  it('Write to effect file writes the value, then removes the override', async () => {
    const s = setup({ params: { color: { r: 3 } } });
    s.draw({ 'color.r': 3 });
    menu();
    await act(async () => item('write').click());
    expect(writeEffect).toHaveBeenCalledWith('fx', { module: 'color', param: 'r' }, 3);
    expect(s.data()).toEqual({ lane: 'fx' });
    expect(s.steps()).toBe(1);
    expect(report).not.toHaveBeenCalled();
  });

  it('a failed effect write keeps the override and says why; a newer edit is kept too', async () => {
    const s = setup({ params: { color: { r: 3 } } });
    s.draw({ 'color.r': 3 });
    writeEffect.mockResolvedValueOnce('no output');
    menu();
    await act(async () => item('write').click());
    expect(s.data()['params']).toEqual({ color: { r: 3 } });
    expect(report.mock.calls[0]![0]).toContain('no output');

    let done!: (why: null) => void;
    writeEffect.mockReturnValueOnce(new Promise((r) => (done = r)));
    menu();
    act(() => item('write').click());
    dragTo();
    fire(pointer('pointerup', 20));
    const edited = s.data()['params'];
    await act(async () => done(null));
    expect(s.data()['params']).toBe(edited);
  });
});

describe('Throttle, read-only, Play', () => {
  const THROTTLE = 'param-vfx-p-throttle';
  it('the Throttle row previews without a module and saves data.throttle; Revert removes it', () => {
    const s = setup();
    s.draw({}, {}, { throttle: { value: 0, default: 0 } });
    dragTo(THROTTLE);
    expect(lastPreview()).toMatchObject({ param: 'throttle', lane: 'p' });
    expect(lastPreview().module).toBeUndefined();
    fire(pointer('pointerup', 20), THROTTLE);
    const saved = s.data()['throttle'];
    expect(saved).toBe(lastPreview().value);
    s.draw({}, {}, { throttle: { value: saved as number, default: saved as number } });
    menu(THROTTLE);
    expect(q('param-override-write')).toBeNull();
    act(() => item('revert').click());
    expect(s.data()).toEqual({ lane: 'fx' });
  });

  it('a read-only entity has disabled rows', () => {
    const s = setup({}, { readOnly: true });
    s.draw();
    expect(q(`${RED}-slider`)!.getAttribute('aria-disabled')).toBe('true');
    expect((q('param-vfx-p-wind-on') as HTMLButtonElement).disabled).toBe(true);
    expect((q(`${RED}-menu`) as HTMLButtonElement).disabled).toBe(true);
    dragTo();
    expect(sent).toEqual([]);
  });

  it('Play: the edit goes to the play copy; kept after Stop it lands in the scene', () => {
    const s = setup({}, { keep: [] });
    beginPlayEditorScene(s.store);
    s.draw();
    expect(q('inspector-keep-vfx-p-color-r')).not.toBeNull();
    act(() => q('param-vfx-p-wind-on')!.click());
    expect(s.data()['params']).toEqual({ wind: { on: true } });
    const c = particlesOf(s.store.doc.scene.entities[0])!;
    setKeepEditorScene(s.store, { id: 'p', path: overridePath(c, overrideAt('wind.on')) }, true);
    endPlayEditorScene(s.store);
    expect(s.data()['params']).toEqual({ wind: { on: true } });
  });
});
