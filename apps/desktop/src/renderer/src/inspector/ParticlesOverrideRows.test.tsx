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
import type { EffectValues } from '../vfx-stack/effect-values';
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

function setup(data: object = {}, over: Partial<EntityRowCtx> = {}, all = DECLS) {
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
    effectValues?: EffectValues,
  ) => {
    const decls = all.map((d) => ({ ...d, default: saved[d.id] ?? d.default }) as ParamDecl);
    const values = Object.fromEntries(decls.map((d) => [d.id, live[d.id] ?? d.default])) as never;
    const ctx: EntityRowCtx = { entity: now(), store, readOnly: false, ...over };
    act(() =>
      root.render(
        <ParticlesOverrideRows
          ctx={ctx}
          lane={{ decls, values, ...more }}
          effectValues={effectValues}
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

  it('Esc after the lane answered with a previewed value: the next edit starts from the old one', () => {
    const s = setup();
    s.draw();
    dragTo();
    const v = lastPreview().value;
    s.draw({}, { 'color.r': v });
    fire(escape());
    fire(pointer('pointerup', 20));
    expect([shown(), box().dataset['liveDiffers']]).toEqual(['1', undefined]);
    dragTo();
    expect(lastPreview().value).toBe(v); // the same drag from the same start
    fire(escape());
    s.draw();
    s.draw({}, { 'color.r': 2 }); // the lane answered: its values are shown again
    expect(shown()).toBe('2');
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
    expect(writeEffect).toHaveBeenCalledWith('fx', 'color', { r: 3 }, 'r');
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

describe('VR1: reset from the number field', () => {
  const press = (k: string, id = RED) =>
    fire(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }), id);
  const doubleClick = () => {
    fire(pointer('pointerdown', 0));
    fire(pointer('pointerup', 0));
    fire(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
  };
  const EFFECT = { 'color.r': 1 };

  it.each([
    ['double-click', doubleClick],
    ['Backspace', () => press('Backspace')],
    ['Delete', () => press('Delete')],
  ])('%s removes the override in one undo step; undo brings it back', (_, reset) => {
    const s = setup({ params: { color: { r: 3 } } });
    s.draw({ 'color.r': 3 }, undefined, {}, EFFECT);
    reset();
    expect(s.data()).toEqual({ lane: 'fx' });
    expect(s.steps()).toBe(1);
    expect(sent).toEqual([]);
    s.draw({}, {}, {}, EFFECT);
    expect([box().dataset['overridden'], shown()]).toEqual([undefined, '1']);
    undoEditorScene(s.store);
    expect(s.data()['params']).toEqual({ color: { r: 3 } });
  });

  it('a single click opens typing, and a typed effect value is still an override', () => {
    const s = setup({ params: { color: { r: 3 } } });
    s.draw({ 'color.r': 3 }, undefined, {}, EFFECT);
    fire(pointer('pointerdown', 0));
    fire(pointer('pointerup', 0));
    const input = q(`${RED}-slider`) as HTMLInputElement;
    expect(input.tagName).toBe('INPUT');
    press('Backspace');
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '1');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    press('Enter');
    expect(s.data()['params']).toEqual({ color: { r: 1 } });
  });

  it('does nothing without an override (a live value that differs too) and when read-only', () => {
    const s = setup();
    s.draw({}, { 'color.r': 2 }, {}, EFFECT);
    press('Backspace');
    expect([s.steps(), sent, shown()]).toEqual([0, [], '2']);
    const r = setup({ params: { color: { r: 3 } } }, { readOnly: true });
    r.draw({ 'color.r': 3 }, undefined, {}, EFFECT);
    press('Backspace');
    fire(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
    expect(r.data()['params']).toEqual({ color: { r: 3 } });
  });

  it('an override equal to the effect value, or an unknown effect value: left to the Menu', () => {
    const s = setup({ params: { color: { r: 1 } } });
    s.draw({ 'color.r': 1 }, undefined, {}, EFFECT);
    press('Backspace');
    s.draw({ 'color.r': 1 });
    press('Backspace');
    expect(s.data()['params']).toEqual({ color: { r: 1 } });
  });

  it('the Throttle goes back to 0, its value without a saved one', () => {
    const s = setup({ throttle: 0.5 });
    s.draw({}, {}, { throttle: { value: 0.5, default: 0.5 } });
    press('Delete', 'param-vfx-p-throttle');
    expect(s.data()).toEqual({ lane: 'fx' });
    expect(s.steps()).toBe(1);
  });

  it('a channel of a colour resets alone: the other channels keep their overrides', () => {
    const s = setup({ params: { out: { slowR: 1, slowG: 2 } } }, {}, COLOR_DECLS);
    s.draw(saved(1, 2, 0.5), undefined, {}, { 'out.slowR': 0.5, 'out.slowG': 0.5 });
    act(() => q(`${SLOW}-open`)!.click());
    press('Backspace', `${SLOW}R`);
    expect(s.data()['params']).toEqual({ out: { slowG: 2 } });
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

// ------------------------------------------------------------------ VO1: a colour of three params

const COLOR_DECLS: ParamDecl[] = [
  ...(['r', 'g', 'b'] as const).map((channel): ParamDecl => ({
    id: `out.slow${channel.toUpperCase()}`,
    label: `out slow${channel.toUpperCase()}`,
    type: 'float',
    default: 0.5,
    min: 0,
    max: 16,
    color: { name: 'slow', channel },
  })),
  { id: 'out.size', label: 'out size', type: 'float', default: 1, min: 0, max: 4 },
];
const SLOW = 'param-vfx-p-out-slow';
const LIN = 0.215861; // #80 in linear, as written
const saved = (r: number, g: number, b: number) => ({
  'out.slowR': r,
  'out.slowG': g,
  'out.slowB': b,
});
const hexField = () => q(`${SLOW}-hex`) as HTMLInputElement;
const typeHex = (text: string, k = 'Enter') => {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      hexField(),
      text,
    );
    hexField().dispatchEvent(new Event('input', { bubbles: true }));
  });
  act(
    () =>
      void hexField().dispatchEvent(
        new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }),
      ),
  );
};
const slowBox = () => hexField().closest<HTMLElement>('.rr-override')!;
const intensity = () => q(`${SLOW}-intensity`)!;
const fireAt = (el: () => HTMLElement, e: Event) => act(() => void el().dispatchEvent(e));

describe('VO1: a colour row', () => {
  const colour = (data: object = {}, over: Partial<EntityRowCtx> = {}) =>
    setup(data, over, COLOR_DECLS);

  it('is one row at the place of its params; R / G / B open under it', () => {
    const s = colour();
    s.draw();
    expect(hexField().value).toBe('#bcbcbc');
    expect(intensity().getAttribute('aria-valuenow')).toBe('1');
    expect(q(`${SLOW}R-slider`)).toBeNull();
    act(() => q(`${SLOW}-open`)!.click());
    expect(q(`${SLOW}-open`)!.getAttribute('aria-expanded')).toBe('true');
    for (const c of ['R', 'G', 'B']) expect(q(`${SLOW}${c}-slider`)).not.toBeNull();
    // the row of a channel still overrides that channel alone
    dragTo(`${SLOW}G`);
    fire(pointer('pointerup', 20), `${SLOW}G`);
    expect(s.data()['params']).toEqual({ out: { slowG: lastPreview().value } });
  });

  it('a typed hex writes the three params in one undo step, beside the other overrides', () => {
    const s = colour({ params: { out: { size: 2 } } });
    s.draw();
    typeHex('#ff8000');
    expect(s.data()['params']).toEqual({ out: { size: 2, slowR: 1, slowG: LIN, slowB: 0 } });
    expect(s.steps()).toBe(1);
    undoEditorScene(s.store);
    expect(s.data()['params']).toEqual({ out: { size: 2 } });
  });

  it('a value above 1 keeps its intensity when the hex changes, and its hue when the intensity does', () => {
    const v = { slowR: 4, slowG: 0, slowB: 0 };
    const s = colour({ params: { out: v } });
    s.draw(saved(4, 0, 0));
    expect([hexField().value, intensity().getAttribute('aria-valuenow')]).toEqual(['#ff0000', '4']);
    typeHex('#008000');
    const dark = { slowR: 0, slowG: Math.round(LIN * 4 * 1e4) / 1e4, slowB: 0 };
    const out = () => (s.data()['params'] as { out: Record<string, number> }).out;
    expect(out()['slowG']).toBeCloseTo(dark.slowG, 3);
    // the lane answers: still the user's hex and intensity
    s.draw(saved(0, out()['slowG']!, 0));
    expect([hexField().value, intensity().getAttribute('aria-valuenow')]).toEqual(['#008000', '4']);
    fireAt(
      intensity,
      new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }),
    );
    expect(out()['slowG']).toBeGreaterThan(dark.slowG);
    expect(hexField().value).toBe('#008000');
  });

  it('opened and committed without a change: nothing is written', () => {
    const s = colour();
    s.draw();
    typeHex('#bcbcbc');
    typeHex('#bcbcbc', 'Escape');
    typeHex('no colour');
    expect(s.steps()).toBe(0);
    expect(s.data()).toEqual({ lane: 'fx' });
    expect(sent).toEqual([]);
  });

  it('back to the hex the field came with: the exact values, not the rounded colour', () => {
    const s = colour();
    s.draw();
    typeHex('#ff0000');
    typeHex('#bcbcbc');
    expect(s.data()['params']).toEqual({ out: { slowR: 0.5, slowG: 0.5, slowB: 0.5 } });
  });

  it('a drag previews the three params and is one undo step; Esc writes nothing', () => {
    const s = colour();
    s.draw();
    const drag = () => {
      fireAt(intensity, pointer('pointerdown', 0));
      fireAt(intensity, pointer('pointermove', 10));
      fireAt(intensity, pointer('pointermove', 20));
    };
    drag();
    const previews = sent.filter((c) => c.type === 'vfx.preview').slice(-3);
    expect(previews.map((c) => (c as { param: string }).param)).toEqual([
      'slowR',
      'slowG',
      'slowB',
    ]);
    expect(editorSceneBusy(s.store)).toBe(true);
    fireAt(intensity, escape());
    const ends = () => sent.filter((c) => c.type === 'vfx.previewEnd').slice(-3);
    expect(ends().map((c) => (c as { restore: boolean }).restore)).toEqual([true, true, true]);
    fireAt(intensity, pointer('pointerup', 20));
    expect([s.steps(), hexField().value]).toEqual([0, '#bcbcbc']);

    drag();
    fireAt(intensity, pointer('pointerup', 20));
    expect(s.steps()).toBe(1);
    const out = (s.data()['params'] as { out: Record<string, number> }).out;
    expect(Object.keys(out)).toEqual(['slowR', 'slowG', 'slowB']);
    expect(out['slowR']).toBe(lastPreview().value);
    expect(ends().map((c) => (c as { restore: boolean }).restore)).toEqual([false, false, false]);
  });

  it('the mark: none, all three, and a part of them named; no mark moves the columns', () => {
    const s = colour();
    s.draw();
    const columns = () => slowBox().children.length;
    const n = columns();
    expect(slowBox().dataset['overridden']).toBeUndefined();
    expect(q(`${SLOW}-own`)).toBeNull();

    const all = colour({ params: { out: { slowR: 1, slowG: 0, slowB: 0 } } });
    all.draw(saved(1, 0, 0));
    expect(slowBox().dataset['overridden']).toBe('true');
    expect(q(`${SLOW}-own`)!.getAttribute('aria-label')).toBe('overridden on this entity');
    expect(columns()).toBe(n);

    const part = colour({ params: { out: { slowG: 1 } } });
    part.draw(saved(0.5, 1, 0.5));
    expect(slowBox().dataset['overridden']).toBe('partial');
    expect(q(`${SLOW}-own`)!.getAttribute('aria-label')).toBe('only G overridden on this entity');
    expect(columns()).toBe(n);
    // the live value differs: the filled dot takes the place, the row stays marked
    part.draw(saved(0.5, 1, 0.5), saved(0.5, 0, 0.5));
    expect(q(`${SLOW}-own`)).toBeNull();
    expect(q(`${SLOW}-live`)!.getAttribute('aria-label')).toMatch(/^live: #bc00bc x 1 \(saved: /);
    expect(slowBox().dataset['overridden']).toBe('partial');
  });

  it('Revert takes the overridden channels in one step; Write moves the three to the file', async () => {
    const s = colour({ params: { out: { slowG: 1, size: 2 } } });
    s.draw({ ...saved(0.5, 1, 0.5), 'out.size': 2 });
    menu(SLOW);
    act(() => item('revert').click());
    expect(s.data()['params']).toEqual({ out: { size: 2 } });
    expect(s.steps()).toBe(1);
    undoEditorScene(s.store);
    s.draw({ ...saved(0.5, 1, 0.5), 'out.size': 2 });
    menu(SLOW);
    await act(async () => item('write').click());
    const values = { slowR: 0.5, slowG: 1, slowB: 0.5 };
    expect(writeEffect.mock.calls).toEqual([['fx', 'out', values, 'slow']]);
    expect(s.data()['params']).toEqual({ out: { size: 2 } });
  });

  it('a colour with a channel that is not live (bound in the file): the others are number rows', () => {
    const s = setup({}, {}, COLOR_DECLS.slice(0, 2));
    s.draw();
    expect(hexField()).toBeNull();
    expect(q(`${SLOW}R-slider`)).not.toBeNull();
  });

  it('read-only: the fields are disabled; Play: one Keep marks the three', () => {
    colour({}, { readOnly: true }).draw();
    expect(hexField().disabled).toBe(true);
    expect(intensity().getAttribute('aria-disabled')).toBe('true');

    const s = colour({}, { keep: [] });
    beginPlayEditorScene(s.store);
    s.draw();
    typeHex('#ff0000');
    expect(q('inspector-keep-vfx-p-out-slow')).not.toBeNull();
    const c = particlesOf(s.store.doc.scene.entities[0])!;
    for (const p of ['out.slowR', 'out.slowG', 'out.slowB'])
      setKeepEditorScene(s.store, { id: 'p', path: overridePath(c, overrideAt(p)) }, true);
    endPlayEditorScene(s.store);
    expect(s.data()['params']).toEqual({ out: { slowR: 1, slowG: 0, slowB: 0 } });
  });

  it('a value typed again on a channel row is not rounded', () => {
    const s = colour();
    s.draw(saved(0.123456789, 0, 0));
    act(() => q(`${SLOW}-open`)!.click());
    const red = () => q(`${SLOW}R-slider`)!;
    fireAt(red, new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(red().tagName).toBe('INPUT');
    fireAt(red, new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(red().tagName).not.toBe('INPUT');
    expect(s.steps()).toBe(0);
  });
});
