// @vitest-environment jsdom
// G3-4a: the VFX panel skeleton drawn from a store state (VfxStackView): each row action calls
// the store once with the op builder's edit, rows keep their columns whatever their state, the
// aria attributes, the header menus and the empty states.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VfxGetResult } from '../../../shared/api/methods-vfx';
import type { StackDoc, StackModuleInfo } from './model';
import * as store from './store';
import { VfxStackView, type VfxStackViewProps } from './VfxStackPanel';

vi.mock('./store', async (orig) => {
  const real = await orig<typeof import('./store')>();
  return {
    ...real,
    applyVfxEdit: vi.fn(() => Promise.resolve(true)),
    undoVfxStack: vi.fn(() => Promise.resolve(true)),
    redoVfxStack: vi.fn(() => Promise.resolve(true)),
    openVfxEffect: vi.fn(),
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mod = (
  module: string,
  stage: StackModuleInfo['stage'],
  extra: Partial<StackModuleInfo> = {},
) => ({ module, stage, doc: '', reads: [], writes: [], params: [], ...extra }) as StackModuleInfo;

const MODULES: StackModuleInfo[] = [
  mod('PointEmitter', 'emitter'),
  mod('BurstEmitter', 'emitter'),
  mod('SpherePosition', 'initialize', { positionSource: true }),
  mod('ColorFromCapture', 'initialize'),
  mod('Drag', 'update'),
  mod('Turbulence', 'update'),
  mod('AgeAndKill', 'update', { kills: true }),
  mod('Points', 'render'),
  mod('curl.glsl', 'update'),
];

const DOC: StackDoc = {
  emitter: [{ id: 'emit', module: 'PointEmitter' }],
  initialize: [
    { id: 'pos', module: 'SpherePosition' },
    { id: 'color', module: 'ColorFromCapture' },
  ],
  update: [
    { id: 'drag', module: 'Drag' },
    { id: 'turb', module: 'Turbulence', enabled: false },
    { id: 'curl', module: 'curl.glsl' },
    { id: 'kill', module: 'AgeAndKill' },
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
  undoLabel: 'Remove turb',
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
    ...patch,
  };
  return s;
}

let host: HTMLDivElement;
let root: Root;
const q = (sel: string) => host.querySelector<HTMLElement>(sel);
const qa = (sel: string, el: ParentNode = host) => [...el.querySelectorAll<HTMLElement>(sel)];
const row = (id: string) => q(`[data-testid="vfx-module"][data-id="${id}"]`)!;

function draw(s: store.VfxStackStore, extra: Partial<VfxStackViewProps> = {}) {
  act(() =>
    root.render(
      <VfxStackView
        s={s}
        st={s.state}
        effects={[
          { name: 'fx', status: 'ok', lanes: [] },
          { name: 'sparks', status: 'builtin', lanes: [] },
        ]}
        users={[
          { id: 'a', name: 'Cloud' },
          { id: 'b', name: 'Dust' },
        ]}
        onSelectEntity={() => {}}
        {...extra}
      />,
    ),
  );
}

/** Open a DropdownMenu and run one of its items (by label). */
function runMenu(button: HTMLElement, label: string) {
  act(() => button.click());
  const item = qa('[role="menuitem"]', document.body).find((m) => m.textContent?.startsWith(label));
  if (!item) throw new Error(`no menu item ${label}`);
  act(() => item.click());
}

const applied = () => vi.mocked(store.applyVfxEdit);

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

describe('module rows: one store call per action', () => {
  it('toggle sends toggleEnabled once', () => {
    const s = makeStore();
    draw(s);
    act(() => row('drag').querySelector<HTMLElement>('[role="switch"]')!.click());
    expect(applied()).toHaveBeenCalledTimes(1);
    expect(applied().mock.calls[0]![0]).toBe(s);
    expect(applied().mock.calls[0]![1]).toEqual(
      store.vfxStackOps(s).toggleEnabled(DOC, 'update', 'drag', false),
    );
  });

  it.each([
    [
      'Move up',
      'turb',
      (s: store.VfxStackStore) => store.vfxStackOps(s).moveUp(DOC, 'update', 'turb'),
    ],
    [
      'Move down',
      'turb',
      (s: store.VfxStackStore) => store.vfxStackOps(s).moveDown(DOC, 'update', 'turb'),
    ],
    [
      'Duplicate',
      'turb',
      (s: store.VfxStackStore) => store.vfxStackOps(s).duplicateModule(DOC, 'update', 'turb'),
    ],
    [
      'Remove',
      'turb',
      (s: store.VfxStackStore) => store.vfxStackOps(s).removeModule(DOC, 'update', 'turb'),
    ],
  ])('row menu %s sends one edit', (label, id, expected) => {
    const s = makeStore();
    draw(s);
    runMenu(row(id).querySelector('[data-testid="vfx-module-menu"]')!, label);
    expect(applied()).toHaveBeenCalledTimes(1);
    expect(applied().mock.calls[0]![1]).toEqual(expected(s));
  });

  it('single-module rows swap through their Select', () => {
    const s = makeStore();
    draw(s);
    const emit = row('emit');
    expect(emit.querySelector('[role="switch"]')).toBeNull();
    expect(emit.querySelector('[data-testid="vfx-module-menu"]')).toBeNull();
    expect(emit.querySelector('[data-testid="vfx-module-grip"]')).toBeNull();
    act(() => emit.querySelector<HTMLElement>('[data-testid="vfx-module-replace"]')!.click());
    act(() =>
      document.body
        .querySelector<HTMLElement>('[data-testid="vfx-module-replace-option-BurstEmitter"]')!
        .click(),
    );
    expect(applied()).toHaveBeenCalledTimes(1);
    expect(applied().mock.calls[0]![1]).toEqual(
      store.vfxStackOps(s).setSingleModule(DOC, 'emitter', 'BurstEmitter'),
    );
  });

  it('AgeAndKill: reorder only (no toggle, Remove disabled)', () => {
    const s = makeStore();
    draw(s);
    const kill = row('kill');
    expect(kill.querySelector('[role="switch"]')).toBeNull();
    expect(kill.querySelector('[data-testid="vfx-module-grip"]')).not.toBeNull();
    act(() => kill.querySelector<HTMLElement>('[data-testid="vfx-module-menu"]')!.click());
    const items = qa('[role="menuitem"]', document.body);
    const enabled = items.filter(
      (i) => i.getAttribute('aria-disabled') !== 'true' && !i.hasAttribute('disabled'),
    );
    expect(enabled.map((i) => i.textContent)).toEqual(['Move up']);
  });

  it('dragging a row by its grip onto another sends one move', () => {
    const s = makeStore();
    draw(s);
    const grip = row('kill').querySelector<HTMLElement>('[data-testid="vfx-module-grip"]')!;
    const target = row('drag');
    act(() => {
      grip.dispatchEvent(new Event('dragstart', { bubbles: true }));
    });
    act(() => {
      const over = new Event('dragover', { bubbles: true, cancelable: true });
      Object.assign(over, { clientY: 0 });
      target.dispatchEvent(over);
    });
    expect(target.dataset['drop']).toBe('before');
    act(() => {
      target.dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }));
    });
    expect(applied()).toHaveBeenCalledTimes(1);
    expect(applied().mock.calls[0]![1]).toEqual(
      store.vfxStackOps(s).moveModule(DOC, 'update', 'kill', 0),
    );
  });

  it('[+] opens a Combobox of the stage modules; a choice adds once', () => {
    const s = makeStore();
    draw(s);
    expect(q('[data-testid="vfx-stage-add-emitter"]')).toBeNull();
    act(() => q('[data-testid="vfx-stage-add-update"]')!.click());
    const input = q('[data-testid="vfx-add-update"]') as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    // typing opens the list; choosing an option commits it
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(input, 'Turb');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() =>
      document.body
        .querySelector<HTMLElement>('[data-testid="vfx-add-update-option-Turbulence"]')!
        .click(),
    );
    expect(q('[data-testid="vfx-add-update"]')).toBeNull();
    expect(applied()).toHaveBeenCalledTimes(1);
    expect(applied().mock.calls[0]![1]).toEqual(
      store.vfxStackOps(s).addModule(DOC, 'update', 'Turbulence'),
    );
  });
});

describe('rows keep their box', () => {
  it('on, off and error rows have the same columns; off only greys, error only fills the dot', () => {
    const s = makeStore({ errors: ['update.drag: broken'] });
    draw(s);
    const cols = (id: string) => qa('.rr-vfx-row > .rr-vfx-col', row(id)).map((c) => c.className);
    expect(cols('turb')).toEqual(cols('curl'));
    expect(cols('drag')).toEqual(cols('turb'));
    expect(cols('emit')).toEqual(cols('drag'));
    expect(row('turb').querySelector('.rr-vfx-row')!.getAttribute('data-inert')).toBe('true');
    expect(row('drag').querySelector('[data-testid="vfx-module-error"]')).not.toBeNull();
    expect(row('turb').querySelector('[data-testid="vfx-module-error"]')).toBeNull();
    const css = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), 'vfx-stack.css'),
      'utf8',
    );
    const rule = /\.rr-vfx-row \{([^}]*)\}/.exec(css)![1]!;
    expect(rule).toMatch(/height: var\(--vj-control-h\)/);
    expect(rule).toMatch(/grid-template-columns/);
    // no state rule changes the row's size
    expect(css).not.toMatch(/\[data-(inert|drop)[^{]*\{[^}]*(height|padding|margin|border-width)/);
  });
});

describe('aria', () => {
  it('lists, switches, disclosure and error descriptions', () => {
    const s = makeStore({ errors: ['update.drag: broken'] });
    draw(s);
    expect(q('[role="list"][aria-label="Update modules"]')).not.toBeNull();
    expect(qa('[role="listitem"]')).toHaveLength(8);
    const sw = row('turb').querySelector<HTMLElement>('[role="switch"]')!;
    expect(sw.getAttribute('aria-checked')).toBe('false');
    expect(sw.getAttribute('aria-label')).toBe('Enable turb');
    const open = row('drag').querySelector<HTMLElement>('[data-testid="vfx-module-open"]')!;
    expect(open.getAttribute('aria-expanded')).toBe('false');
    const params = document.getElementById(open.getAttribute('aria-controls')!)!;
    expect(params.hidden).toBe(true);
    act(() => open.click());
    expect(open.getAttribute('aria-expanded')).toBe('true');
    expect(params.hidden).toBe(false);
    const desc = document.getElementById(row('drag').getAttribute('aria-describedby')!)!;
    expect(desc.textContent).toBe('broken');
    expect(row('curl').querySelector('[data-testid="vfx-module-code"]')).not.toBeNull();
    expect(row('drag').querySelector('[data-testid="vfx-module-code"]')).toBeNull();
  });

  it('a param slot renders G3-4b content under an open row', () => {
    const s = makeStore();
    draw(s, { renderParams: (r) => <span data-testid="param-slot">{r.id}</span> });
    expect(q('[data-testid="param-slot"]')).toBeNull();
    act(() => row('drag').querySelector<HTMLElement>('[data-testid="vfx-module-open"]')!.click());
    expect(q('[data-testid="param-slot"]')!.textContent).toBe('drag');
  });
});

describe('header', () => {
  it('effect Select marks built-ins and opens the chosen one', () => {
    const s = makeStore();
    draw(s);
    act(() => q('[data-testid="vfx-stack-effect"]')!.click());
    const opt = document.body.querySelector<HTMLElement>(
      '[data-testid="vfx-stack-effect-option-sparks"]',
    )!;
    expect(opt.textContent).toBe('sparks (built-in)');
    act(() => opt.click());
    expect(store.openVfxEffect).toHaveBeenCalledWith(s, 'sparks');
  });

  it('×N lists the entities; choosing one selects it', () => {
    const s = makeStore();
    const pick = vi.fn();
    draw(s, { onSelectEntity: pick });
    const users = q('[data-testid="vfx-stack-users"]')!;
    expect(users.textContent).toBe('×2');
    runMenu(users, 'Dust');
    expect(pick).toHaveBeenCalledWith('b');
  });

  it('⋯ Undo <label> calls the store once; Redo is disabled without a step', () => {
    const s = makeStore();
    draw(s);
    runMenu(q('[data-testid="vfx-stack-more"]')!, 'Undo Remove turb');
    expect(store.undoVfxStack).toHaveBeenCalledTimes(1);
    act(() => q('[data-testid="vfx-stack-more"]')!.click());
    const redo = document.body.querySelector<HTMLElement>('[data-testid="vfx-stack-redo"]')!;
    expect(redo.getAttribute('aria-disabled') === 'true' || redo.hasAttribute('disabled')).toBe(
      true,
    );
  });
});

describe('empty states', () => {
  it('no output: Start output, no stages', () => {
    const s = makeStore({ status: 'unlinked', doc: null, get: null });
    draw(s);
    expect(q('[data-testid="vfx-stack-unlinked"] [data-testid="start-output"]')).not.toBeNull();
    expect(q('[data-testid="vfx-stack-stages"]')).toBeNull();
  });
  it('bad file: the problems and Open file, no stages', () => {
    const s = makeStore({
      status: 'bad',
      doc: null,
      get: { ...GET, status: 'bad', effect: undefined, problems: ['update[0]: bad module'] },
    });
    draw(s);
    expect(q('[data-testid="vfx-stack-problems"]')!.textContent).toContain('update[0]: bad module');
    expect(q('[data-testid="vfx-stack-open-file"]')).not.toBeNull();
    expect(q('[data-testid="vfx-stack-stages"]')).toBeNull();
  });
  it('no effect: a hint', () => {
    const s = makeStore({ status: 'idle', name: null, doc: null, get: null });
    draw(s);
    expect(q('[data-testid="vfx-stack-no-effect"]')).not.toBeNull();
  });
});

describe('file actions (G3-6)', () => {
  const actions = () => ({
    openCode: vi.fn(),
    moduleFiles: vi.fn(() => ['curl.glsl', 'lift.glsl']),
    newModule: vi.fn(async (name: string) => ({ ok: true as const, name: `${name}.glsl` })),
    duplicate: vi.fn(async (name: string) => ({ ok: true as const, name })),
    openFile: vi.fn(async () => null),
  });
  const type = (input: HTMLInputElement, text: string) =>
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(input, text);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });

  it('without actions the code button and the file items are off', () => {
    draw(makeStore());
    const code = row('curl').querySelector<HTMLButtonElement>('[data-testid="vfx-module-code"]')!;
    expect(code.disabled).toBe(true);
  });

  it("a custom module's {} opens its file's function", () => {
    const a = actions();
    draw(makeStore(), { actions: a });
    const code = row('curl').querySelector<HTMLButtonElement>('[data-testid="vfx-module-code"]')!;
    expect(code.disabled).toBe(false);
    act(() => code.click());
    expect(a.openCode).toHaveBeenCalledWith('curl.glsl');
  });

  it('[+] lists the project module files and "New custom module…" creates one in one call', async () => {
    const a = actions();
    draw(makeStore(), { actions: a });
    act(() => q('[data-testid="vfx-stage-add-update"]')!.click());
    type(q('[data-testid="vfx-add-update"]') as HTMLInputElement, 'l');
    expect(
      document.body.querySelector('[data-testid="vfx-add-update-option-lift.glsl"]'),
    ).not.toBeNull();
    type(q('[data-testid="vfx-add-update"]') as HTMLInputElement, 'New');
    act(() =>
      document.body
        .querySelector<HTMLElement>('[data-testid="vfx-add-update-option-New custom module…"]')!
        .click(),
    );
    expect(applied()).not.toHaveBeenCalled();
    const name = document.body.querySelector<HTMLInputElement>(
      '[data-testid="vfx-new-module-name"]',
    )!;
    type(name, 'lift');
    // an existing file is refused before anything is written
    expect(
      document.body.querySelector<HTMLButtonElement>('[data-testid="vfx-new-module-ok"]')!.disabled,
    ).toBe(true);
    type(name, 'push');
    await act(async () =>
      document.body.querySelector<HTMLButtonElement>('[data-testid="vfx-new-module-ok"]')!.click(),
    );
    expect(a.newModule).toHaveBeenCalledTimes(1);
    expect(a.newModule).toHaveBeenCalledWith('push', 'update');
    expect(document.body.querySelector('[data-testid="vfx-new-module"]')).toBeNull();
  });

  it('⋯ Duplicate as… asks a name and duplicates once; Open file reveals the file', async () => {
    const a = actions();
    const s = makeStore();
    draw(s, { actions: a });
    runMenu(q('[data-testid="vfx-stack-more"]')!, 'Duplicate as');
    const name = document.body.querySelector<HTMLInputElement>(
      '[data-testid="vfx-duplicate-name"]',
    )!;
    expect(name.value).toBe('fxCopy');
    type(name, 'sparks');
    // an existing effect name is refused
    expect(
      document.body.querySelector<HTMLButtonElement>('[data-testid="vfx-duplicate-ok"]')!.disabled,
    ).toBe(true);
    type(name, 'fx2');
    await act(async () =>
      document.body.querySelector<HTMLButtonElement>('[data-testid="vfx-duplicate-ok"]')!.click(),
    );
    expect(a.duplicate).toHaveBeenCalledTimes(1);
    expect(a.duplicate).toHaveBeenCalledWith('fx2');
    runMenu(q('[data-testid="vfx-stack-more"]')!, 'Open file');
    expect(a.openFile).toHaveBeenCalledWith('fx');
  });
});
