// @vitest-environment jsdom
// G3-4b: the param rows (typed fields, the value / bind / expression mode button, invalid fields)
// and the bottom error strip of the VFX panel, drawn from a store state (VfxStackView).
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VfxGetResult } from '../../../shared/api/methods-vfx';
import type { StackDoc, StackModuleInfo } from './model';
import * as store from './store';
import { VfxStackView } from './VfxStackPanel';

vi.mock('./store', async (orig) => {
  const real = await orig<typeof import('./store')>();
  return {
    ...real,
    applyVfxEdit: vi.fn(() => Promise.resolve(true)),
    undoVfxStack: vi.fn(() => Promise.resolve(true)),
    redoVfxStack: vi.fn(() => Promise.resolve(true)),
    openVfxEffect: vi.fn(),
    beginVfxDrag: vi.fn(() => true),
    dragVfx: vi.fn(),
    endVfxDrag: vi.fn(() => Promise.resolve(true)),
    cancelVfxDrag: vi.fn(),
    editVfxExpr: vi.fn(),
    commitVfxExpr: vi.fn(() => Promise.resolve(true)),
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const P = (
  name: string,
  type: 'float' | 'int' | 'bool' | 'enum',
  extra: Record<string, unknown> = {},
) => ({
  name,
  type,
  doc: `${name} doc`,
  default: type === 'bool' ? false : type === 'enum' ? 'a' : 1,
  ...extra,
});

const MODULES = [
  { module: 'PointEmitter', stage: 'emitter', params: [] },
  { module: 'Drag', stage: 'update', params: [P('coefficient', 'float'), P('steps', 'int')] },
  {
    module: 'Wind',
    stage: 'update',
    params: [P('on', 'bool'), P('shape', 'enum', { options: ['a', 'b'] })],
  },
  { module: 'Points', stage: 'render', params: [P('size', 'float', { min: 0, max: 4 })] },
].map((m) => ({ doc: '', reads: [], writes: [], ...m })) as StackModuleInfo[];

const DOC: StackDoc = {
  emitter: [{ id: 'emit', module: 'PointEmitter' }],
  initialize: [],
  update: [
    { id: 'drag', module: 'Drag', params: { coefficient: 1.5 } },
    { id: 'wind', module: 'Wind' },
  ],
  render: [{ id: 'points', module: 'Points' }],
};

const GET: VfxGetResult = {
  name: 'fx',
  status: 'ok',
  effect: DOC,
  problems: [],
  lanes: [],
  canUndo: true,
  canRedo: false,
  modules: [],
};

function makeStore(patch: Partial<store.VfxStackState> = {}): store.VfxStackStore {
  const s = store.createVfxStackStore({ call: vi.fn(), send: vi.fn(() => true) });
  s.linked = true;
  s.state = {
    ...s.state,
    name: 'fx',
    status: 'ready',
    get: GET,
    doc: DOC,
    modules: MODULES,
    binds: [
      { name: 'age01', doc: '' },
      { name: 'random', doc: '' },
    ],
    ...patch,
  };
  return s;
}

let host: HTMLDivElement;
let root: Root;
const q = (sel: string, el: ParentNode = host) => el.querySelector<HTMLElement>(sel);
const qa = (sel: string, el: ParentNode = host) => [...el.querySelectorAll<HTMLElement>(sel)];
const row = (id: string) => q(`[data-testid="vfx-module"][data-id="${id}"]`)!;
const field = (id: string, param: string) => q(`[data-param="${param}"]`, row(id))!;

function draw(s: store.VfxStackStore) {
  act(() =>
    root.render(
      <VfxStackView s={s} st={s.state} effects={[]} users={[]} onSelectEntity={() => {}} />,
    ),
  );
}
const openRow = (id: string) => act(() => q('[data-testid="vfx-module-open"]', row(id))!.click());

function runMenu(button: HTMLElement, label: string) {
  act(() => button.click());
  const item = qa('[role="menuitem"]', document.body).find((m) => m.textContent?.includes(label));
  if (!item) throw new Error(`no menu item ${label}`);
  act(() => item.click());
}

const pointer = (type: string, clientX: number) => {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, button: 0 });
  Object.defineProperty(e, 'pointerId', { value: 1 });
  return e;
};
const key = (k: string) =>
  new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true });
const applied = () => vi.mocked(store.applyVfxEdit);

beforeEach(() => {
  vi.clearAllMocks();
  Element.prototype.setPointerCapture ??= () => {};
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
});

describe('typed fields', () => {
  it('float / int: NumberField; bool: Toggle; enum: Select; the mode button only on bindable params', () => {
    const s = makeStore();
    draw(s);
    openRow('drag');
    openRow('wind');
    openRow('points');
    const coef = q('[data-testid="vfx-param-number"]', field('drag', 'coefficient'))!;
    expect(coef.getAttribute('aria-valuenow')).toBe('1.5');
    expect(q('[data-testid="vfx-param-number"]', field('drag', 'steps'))).not.toBeNull();
    expect(q('[data-testid="vfx-param-bool"]', field('wind', 'on'))).not.toBeNull();
    expect(q('[data-testid="vfx-param-enum"]', field('wind', 'shape'))!.dataset.value).toBe('a');
    // update float / int: the button; bool / enum and render: the column stays, empty
    expect(q('[data-testid="vfx-param-mode"]', field('drag', 'coefficient'))!.textContent).toBe(
      '#',
    );
    expect(q('[data-testid="vfx-param-mode"]', field('drag', 'steps'))).not.toBeNull();
    for (const [id, name] of [
      ['wind', 'on'],
      ['wind', 'shape'],
      ['points', 'size'],
    ] as const) {
      const f = field(id, name);
      expect(q('.rr-vfx-param-mode', f)).not.toBeNull();
      expect(q('[data-testid="vfx-param-mode"]', f)).toBeNull();
    }
  });

  it('a number drag goes to the store preview drag; Esc cancels; a typed value applies once', () => {
    const s = makeStore();
    draw(s);
    openRow('drag');
    const el = () => q('[data-testid="vfx-param-number"]', field('drag', 'coefficient'))!;
    act(() => void el().dispatchEvent(pointer('pointerdown', 0)));
    act(() => void el().dispatchEvent(pointer('pointermove', 10)));
    act(() => void el().dispatchEvent(pointer('pointermove', 20)));
    expect(store.beginVfxDrag).toHaveBeenCalledWith(s, 'update', 'drag', 'coefficient');
    expect(store.dragVfx).toHaveBeenCalled();
    act(() => void el().dispatchEvent(pointer('pointerup', 20)));
    expect(store.endVfxDrag).toHaveBeenCalledTimes(1);
    expect(applied()).not.toHaveBeenCalled();

    act(() => void el().dispatchEvent(pointer('pointerdown', 0)));
    act(() => void el().dispatchEvent(pointer('pointermove', 10)));
    act(() => void el().dispatchEvent(pointer('pointermove', 20)));
    act(() => void el().dispatchEvent(key('Escape')));
    expect(store.cancelVfxDrag).toHaveBeenCalledTimes(1);
    expect(store.endVfxDrag).toHaveBeenCalledTimes(1);
  });

  it('bool and enum apply once with the param op', () => {
    const s = makeStore();
    draw(s);
    openRow('wind');
    act(() => q('[role="switch"]', field('wind', 'on'))!.click());
    expect(applied()).toHaveBeenCalledTimes(1);
    expect(applied().mock.calls[0]![1]!.ops).toEqual([
      { op: 'test', path: ['update', 'wind', 'params'] },
      { op: 'set', path: ['update', 'wind', 'params'], value: { on: true } },
    ]);
    expect(applied().mock.calls[0]![2]).toEqual({ key: 'update.wind.on', value: true });
  });
});

describe('mode button (Q-G32 (a))', () => {
  const docWith = (coefficient: unknown): StackDoc => ({
    ...DOC,
    update: [{ id: 'drag', module: 'Drag', params: { coefficient } as never }, DOC.update[1]!],
  });

  it('the field box keeps its node and class in value, bind and expression mode', () => {
    const s = makeStore();
    draw(s);
    openRow('drag');
    const box = q('[data-testid="vfx-param-box"]', field('drag', 'coefficient'))!;
    const cls = box.className;
    const shapes: [unknown, string, string][] = [
      [1.5, '#', '[data-testid="vfx-param-number"]'],
      [{ bind: 'age01' }, '⇄', '[data-testid="vfx-param-bind"]'],
      [{ expr: '1.0 - age01' }, 'ƒ', '[data-testid="vfx-param-expr"]'],
    ];
    for (const [v, glyph, control] of shapes) {
      s.state = { ...s.state, doc: docWith(v) };
      draw(s);
      const f = field('drag', 'coefficient');
      expect(q('[data-testid="vfx-param-box"]', f)).toBe(box);
      expect(box.className).toBe(cls);
      expect(box.children).toHaveLength(1);
      expect(q(control, box)).not.toBeNull();
      expect(q('[data-testid="vfx-param-mode"]', f)!.textContent).toBe(glyph);
    }
    // the stylesheet sizes the box once, never by mode or state
    const css = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), 'vfx-stack.css'),
      'utf8',
    );
    expect(/\.rr-vfx-param-box \{([^}]*)\}/.exec(css)![1]).toMatch(/height: var\(--vj-control-h\)/);
    expect(css).not.toMatch(/\[data-(mode|invalid)[^{]*\{[^}]*(height|width|padding|margin)/);
  });

  it('choosing Bind / Expression applies once; the bind Select applies its choice', () => {
    const s = makeStore();
    draw(s);
    openRow('drag');
    runMenu(q('[data-testid="vfx-param-mode"]', field('drag', 'coefficient'))!, 'Expression');
    expect(applied()).toHaveBeenCalledTimes(1);
    expect(applied().mock.calls[0]![1]!.ops).toEqual([
      { op: 'set', path: ['update', 'drag', 'params', 'coefficient'], value: { expr: '1.5' } },
    ]);
    applied().mockClear();
    runMenu(q('[data-testid="vfx-param-mode"]', field('drag', 'coefficient'))!, 'Bind');
    expect(applied().mock.calls[0]![2]).toEqual({
      key: 'update.drag.coefficient',
      value: { bind: 'age01' },
    });
    applied().mockClear();
    s.state = { ...s.state, doc: docWith({ bind: 'age01' }) };
    draw(s);
    act(() => q('[data-testid="vfx-param-bind"]', field('drag', 'coefficient'))!.click());
    act(() => q('[data-testid="vfx-param-bind-option-random"]', document.body)!.click());
    expect(applied()).toHaveBeenCalledTimes(1);
    expect(applied().mock.calls[0]![2]).toMatchObject({ value: { bind: 'random' } });
  });
});

describe('errors', () => {
  it('a param error rings its field (aria-invalid + description), not the others', () => {
    const s = makeStore({ errors: ['update.drag.params.steps: must be >= 1'] });
    draw(s);
    openRow('drag');
    const steps = field('drag', 'steps');
    expect(steps.dataset.invalid).toBe('true');
    expect(q('[aria-invalid="true"], [data-field-state="invalid"]', steps)).not.toBeNull();
    expect(document.getElementById(steps.getAttribute('aria-describedby')!)!.textContent).toBe(
      'must be >= 1',
    );
    expect(field('drag', 'coefficient').dataset.invalid).toBeUndefined();
    // the module row's dot too
    expect(q('[data-testid="vfx-module-error"]', row('drag'))).not.toBeNull();
  });

  it('a refused expression keeps the typed text, invalid; Esc goes back to the file value', async () => {
    vi.mocked(store.commitVfxExpr).mockResolvedValueOnce(false);
    const s = makeStore({
      doc: {
        ...DOC,
        update: [{ id: 'drag', module: 'Drag', params: { coefficient: { expr: 'age01' } } }],
      },
    });
    draw(s);
    openRow('drag');
    const input = () =>
      q('[data-testid="vfx-param-expr"]', field('drag', 'coefficient')) as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      setter.call(input(), 'age01 +');
      input().dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(store.editVfxExpr).toHaveBeenLastCalledWith(
      s,
      'update',
      'drag',
      'coefficient',
      'age01 +',
    );
    await act(async () => void input().dispatchEvent(key('Enter')));
    expect(store.commitVfxExpr).toHaveBeenCalledTimes(1);
    // the store answers with the error: the field keeps the text and is invalid
    s.state = { ...s.state, errors: ['update.drag.coefficient:7: expected an operand'] };
    draw(s);
    expect(input().value).toBe('age01 +');
    expect(input().getAttribute('aria-invalid')).toBe('true');
    act(() => void input().dispatchEvent(key('Escape')));
    expect(input().value).toBe('age01');
  });

  it('the strip: OK, else the first error and its count; pressing it opens and scrolls to the row, selecting the column', () => {
    const scrolled: Element[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    const s = makeStore();
    draw(s);
    const strip = () => q('[data-testid="vfx-stack-strip"]')!;
    expect(strip().getAttribute('role')).toBe('status');
    expect(strip().dataset.failing).toBe('false');
    expect(strip().textContent).toContain('OK');

    s.state = {
      ...s.state,
      doc: {
        ...DOC,
        update: [{ id: 'drag', module: 'Drag', params: { coefficient: { expr: 'age01 + x' } } }],
      },
      errors: ['update.drag.coefficient:9: unknown name x', 'params: capacity too big'],
    };
    draw(s);
    expect(strip().dataset.failing).toBe('true');
    expect(q('[data-testid="vfx-stack-strip-count"]')!.textContent).toBe('1/2');
    // the row is closed: pressing the error opens it, scrolls to the field and selects column 9
    expect(row('drag').querySelector('[data-param]')).toBeNull();
    act(() => q('[data-testid="vfx-stack-strip-error"]')!.click());
    const f = field('drag', 'coefficient');
    expect(scrolled).toContain(f);
    const input = q('[data-testid="vfx-param-expr"]', f) as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([8, 9]);
    // next: the general error, wrapping back
    act(() => q('[data-testid="vfx-stack-strip-next"]')!.click());
    expect(q('[data-testid="vfx-stack-strip-error"]')!.textContent).toBe(
      'params: capacity too big',
    );
    expect(q('[data-testid="vfx-stack-strip-count"]')!.textContent).toBe('2/2');
  });

  it('a failed rebuild: the strip says the output is unchanged and offers Undo', () => {
    const s = makeStore({
      get: {
        ...GET,
        build: { status: 'failed', revision: 4, errors: ['lane l1: pipeline failed'] },
      },
    });
    draw(s);
    expect(q('[data-testid="vfx-stack-strip"]')!.dataset.build).toBe('failed');
    expect(q('[data-testid="vfx-stack-strip-build"]')).not.toBeNull();
    act(() => q('[data-testid="vfx-stack-strip-undo"]')!.click());
    expect(store.undoVfxStack).toHaveBeenCalledTimes(1);
  });

  it('G3-7: the strip shows an error without the effect file prefix', () => {
    const s = makeStore({
      errors: ['vfx/fx.vfx.json: update.drag.params.coefficient: must be >= 0'],
    });
    draw(s);
    expect(q('[data-testid="vfx-stack-strip-error"]')!.textContent).toBe(
      'update.drag.params.coefficient: must be >= 0',
    );
  });

  it('G3-7: a live value that differs from the file shows a dot; Write live value to file is one apply', () => {
    const s = makeStore();
    const live = {
      decls: [],
      values: { 'drag.coefficient': 2.3, 'drag.steps': 1, 'wind.on': false },
    };
    act(() =>
      root.render(
        <VfxStackView
          s={s}
          st={s.state}
          effects={[]}
          users={[]}
          onSelectEntity={() => {}}
          live={live}
        />,
      ),
    );
    openRow('drag');
    const dot = q('[data-testid="vfx-param-live"]', field('drag', 'coefficient'))!;
    expect(dot).not.toBeNull();
    expect(dot.getAttribute('aria-label')).toContain('live: 2.30');
    // steps: live 1 = its default (the file does not set it) -> no dot; the column stays
    expect(q('[data-testid="vfx-param-live"]', field('drag', 'steps'))).toBeNull();
    expect(q('.rr-vfx-param-live', field('drag', 'steps'))).not.toBeNull();
    runMenu(dot, 'Write live value to file');
    expect(applied()).toHaveBeenCalledTimes(1);
    const [, edit, held] = applied().mock.calls[0]!;
    expect(edit!.ops).toEqual([
      { op: 'set', path: ['update', 'drag', 'params', 'coefficient'], value: 2.3 },
    ]);
    expect(held).toMatchObject({ value: 2.3 });
  });

  it('G3-7: no live values (nothing selected / hidden): no dot', () => {
    const s = makeStore();
    draw(s);
    openRow('drag');
    expect(q('[data-testid="vfx-param-live"]')).toBeNull();
  });

  it('no strip outside the stack (no output)', () => {
    const s = makeStore({ status: 'unlinked', doc: null });
    draw(s);
    expect(q('[data-testid="vfx-stack-strip"]')).toBeNull();
  });
});

describe('a param the selected entity overrides (U6)', () => {
  const own = { name: 'Cloud', params: { drag: { coefficient: 0.25 } } };
  const view = (live: object | null) => {
    const s = makeStore();
    act(() =>
      root.render(
        <VfxStackView
          s={s}
          st={s.state}
          effects={[]}
          users={[]}
          onSelectEntity={() => {}}
          overrides={own}
          live={live as never}
        />,
      ),
    );
    openRow('drag');
  };
  const mark = (param: string) => q('[data-testid="vfx-param-own"]', field('drag', param));
  it('is marked in the fixed column, with the reason; other params are not', () => {
    view(null);
    expect(mark('coefficient')!.getAttribute('aria-label')).toBe(
      'Cloud has its own value 0.25: it wins over the value here',
    );
    expect(mark('steps')).toBeNull();
    expect(field('drag', 'coefficient').querySelector('.rr-vfx-param-live')).not.toBeNull();
  });
  it('a differing live value keeps its dot and Menu', () => {
    view({ decls: [{ id: 'drag.coefficient', default: 0.25 }], values: { 'drag.coefficient': 2 } });
    expect(mark('coefficient')).toBeNull();
    expect(q('[data-testid="vfx-param-live"]', field('drag', 'coefficient'))).not.toBeNull();
  });
});

describe('VO1: three params that are one colour', () => {
  const ch = (name: string, channel: string) =>
    P(name, 'float', { min: 0, max: 16, color: { name: 'rgb', channel } });
  const modules = [
    ...MODULES,
    {
      module: 'SetColor',
      stage: 'initialize',
      doc: '',
      reads: [],
      writes: [],
      params: [ch('r', 'r'), ch('g', 'g'), ch('b', 'b'), P('a', 'float')],
    },
  ] as unknown as StackModuleInfo[];
  const docOf = (params: object): StackDoc => ({
    ...DOC,
    initialize: [{ id: 'tint', module: 'SetColor', params: params as never }],
  });
  const colour = () => q('[data-color="rgb"]', row('tint'))!;
  const hex = () => q('[data-testid="vfx-param-color-hex"]', colour()) as HTMLInputElement;
  const typeHex = (text: string) => {
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(hex(), text);
      hex().dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => void hex().dispatchEvent(key('Enter')));
  };
  const open = (params: object, patch: Partial<store.VfxStackState> = {}) => {
    const s = makeStore({ doc: docOf(params), modules, ...patch });
    draw(s);
    openRow('tint');
    return s;
  };

  it('one row for r g b, the rest as before; the R G B rows open under it', () => {
    open({ r: 2, g: 0 });
    expect(hex().value).toBe('#ff00bc');
    expect(
      q('[data-testid="vfx-param-color-intensity"]', colour())!.getAttribute('aria-valuenow'),
    ).toBe('2');
    const rows = () => qa('[data-param]', row('tint')).map((e) => e.dataset.param);
    expect(rows()).toEqual(['a']);
    act(() => q('[data-testid="vfx-param-color-open"]', row('tint'))!.click());
    expect(rows()).toEqual(['r', 'g', 'b', 'a']);
  });

  it('a typed hex is one apply of the three; the same hex is none', () => {
    open({ r: 1, g: 1, b: 1 });
    typeHex('#ffffff');
    expect(applied()).not.toHaveBeenCalled();
    typeHex('#ff0000');
    expect(applied()).toHaveBeenCalledTimes(1);
    expect(applied().mock.calls[0]![1]).toEqual({
      label: 'Set tint.rgb',
      ops: (
        [
          ['r', 1],
          ['g', 0],
          ['b', 0],
        ] as const
      ).map(([p, value]) => ({ op: 'set', path: ['initialize', 'tint', 'params', p], value })),
    });
  });

  it('a drag is the store drag of the three params', () => {
    const s = open({ r: 1, g: 1, b: 1 });
    const el = () => q('[data-testid="vfx-param-color-intensity"]', colour())!;
    act(() => void el().dispatchEvent(pointer('pointerdown', 0)));
    act(() => void el().dispatchEvent(pointer('pointermove', 10)));
    act(() => void el().dispatchEvent(pointer('pointermove', 20)));
    expect(store.beginVfxDrag).toHaveBeenCalledWith(
      s,
      'initialize',
      'tint',
      ['r', 'g', 'b'],
      'rgb',
    );
    expect(vi.mocked(store.dragVfx).mock.lastCall![1]).toHaveLength(3);
    act(() => void el().dispatchEvent(key('Escape')));
    expect(store.cancelVfxDrag).toHaveBeenCalledTimes(1);
    expect(applied()).not.toHaveBeenCalled();
  });

  it('a bound / expression channel: no colour to edit, the channel named, its rows open', () => {
    open({ r: 1, g: { bind: 'age01' }, b: { expr: 'age01' } });
    expect(hex()).toBeNull();
    const why = q('[data-testid="vfx-param-color-bound"]', colour()) as HTMLInputElement;
    expect(why.disabled).toBe(true);
    expect(why.value).toBe('G ⇄  B ƒ');
    expect(why.getAttribute('aria-label')).toMatch(/set it to a value in the R G B rows/);
    expect(field('tint', 'g')).not.toBeNull();
  });

  it('an error of a channel, the own mark and the live dot show on the colour row', () => {
    const s = open({ r: 1, g: 1, b: 1 }, { errors: ['initialize.tint.params.g: must be <= 16'] });
    expect(colour().dataset.invalid).toBe('true');
    expect(document.getElementById(colour().getAttribute('aria-describedby')!)!.textContent).toBe(
      'G: must be <= 16',
    );
    const view = (live: object | null) =>
      act(() =>
        root.render(
          <VfxStackView
            s={s}
            st={s.state}
            effects={[]}
            users={[]}
            onSelectEntity={() => {}}
            overrides={{ name: 'Dust', params: { tint: { r: 0.5 } } }}
            live={live as never}
          />,
        ),
      );
    view(null);
    expect(q('[data-testid="vfx-param-own"]', colour())!.getAttribute('aria-label')).toMatch(
      /^Dust has its own R 0\.5/,
    );
    const values = { 'tint.r': 0.5, 'tint.g': 3, 'tint.b': 1 };
    view({ decls: [{ id: 'tint.r', default: 0.5 }], values });
    expect(q('[data-testid="vfx-param-own"]', colour())).toBeNull();
    act(() => q('[data-testid="vfx-param-live"]', colour())!.click());
    act(() => q('[data-testid="vfx-param-live-write"]', document.body)!.click());
    expect(applied()).toHaveBeenCalledTimes(1);
    expect(applied().mock.calls[0]![1]!.ops.map((o) => (o as { value: unknown }).value)).toEqual([
      1, 3, 1,
    ]);
  });
});
