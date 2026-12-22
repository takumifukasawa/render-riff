import { describe, expect, it } from 'vitest';
import type { Scene } from '@render-riff/scene';
import { buildStackModel, type StackDoc, type StackModuleInfo } from './model';
import {
  addChoices,
  effectOfSelection,
  effectOptions,
  effectUsers,
  headerMenuItems,
  placeErrors,
  replaceChoices,
  rowHasMenu,
  rowMenuItems,
  shownOverrides,
  overridingValue,
  throttleTarget,
} from './panel-model';
import { createVfxEffectList, connectVfxEffectList, refreshVfxEffectList } from './effect-list';
import type { VfxCallRequest } from '../host/protocol';

const mod = (
  module: string,
  stage: StackModuleInfo['stage'],
  extra: Partial<StackModuleInfo> = {},
) => ({ module, stage, doc: '', reads: [], writes: [], params: [], ...extra }) as StackModuleInfo;

const MODULES: StackModuleInfo[] = [
  mod('PointEmitter', 'emitter'),
  mod('BurstEmitter', 'emitter'),
  mod('SpherePosition', 'initialize', { positionSource: true }),
  mod('PositionFromDepth', 'initialize', { positionSource: true }),
  mod('ColorFromCapture', 'initialize'),
  mod('Drag', 'update'),
  mod('AgeAndKill', 'update', { kills: true }),
  mod('Points', 'render'),
];

const DOC: StackDoc = {
  emitter: [{ id: 'emit', module: 'PointEmitter' }],
  initialize: [
    { id: 'pos', module: 'SpherePosition' },
    { id: 'color', module: 'ColorFromCapture' },
  ],
  update: [
    { id: 'drag', module: 'Drag' },
    { id: 'kill', module: 'AgeAndKill' },
  ],
  render: [{ id: 'points', module: 'Points' }],
};

const particles = (id: string, name: string, lane: string) => ({
  id,
  name,
  parent: null,
  transform: {},
  components: [{ id: 'p', type: 'particles', data: { lane } }],
});

const SCENE = {
  version: 1,
  entities: [
    particles('a', 'Cloud', 'pointcloud'),
    { id: 'cam', name: 'Camera', parent: null, transform: {}, components: [] },
    particles('b', 'Dust', 'pointcloud'),
    particles('c', 'Sparks', 'sparks'),
  ],
} as unknown as Scene;

describe('header', () => {
  it('lists project effects, then built-ins with "(built-in)"', () => {
    const opts = effectOptions(
      [
        { name: 'pointcloud', status: 'ok', lanes: [] },
        { name: 'broken', status: 'bad', lanes: [], problems: ['x'] },
        { name: 'sparks', status: 'builtin', lanes: [] },
      ],
      'pointcloud',
    );
    expect(opts.map((o) => o.label)).toEqual(['pointcloud', 'broken (bad)', 'sparks (built-in)']);
  });
  it('keeps the shown effect choosable before the list has it', () => {
    expect(effectOptions([], 'fresh')).toEqual([{ value: 'fresh', label: 'fresh' }]);
  });
  it('counts the entities sharing the effect from the scene', () => {
    expect(effectUsers(SCENE, 'pointcloud')).toEqual([
      { id: 'a', name: 'Cloud' },
      { id: 'b', name: 'Dust' },
    ]);
    expect(effectUsers(SCENE, null)).toEqual([]);
    expect(effectUsers(null, 'pointcloud')).toEqual([]);
  });
  it('follows a single selected particles entity', () => {
    expect(effectOfSelection(SCENE, [{ kind: 'entity', id: 'c' }])).toBe('sparks');
    expect(effectOfSelection(SCENE, [{ kind: 'entity', id: 'cam' }])).toBeNull();
    expect(
      effectOfSelection(SCENE, [
        { kind: 'entity', id: 'a' },
        { kind: 'entity', id: 'c' },
      ]),
    ).toBeNull();
  });
  it('the free-particles lane is the effect freeParticles', () => {
    const scene = {
      ...SCENE,
      entities: [particles('particles', 'Particles', 'free-particles')],
    } as unknown as Scene;
    expect(effectOfSelection(scene, [{ kind: 'entity', id: 'particles' }])).toBe('freeParticles');
    expect(effectUsers(scene, 'freeParticles')).toEqual([{ id: 'particles', name: 'Particles' }]);
  });
  it('Throttle drives the selected user, else the only user', () => {
    const a = { id: 'a', name: 'Cloud' };
    const b = { id: 'b', name: 'Dust' };
    const sel = (id: string) => [{ kind: 'entity', id }];
    expect(throttleTarget('fx', [a, b], sel('b'))).toEqual({ lane: 'b' });
    expect(throttleTarget('fx', [a], sel('cam'))).toEqual({ lane: 'a' });
    expect(throttleTarget('fx', [a, b], sel('cam'))).toHaveProperty('why');
    expect(throttleTarget('fx', [], [])).toHaveProperty('why');
    expect(throttleTarget(null, [], [])).toHaveProperty('why');
    // FU3: the free particles are lanes of their entities like any other effect
    expect(throttleTarget('freeParticles', [a], [])).toEqual({ lane: 'a' });
    expect(throttleTarget('freeParticles', [a, b], sel('b'))).toEqual({ lane: 'b' });
    expect(throttleTarget('freeParticles', [a, b], [])).toHaveProperty('why');
  });
  it('Throttle: an entity that is switched off is named as the reason', () => {
    const scene = {
      ...SCENE,
      entities: [
        {
          ...particles('a', 'Cloud', 'fx'),
          components: [{ id: 'c', type: 'particles', data: { lane: 'fx', enabled: false } }],
        },
      ],
    } as unknown as Scene;
    const users = effectUsers(scene, 'fx');
    expect(users).toEqual([{ id: 'a', name: 'Cloud', off: true }]);
    expect(throttleTarget('fx', users, [])).toEqual({ lane: 'a', off: true });
  });
  it('the selected entity own values of the shown effect (U6)', () => {
    const scene = {
      ...SCENE,
      entities: [
        {
          ...particles('a', 'Cloud', 'free-particles'),
          components: [
            {
              id: 'c',
              type: 'particles',
              data: { lane: 'free-particles', params: { out: { slowR: 0.5, blend: 'x' } } },
            },
          ],
        },
      ],
    } as unknown as Scene;
    const sel = [{ kind: 'entity', id: 'a' }];
    const own = shownOverrides(scene, sel, 'freeParticles');
    expect(own?.name).toBe('Cloud');
    expect(shownOverrides(scene, sel, 'sparks')).toBeNull();
    expect(shownOverrides(scene, [], 'freeParticles')).toBeNull();
    const param = (patch: object) =>
      ({
        name: 'slowR',
        type: 'float',
        doc: '',
        codegen: false,
        default: 1,
        mode: 'value',
        value: 1,
        explicit: true,
        canBind: false,
        ...patch,
      }) as never;
    expect(overridingValue(own, 'out', param({}))).toBe(0.5);
    expect(overridingValue(own, 'out', param({ name: 'slowG' }))).toBeNull();
    expect(overridingValue(null, 'out', param({}))).toBeNull();
    // what the lane drops does not win: a bound param, another type, out of range
    expect(overridingValue(own, 'out', param({ mode: 'bind' }))).toBeNull();
    expect(overridingValue(own, 'out', param({ name: 'blend' }))).toBeNull();
    expect(overridingValue(own, 'out', param({ min: 0.6 }))).toBeNull();
  });
  it('⋯ menu: Undo / Redo carry the step label; Duplicate needs a valid file (G3-6)', () => {
    const items = headerMenuItems({
      canUndo: true,
      canRedo: false,
      undoLabel: 'Remove drag',
      status: 'bad',
    });
    expect(items.find((i) => i.id === 'undo')).toMatchObject({
      label: 'Undo Remove drag',
      enabled: true,
    });
    expect(items.find((i) => i.id === 'redo')).toMatchObject({ label: 'Redo', enabled: false });
    expect(items.find((i) => i.id === 'duplicate')?.enabled).toBe(false);
    expect(items.find((i) => i.id === 'open-file')?.enabled).toBe(true);
    const ok = headerMenuItems({ canUndo: false, canRedo: false, status: 'ok' });
    expect(ok.find((i) => i.id === 'duplicate')?.enabled).toBe(true);
    expect(headerMenuItems(null).find((i) => i.id === 'open-file')?.enabled).toBe(false);
  });
});

describe('module choices', () => {
  const model = buildStackModel(DOC, MODULES);
  const row = (stage: string, id: string) =>
    model.stages.find((s) => s.stage === stage)!.rows.find((r) => r.id === id)!;
  it('[+] offers the stage modules except position sources', () => {
    expect(addChoices(MODULES, 'initialize')).toEqual(['ColorFromCapture']);
    expect(addChoices(MODULES, 'update')).toEqual(['Drag', 'AgeAndKill']);
  });
  it('G3-6: [+] also offers the custom module files, each once, after the built-ins', () => {
    const own = [...MODULES, mod('lift.glsl', 'update')];
    expect(addChoices(own, 'initialize', ['b.glsl', 'lift.glsl', 'x.vfx.json'])).toEqual([
      'ColorFromCapture',
      'b.glsl',
      'lift.glsl',
    ]);
  });
  it('single rows swap within their kind', () => {
    expect(replaceChoices(MODULES, row('emitter', 'emit')).map((o) => o.value)).toEqual([
      'PointEmitter',
      'BurstEmitter',
    ]);
    expect(replaceChoices(MODULES, row('initialize', 'pos')).map((o) => o.value)).toEqual([
      'SpherePosition',
      'PositionFromDepth',
    ]);
  });
  it('row menus follow the row rules (kills: reorder only; single: none)', () => {
    const kill = rowMenuItems(row('update', 'kill'));
    expect(kill.filter((i) => i.enabled).map((i) => i.id)).toEqual(['moveUp']);
    expect(rowHasMenu(row('emitter', 'emit'))).toBe(false);
    expect(rowHasMenu(row('initialize', 'pos'))).toBe(false);
    expect(
      rowMenuItems(row('update', 'drag'))
        .filter((i) => i.enabled)
        .map((i) => i.id),
    ).toEqual(['moveDown', 'duplicate', 'remove']);
  });
});

describe('errors', () => {
  it('reads only the four stages of a document that carries other keys (capacity, ...)', () => {
    const withKeys = { capacity: 1000, trails: { length: 4 }, ...DOC } as unknown as StackDoc;
    expect(placeErrors(['update.drag: broken'], withKeys).byStage.get('update')).toBe(1);
  });
  it('places module errors on rows and counts them per stage; the rest is general', () => {
    const p = placeErrors(
      ['update.drag.params.k: must be >= 0', 'update.drag: broken', 'lane x: rebuild failed'],
      DOC,
    );
    expect(p.byModule.get('drag')).toEqual(['must be >= 0', 'broken']);
    expect(p.byStage.get('update')).toBe(1);
    expect(p.general).toEqual(['lane x: rebuild failed']);
  });
});

describe('effect list', () => {
  it('asks vfx.list only while shown and linked, and again on vfx.changed', async () => {
    const calls: VfxCallRequest[] = [];
    const l = createVfxEffectList({
      call: async (req) => {
        calls.push(req);
        return {
          ok: true,
          result: { snapshot: 1, effects: [{ name: 'fx', status: 'ok', lanes: [] }] },
        };
      },
    });
    let shown = false;
    const shownCbs = new Set<() => void>();
    let link: (up: boolean) => void = () => {};
    let changed: ((e: { name: string; rev: number }) => void) | null = null;
    const off = connectVfxEffectList(l, {
      isShown: () => shown,
      subscribeShown: (cb) => (shownCbs.add(cb), () => void shownCbs.delete(cb)),
      subscribeLink: (cb) => ((link = cb), () => {}),
      subscribeChanged: (cb) => ((changed = cb), () => void (changed = null)),
    });
    link(true);
    await refreshVfxEffectList(l);
    expect(calls).toHaveLength(0);
    expect(changed).toBeNull();
    shown = true;
    for (const cb of shownCbs) cb();
    await Promise.resolve();
    expect(calls.map((c) => c.method)).toEqual(['list']);
    await Promise.resolve();
    expect(l.effects.map((e) => e.name)).toEqual(['fx']);
    changed!({ name: 'other', rev: 2 });
    expect(calls).toHaveLength(2);
    shown = false;
    for (const cb of shownCbs) cb();
    expect(changed).toBeNull();
    off();
  });
});
