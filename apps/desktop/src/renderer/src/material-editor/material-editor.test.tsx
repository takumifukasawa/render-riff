// @vitest-environment jsdom
// M3c: the material screen over a fake output: what a row shows, a drag, Esc, reset, a value a
// timeline holds, the states, outside changes, and whose Mod+Z it is.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ShaderApiParam } from '../../../shared/api/doc-schemas';
import type { TextureSnapshot } from '../../../shared/texture-files';
import { parseChord } from '../commands/chord';
import { createCommandRegistry } from '../commands/registry';
import { dispatchKey } from '../commands/window-commands';
import { keymapFor } from '../commands/keymap';
import { engineDocChanges } from '../doc-edit/engine-io';
import { stepDocEdit } from '../doc-edit/store';
import { startProjectDrag } from '../project/project-dnd';
import { PROJECT_ITEM_MIME } from '../project/project-drop';
import { startSceneEditCommands } from '../hierarchy/scene-edit-commands';
import { entityItems } from '../hierarchy/hierarchy-state';
import type { MaterialsReport } from '../host/protocol/material-report';
import { followRenamedMaterial, selectMaterial } from '../selection/material-selection';
import { getAppSelection, setSelection } from '../selection/selection';
import { registerMaterialCommands } from './commands';
import { createFakeOutput } from './fake-output';
import { createMaterialLive, tickMaterialLive, type MaterialLive } from './live';
import { MaterialView } from './MaterialInspector';
import { connectMaterialEdit, createMaterialEdit, type MaterialEditStore } from './page';

vi.mock('../scene/scene-boot', async (orig) => ({
  ...(await orig<typeof import('../scene/scene-boot')>()),
  getEditorScene: () => ({ store: {} }),
}));
vi.mock('../scene/scene-store', async (orig) => ({
  ...(await orig<typeof import('../scene/scene-store')>()),
  canUndoEditorScene: () => true,
  canRedoEditorScene: () => true,
  editorSceneBusy: () => false,
  playingEditorScene: () => false,
  undoEditorScene: vi.fn(),
  redoEditorScene: vi.fn(),
}));
vi.mock('../host/engine-client', async (orig) => ({
  ...(await orig<typeof import('../host/engine-client')>()),
  getEngineClient: () => ({ send: () => true, on: () => () => {} }),
}));
const { undoEditorScene } = await import('../scene/scene-store');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PARAMS: ShaderApiParam[] = [
  { name: 'width', type: 'float', default: 0.1, min: 0, max: 1, doc: 'Stripe width.', unit: 'm' },
  { name: 'tint', type: 'vec4', default: [1, 1, 1, 1], doc: '' },
  { name: 'flip', type: 'bool', default: false, doc: '' },
  { name: 'glow', type: 'vec3', default: [2, 0, 0], min: 0, max: 4, ui: 'color', doc: 'Glow.' },
  { name: 'steps', type: 'int', default: 2, min: 1.4, max: 3.5, doc: '' },
  { name: 'shift', type: 'vec3', default: [0, 0, 0], min: -1, max: 1, ui: 'color', doc: '' },
];
const REPORT: MaterialsReport = { files: ['wash.glsl'], materials: [], project: ['wash', 'veil'] };

let fake: ReturnType<typeof createFakeOutput>;
let live: MaterialLive;
let store: MaterialEditStore;
let link: (up: boolean) => void;
let host: HTMLDivElement;
let root: Root;
let off: () => void;
let clock = 0;

const el = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
const now = (id: string) => Number(el(id).getAttribute('aria-valuenow'));
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
const tick = () => act(() => tickMaterialLive(live, fake.out.tick(), (clock += 250)));
let images: TextureSnapshot | null = null;
const render = (id = 'wash', report: MaterialsReport | null = REPORT) =>
  act(() => root.render(<MaterialView {...{ id, store, live, report, images }} users={2} />));

beforeEach(async () => {
  fake = createFakeOutput(
    {
      wash: { version: 1, id: 'wash', shader: 'wash.glsl', values: { roughness: 0.3, old: 4 } },
      veil: { version: 1, id: 'veil' },
    },
    PARAMS,
  );
  live = createMaterialLive();
  store = createMaterialEdit(
    fake.client,
    live,
    () => {},
    () => clock,
  );
  selectMaterial(getAppSelection(), 'wash');
  off = connectMaterialEdit(store, getAppSelection(), {
    isShown: () => true,
    subscribeShown: () => () => {},
    subscribeLink: (cb) => ((link = cb), cb(true), () => {}),
    subscribeChanged: engineDocChanges(fake.client, 'material'),
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await settle();
  tick();
  render();
});
afterEach(() => {
  act(() => root.unmount());
  off();
  host.remove();
  setSelection(getAppSelection(), []);
  vi.clearAllMocks();
});

const pointer = (type: string, y: number) =>
  Object.assign(new MouseEvent(type, { bubbles: true, clientX: -y, clientY: y, button: 0 }), {
    pointerId: 1,
  });
const fire = (id: string, e: Event) => act(() => void el(id).dispatchEvent(e));
function drag(id: string, to = -40) {
  fire(id, pointer('pointerdown', 0));
  fire(id, pointer('pointermove', to / 2));
  fire(id, pointer('pointermove', to));
}
const setLive = (name: string, v: unknown) => {
  fake.out.live[`material.wash.${name}`] = v;
  tick();
};

describe('what the screen shows', () => {
  it('the file, its shader and users, then the built-in, declared and undeclared values', () => {
    expect(el('material-file').textContent).toBe('wash.material.json');
    expect(el('material-shader').textContent).toBe('wash.glsl');
    expect(el('material-users').textContent).toBe('2 meshes');
    const rows = [
      ...host.querySelectorAll('[data-testid="inspector-section-material-values"] [data-row]'),
    ];
    expect(rows.map((r) => r.getAttribute('data-row'))).toEqual(
      [
        ...['color', 'roughness', 'metallic', 'emissive', 'emissiveIntensity'],
        ...['width', 'tint', 'flip', 'glow', 'steps', 'shift', 'old'],
      ].map((n) => `material-${n}`),
    );
    expect(now('material-roughness')).toBe(0.3);
    expect(now('material-param-width')).toBe(0.1);
    // dimmed = not in the file
    const dim = (n: string) =>
      host.querySelector(`[data-row="material-${n}"] [data-default]`) !== null;
    expect([dim('roughness'), dim('width')]).toEqual([false, true]);
  });

  it('S2: the swatches of Colour show the sRGB values as they are, live and in the file', () => {
    setLive('color', [0.5, 0, 1]);
    const css = [...host.querySelectorAll<HTMLElement>('[data-row="material-color"] .rr-swatch')];
    expect(css.map((e) => e.style.background)).toEqual(['rgb(128, 0, 255)', 'rgb(204, 204, 204)']);
  });

  it('a live value that differs is what the field shows, with the file value beside it', () => {
    setLive('roughness', 0.75);
    expect(now('material-roughness')).toBe(0.75);
    expect(el('material-roughness-file').textContent).toBe('0.3');
    expect(el('material-roughness-live').getAttribute('aria-label')).toBe('live: 0.75 (file: 0.3)');
    setLive('tint_y', 0.5);
    expect(now('material-param-tint-y')).toBe(0.5);
    expect(el('material-param-tint-file').textContent).toBe('Default: 1, 1, 1, 1');
  });

  it('a shader no mesh uses cannot be opened, and says so', () => {
    expect((el('material-shader-open') as HTMLButtonElement).disabled).toBe(false);
    render('wash', { ...REPORT, files: [] });
    expect((el('material-shader-open') as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('edits', () => {
  it('a drag starts at the live value, moves the meshes, and saves once on release', async () => {
    setLive('roughness', 0.75);
    drag('material-roughness');
    const { sent, labels } = fake.out;
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.at(-1)!.id).toBe('material.wash.roughness');
    const value = sent.at(-1)!.value as number;
    expect(value).toBeGreaterThan(0.75);
    expect(labels).toEqual([]);
    fire('material-roughness', pointer('pointerup', -40));
    await settle();
    expect(labels).toEqual(['Set roughness']);
    expect(fake.out.files['wash']!.values).toEqual({ roughness: value, old: 4 });
    // no flash of the value before: neither before nor after the next tick
    expect(now('material-roughness')).toBe(value);
    tick();
    expect(now('material-roughness')).toBe(value);
    expect(el('material-roughness-file').textContent).toBe('');
  });

  it('Esc gives back the live value from before the drag, and saves nothing', async () => {
    setLive('roughness', 0.75);
    drag('material-roughness');
    fire('material-roughness', new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await settle();
    expect(fake.out.sent.at(-1)).toEqual({ id: 'material.wash.roughness', value: 0.75 });
    expect(fake.out.labels).toEqual([]);
    expect(now('material-roughness')).toBe(0.75);
  });

  it('one axis of a vec4 writes its live param and stores the whole vector', async () => {
    fire('material-param-tint-z', new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    await settle();
    const tint = fake.out.files['wash']!.values!['tint'] as number[];
    expect(tint).toHaveLength(4);
    expect(tint[2]).toBeGreaterThan(1);
    expect(fake.out.live['material.wash.tint_z']).toBe(tint[2]);
  });

  it('S3: an int whose range has fractional ends stops at the whole numbers inside it', async () => {
    const dragged = async (to: number) => {
      drag('material-param-steps', to);
      fire('material-param-steps', pointer('pointerup', to));
      await settle();
      return fake.out.files['wash']!.values!['steps'];
    };
    expect(await dragged(-4000)).toBe(3);
    expect(await dragged(4000)).toBe(2);
  });

  it('the first value of a file without `values`; a bool', async () => {
    act(() => selectMaterial(getAppSelection(), 'veil'));
    await settle();
    render('veil');
    act(() => el('material-param-flip').click());
    await settle();
    expect(fake.out.files['veil']!.values).toEqual({ flip: true });
  });

  it('Reset to default removes the key; off when the file has none', async () => {
    const reset = (row: string) => {
      act(() => el(`material-${row}-menu`).click());
      return el('material-value-reset');
    };
    const item = reset('roughness');
    act(() => item.click());
    await settle();
    expect(fake.out.files['wash']!.values).toEqual({ old: 4 });
    expect(fake.out.labels).toEqual(['Reset roughness']);
    expect(now('material-roughness')).toBe(0.5);
    expect(reset('metallic').getAttribute('aria-disabled')).toBe('true');
  });

  describe('S8: a live value a knob moved', () => {
    const item = (row: string, id: string) => {
      act(() => el(`material-${row}-menu`).click());
      return el(id);
    };
    const run = (row: string, id: string) => {
      const e = item(row, id);
      act(() => e.click());
    };
    const off = (e: HTMLElement) => e.getAttribute('aria-disabled') === 'true';

    it('is saved as one undo step', async () => {
      setLive('roughness', 0.8);
      run('roughness', 'material-value-save-live');
      await settle();
      tick();
      expect(fake.out.files['wash']!.values).toEqual({ roughness: 0.8, old: 4 });
      expect(fake.out.labels).toEqual(['Set roughness']);
      expect(el('material-roughness-live')).toBeNull();
    });

    it('goes back to the value of the file, or its default, and writes no file', async () => {
      setLive('metallic', 0.8);
      run('metallic', 'material-value-back');
      await settle();
      expect(fake.out.sent).toEqual([{ id: 'material.wash.metallic', value: 0 }]);
      expect(now('material-metallic')).toBe(0); // before the next tick too
      expect(el('material-metallic-live')).toBeNull();
      setLive('tint_y', 0.5);
      run('param-tint', 'material-value-back');
      await settle();
      expect(fake.out.live['material.wash.tint_y']).toBe(1);
      expect(fake.out.labels).toEqual([]);
    });

    it('both are off while the live value is the one of the file', () => {
      expect(off(item('roughness', 'material-value-save-live'))).toBe(true);
      expect(off(el('material-value-back'))).toBe(true);
    });
  });

  it('a value a timeline holds is named and cannot be edited', async () => {
    fake.out.held = ['material.wash.roughness', 'material.wash.tint_x'];
    setLive('roughness', 0.9);
    expect(el('material-driven').textContent).toBe('Roughness, tint');
    expect(now('material-roughness')).toBe(0.9);
    drag('material-roughness');
    fire('material-roughness', pointer('pointerup', -40));
    await settle();
    expect(fake.out.sent).toEqual([]);
    expect((el('material-roughness-menu') as HTMLButtonElement).disabled).toBe(true);
    expect((el('material-metallic-menu') as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('M3e2: colours and the emissive intensity', () => {
  const hexOf = (id: string) => el(`${id}-hex`) as HTMLInputElement;
  async function typeHex(id: string, text: string) {
    act(() => {
      hexOf(id).focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        hexOf(id),
        text,
      );
      hexOf(id).dispatchEvent(new Event('input', { bubbles: true }));
    });
    fire(`${id}-hex`, new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await settle();
  }

  it('the mark makes a colour field: the file gets linear values, one undo step; Reset', async () => {
    expect(hexOf('material-param-glow').value.toLowerCase()).toContain('ff0000');
    expect(now('material-param-glow-intensity')).toBe(2);
    await typeHex('material-param-glow', '#808080');
    const glow = fake.out.files['wash']!.values!['glow'] as number[];
    expect(glow).toHaveLength(3);
    for (const v of glow) expect(v).toBeCloseTo(2 * 0.21586, 4);
    expect(fake.out.live['material.wash.glow']).toEqual(glow);
    expect(fake.out.labels).toEqual(['Set glow']);
    act(() => el('material-param-glow-menu').click());
    act(() => el('material-value-reset').click());
    await settle();
    expect(fake.out.files['wash']!.values).not.toHaveProperty('glow');
    expect(hexOf('material-param-glow').value.toLowerCase()).toContain('ff0000');
  });

  it('a drag of the scale stops at the max; Esc gives back the live value', async () => {
    setLive('glow', [0, 3, 0]);
    drag('material-param-glow-intensity', -4000);
    expect(fake.out.sent.at(-1)).toEqual({ id: 'material.wash.glow', value: [0, 4, 0] });
    fire(
      'material-param-glow-intensity',
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    await settle();
    expect(fake.out.sent.at(-1)).toEqual({ id: 'material.wash.glow', value: [0, 3, 0] });
    expect(fake.out.labels).toEqual([]);
  });

  it('a live colour stands beside the one of the file; a held one is read-only', () => {
    setLive('glow', [0, 3, 0]);
    expect(hexOf('material-param-glow').value.toLowerCase()).toContain('00ff00');
    const file = el('material-param-glow-file').querySelector<HTMLElement>('.rr-swatch')!;
    expect(file.getAttribute('aria-label')).toBe('Default: 2, 0, 0');
    expect(file.style.background).toBe('rgb(255, 0, 0)');
    fake.out.held = ['material.wash.glow'];
    tick();
    expect(hexOf('material-param-glow').disabled).toBe(true);
  });

  it('the swatch of an HDR file value has the hue of its hex, not a clipped one', async () => {
    act(() => fake.out.put('wash', { version: 1, id: 'wash', values: { emissive: [4, 2, 0] } }));
    await settle();
    setLive('emissive', [0, 0, 1]);
    const file = el('material-emissive-file').querySelector<HTMLElement>('.rr-swatch')!;
    expect(file.style.background).toBe('rgb(255, 188, 0)');
  });

  it('a range that does not fit a colour keeps three numbers', () => {
    expect(hexOf('material-param-shift')).toBeNull();
    expect(now('material-param-shift-x')).toBe(0);
  });

  it('Emissive Intensity: a number up to 10, apart from the scale of the Emissive colour', async () => {
    expect(now('material-emissiveIntensity')).toBe(1);
    expect(el('material-emissiveIntensity').getAttribute('aria-valuemax')).toBe('10');
    drag('material-emissiveIntensity', -8000);
    fire('material-emissiveIntensity', pointer('pointerup', -8000));
    await settle();
    expect(fake.out.files['wash']!.values).toMatchObject({ emissiveIntensity: 10 });
    expect(el('material-emissive-intensity').getAttribute('aria-label')).toBe(
      'Emissive colour scale',
    );
    const tipOf = (id: string) => el(id).closest('[data-tip]')?.getAttribute('data-tip');
    expect(tipOf('material-emissive-intensity')).toMatch(/Emissive Intensity/);
  });
});

describe('states', () => {
  it('S7: says that a material over the limit of the scene is not drawn', () => {
    const info = (id: string) => ({ id, state: 'ok' as const, problem: null, shader: null });
    const others = Array.from({ length: 16 }, (_, i) => ({ ...info(`m${i}`), values: {} }));
    expect(el('material-over-limit')).toBeNull();
    render('wash', { ...REPORT, materials: others });
    expect(el('material-over-limit').textContent).toMatch(/Not drawn.*more than 16/);
    render('wash', { ...REPORT, materials: [...others.slice(1), { ...info('wash'), values: {} }] });
    expect(el('material-over-limit')).toBeNull();
  });

  it('no output, then back; loading', async () => {
    act(() => link(false));
    expect(el('material-unlinked').textContent).toMatch(/Output not running/);
    expect(el('material-roughness')).toBeNull();
    act(() => link(true));
    expect(el('material-loading')).not.toBeNull();
    await settle();
    expect(el('material-roughness')).not.toBeNull();
  });

  it('a broken file lists its problems; a file that is gone says so', async () => {
    fake.out.bad = 'materials/wash.material.json: not JSON';
    act(() => fake.out.put('wash', fake.out.files['wash']!));
    await settle();
    expect(el('material-problems').textContent).toMatch(/not valid.*not JSON/);
    const open = vi.fn(async () => ({ ok: true })); // M4R: its text opens in the system's editor
    vi.stubGlobal('api', { scriptTools: { open } });
    act(() => el('open-doc-text').click());
    vi.unstubAllGlobals();
    expect(open).toHaveBeenCalledWith('materials/wash.material.json');
    expect(el('material-roughness')).toBeNull();
    fake.out.bad = null;
    act(() => fake.out.remove('wash'));
    await settle();
    expect(el('material-error').textContent).toMatch(/no material "wash"/);
  });

  it('a refused edit says why and shows the file value again', async () => {
    fake.out.refuse = 'the file changed on disk';
    drag('material-roughness');
    fire('material-roughness', pointer('pointerup', -40));
    await settle();
    expect(el('material-notice').textContent).toMatch(
      /^Edit not applied: the file changed on disk/,
    );
    expect(now('material-roughness')).toBe(0.3);
    expect(fake.out.live['material.wash.roughness']).toBe(0.3);
  });

  it('follows a change made elsewhere, before the next tick too', async () => {
    act(() => fake.out.put('wash', { version: 1, id: 'wash', values: { roughness: 0.6 } }));
    await settle();
    expect(now('material-roughness')).toBe(0.6);
    expect(el('material-roughness-live')).toBeNull();
  });

  it('follows the rename of its file', async () => {
    fake.out.files['foam'] = { version: 1, id: 'foam', values: { roughness: 0.9 } };
    act(() =>
      followRenamedMaterial(getAppSelection(), {
        from: 'materials/wash.material.json',
        to: 'materials/foam.material.json',
      }),
    );
    await settle();
    render('foam');
    expect(now('material-roughness')).toBe(0.9);
  });
});

describe('Mod+Z', () => {
  const entries = keymapFor('editor').map((entry) => ({ entry, chord: parseChord(entry.key) }));
  const press = (shiftKey = false) =>
    dispatchKey(
      reg,
      entries,
      {
        ...{ key: 'z', code: 'KeyZ', metaKey: true, ctrlKey: false, altKey: false, shiftKey },
        ...{ repeat: false, preventDefault: () => {}, stopPropagation: () => {} },
      },
      'mac',
    );
  let reg: ReturnType<typeof createCommandRegistry>;
  beforeEach(async () => {
    reg = createCommandRegistry();
    startSceneEditCommands(reg);
    registerMaterialCommands(reg, () => store);
    fire('material-roughness', new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    await settle();
  });
  const run = (id: string) => reg.commands.get(id)!.enabled!();

  it('is the material history with the focus in the Inspector, the scene one elsewhere', async () => {
    el('material-roughness').focus();
    expect([run('material.undo'), run('scene.undo')]).toEqual([true, false]);
    press();
    await settle();
    expect(fake.out.steps).toEqual(['undo']);
    expect(now('material-roughness')).toBe(0.3);
    press(true);
    await settle();
    expect(fake.out.steps).toEqual(['undo', 'redo']);
    expect(undoEditorScene).not.toHaveBeenCalled();
    act(() => el('material-roughness').blur());
    expect([run('material.undo'), run('scene.undo')]).toEqual([false, true]);
  });

  it('is the scene one with an entity selected, and never the scene one when it has no step', async () => {
    el('material-roughness').focus();
    act(() => setSelection(getAppSelection(), entityItems(['box'])));
    expect([run('material.undo'), run('scene.undo')]).toEqual([false, true]);
    act(() => selectMaterial(getAppSelection(), 'veil'));
    await settle();
    render('veil');
    el('material-roughness').focus();
    expect([run('material.undo'), run('scene.undo')]).toEqual([false, false]);
  });
});

describe('M4U: textures', () => {
  const listed = (...files: string[]): TextureSnapshot => ({
    seq: 1,
    files: files.map((file) => ({ file, bytes: 1, mtimeMs: 1 })),
    truncated: false,
  });
  const file = () => fake.out.files['wash']!;
  const shown = (name: string) => el(`material-texture-${name}`);
  const choose = async (name: string, option: string) => {
    act(() => shown(name).click());
    act(() => el(`material-texture-${name}-option-${option}`).click());
    await settle();
  };
  const put = async (textures?: Record<string, string>) => {
    const rest = { ...file() };
    delete rest.textures;
    act(() => fake.out.put('wash', { ...rest, ...(textures ? { textures } : {}) }));
    await settle();
  };
  beforeEach(async () => {
    images = listed('bump.png', 'wood.png');
    fake.out.textures = [{ name: 'mask', doc: 'Where it glows.', colorSpace: 'linear' }];
    await put();
    render();
  });
  afterEach(() => void (images = null));

  it('a row per slot, per declared texture and per name nothing declares, then UV Scale', async () => {
    await put({ color: 'wood.png', old: 'bump.png' });
    const rows = [
      ...host.querySelectorAll('[data-testid="inspector-section-material-textures"] [data-row]'),
    ].map((r) => r.getAttribute('data-row'));
    expect(rows).toEqual([
      ...['color', 'normal', 'roughness', 'metallic', 'mask', 'old'].map(
        (n) => `material-texture-${n}`,
      ),
      'material-uvScale',
    ]);
    expect(shown('color').textContent).toContain('wood.png');
    expect(shown('normal').textContent).toContain('None');
    expect(shown('mask').getAttribute('data-tip')).toBe('Where it glows.');
    expect(shown('old').textContent).toBe('bump.png');
    act(() => el('material-texture-old-menu').click());
    act(() => el('material-texture-reset').click());
    await settle();
    expect(file().textures).toEqual({ color: 'wood.png' });
  });

  it('choose, choose another, None, undo: one step each; no empty `textures` stays', async () => {
    await choose('color', 'wood.png');
    await choose('mask', 'bump.png');
    expect(file().textures).toEqual({ color: 'wood.png', mask: 'bump.png' });
    await choose('color', '+none');
    expect(file().textures).toEqual({ mask: 'bump.png' });
    act(() => el('material-texture-mask-menu').click());
    act(() => el('material-texture-reset').click());
    await settle();
    expect(file()).not.toHaveProperty('textures');
    expect(fake.out.labels).toEqual([
      ...['Set color texture', 'Set mask texture'],
      ...['Remove color texture', 'Remove mask texture'],
    ]);
    await act(async () => void (await stepDocEdit(store, 'undo')));
    expect(shown('mask').textContent).toContain('bump.png');
  });

  it('an image that is gone, or is none, is marked; the values stay as they are', async () => {
    await put({ color: 'gone.png', normal: 'bump.png' });
    expect(shown('color').textContent).toContain('gone.png (missing)');
    expect(shown('color').getAttribute('aria-invalid')).toBe('true');
    expect(shown('color').getAttribute('data-tip')).toBe('textures/gone.png does not exist');
    expect(shown('normal').getAttribute('aria-invalid')).toBeNull();
    fake.out.problems = ['materials/wash.material.json: textures.normal: bump.png is no image'];
    await put({ normal: 'bump.png' });
    expect(shown('normal').getAttribute('data-tip')).toBe('bump.png is no image');
    images = null; // not known: nothing is called missing
    await put({ color: 'gone.png' });
    render();
    expect(shown('color').getAttribute('aria-invalid')).toBeNull();
  });

  it('UV Scale: two numbers of the file, live while they move', async () => {
    fire('material-uvScale-v', new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    await settle();
    const [u, v] = file().values!['uvScale'] as number[];
    expect([u, v! > 1]).toEqual([1, true]);
    expect(fake.out.sent.at(-1)).toEqual({ id: 'material.wash.uvScale', value: [u, v] });
    fake.out.held = ['material.wash.uvScale'];
    tick();
    expect(el('material-driven').textContent).toBe('UV Scale');
  });

  it('a texture dragged from the Project panel onto a row', async () => {
    const dt = {
      types: [PROJECT_ITEM_MIME],
      setData: () => {},
      dropEffect: 'none',
    } as unknown as DataTransfer;
    startProjectDrag(
      { dataTransfer: dt, preventDefault: () => {} },
      {
        kind: 'texture',
        path: 'textures/bump.png',
      },
    );
    const field = 'material-texture-normal-field';
    for (const type of ['dragover', 'drop'])
      fire(field, Object.assign(new Event(type, { bubbles: true }), { dataTransfer: dt }));
    await settle();
    expect(file().textures).toEqual({ normal: 'bump.png' });
  });
});
