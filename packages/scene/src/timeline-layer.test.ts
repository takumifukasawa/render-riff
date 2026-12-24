/**
 * TL06 (decision 0028 §5 / §7, plan A1-2): the timeline layer on top of the script patch:
 * composition order, untouched tuple channels from below, ease weights, script writes to held
 * fields (kept in the patch, one warning per type), activation, clearing, driven-field export.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  applyTimelineOutput,
  bindTimelineLayer,
  clearTimelineLayer,
  clearTimelineStack,
  createModuleRegistry,
  createOverrides,
  createScriptRunner,
  createTimelineLayer,
  createTimelineStack,
  defineComponent,
  defineModule,
  effective,
  effectiveScriptRunner,
  effectiveTimeline,
  effectiveTimelineStack,
  execScriptRunner,
  registerModule,
  resetScriptWarn,
  restartScriptRunner,
  setPlayingScriptRunner,
  setScriptWarnSink,
  setTimelineEvaluatorScriptRunner,
  setTimelineStackLayers,
  timelineDrivenFields,
  timelineHolds,
  timelineStackActivation,
  timelineStackDrivenFields,
  timelineStackDrives,
  timelineStackEntity,
  timelineStackHolds,
  timelineStackRevision,
  writeOverride,
  type ComponentSelf,
  type Entity,
  type RunnerFrame,
  type Scene,
  type TimelineLayer,
  type TimelineLayerOutput,
  type TimelineLayerSource,
} from './index';
import { registerTestComponentTypes, rot, testEntity } from './test-builders';

registerTestComponentTypes('nested');

const ent = (id: string, components: Entity['components'] = []): Entity =>
  testEntity({
    id,
    name: id,
    parent: null,
    transform: { t: [1, 2, 3], r: rot(), s: [1, 1, 1] },
    role: 'empty',
    data: {},
    components,
  });
const scene = (...entities: Entity[]): Scene => ({ version: 8, entities });
const frame = (): RunnerFrame => ({ time: 0, dt: 1 / 60, steps: 0, fixedDt: 1 / 120 });
const byId = (s: Scene, id: string): Entity => s.entities.find((e) => e.id === id)!;

/** A hand-made bound timeline + output (the shape `@render-riff/timeline` produces). */
function fakeTimeline(
  fields: { entity: string; field: string; size?: number; tuple?: boolean; target?: 'param' }[],
  activations: string[] = [],
) {
  const source: TimelineLayerSource = {
    fields: fields.map((f) => ({
      target: f.target ?? 'entity',
      entity: f.entity,
      field: f.field,
      path: f.field.split('.'),
      tuple: f.tuple ?? true,
      size: f.size ?? 3,
    })),
    activations: activations.map((entity) => ({ entity })),
  };
  const out = {
    fields: source.fields.map((f) => ({
      numbers: new Float64Array(f.size),
      weights: new Float64Array(f.size).fill(1),
      written: new Uint8Array(f.size),
      values: new Array<string | boolean | null>(f.size).fill(null),
    })),
    activations: activations.map(() => ({ enabled: false })),
    changedFields: new Int32Array(fields.length),
    changedFieldCount: 0,
    changedActivations: new Int32Array(activations.length),
    changedActivationCount: 0,
  };
  /** Sets channels of field `i` (undefined = not written) and marks it changed. */
  const set = (i: number, chans: (number | string | boolean | undefined)[], w = 1) => {
    const f = out.fields[i]!;
    f.written.fill(0);
    chans.forEach((v, c) => {
      if (v === undefined) return;
      f.written[c] = 1;
      f.weights[c] = w;
      if (typeof v === 'number') {
        f.numbers[c] = v;
        f.values[c] = null;
      } else f.values[c] = v;
    });
    out.changedFields[out.changedFieldCount++] = i;
  };
  const activate = (i: number, enabled: boolean) => {
    out.activations[i]!.enabled = enabled;
    out.changedActivations[out.changedActivationCount++] = i;
  };
  /** Apply to `layer` and reset the changed lists (as the next evaluation would). */
  const apply = (layer: TimelineLayer): boolean => {
    const r = applyTimelineOutput(layer, out as TimelineLayerOutput);
    out.changedFieldCount = 0;
    out.changedActivationCount = 0;
    return r;
  };
  return { source, out, set, activate, apply };
}

afterEach(() => {
  setScriptWarnSink(null);
  resetScriptWarn();
});

describe('timeline layer: composition (A1-2)', () => {
  it('order authored -> script patch -> timeline; untouched tuple channels come from below', () => {
    const s = scene(ent('a'));
    const o = createOverrides();
    writeOverride(o, 'script', byId(s, 'a'), ['transform', 't'], [10, 20, 30]);
    const layer = createTimelineLayer();
    const tl = fakeTimeline([{ entity: 'a', field: 'transform.t' }]);
    bindTimelineLayer(layer, tl.source);
    tl.set(0, [100, undefined, undefined]); // only x
    tl.apply(layer);
    const out = effectiveTimeline(effective(s, o.patch), layer);
    expect(byId(out, 'a').transform.t).toEqual([100, 20, 30]);
    // without the patch the untouched channels are the authored ones
    expect(byId(effectiveTimeline(s, layer), 'a').transform.t).toEqual([100, 2, 3]);
    // the authored scene is not touched
    expect(byId(s, 'a').transform.t).toEqual([1, 2, 3]);
  });

  it('a number channel composes base + (v - base) * w over the value below', () => {
    const s = scene(ent('a'));
    const layer = createTimelineLayer();
    const tl = fakeTimeline([{ entity: 'a', field: 'transform.t' }]);
    bindTimelineLayer(layer, tl.source);
    tl.set(0, [11, undefined, 6], 0.5);
    tl.apply(layer);
    expect(byId(effectiveTimeline(s, layer), 'a').transform.t).toEqual([6, 2, 4.5]);
  });

  it('component data: nested scalar, tuple channel, non-number value', () => {
    const c = {
      id: 'n1',
      type: 'nested',
      data: { cfg: { size: 1, color: [0.1, 0.2, 0.3] }, mode: 'a' },
    };
    const s = scene(ent('a', [c]));
    const layer = createTimelineLayer();
    const tl = fakeTimeline([
      { entity: 'a', field: 'components.n1.data.cfg.size', size: 1, tuple: false },
      { entity: 'a', field: 'components.n1.data.cfg.color', size: 3 },
      { entity: 'a', field: 'components.n1.data.mode', size: 1, tuple: false },
    ]);
    bindTimelineLayer(layer, tl.source);
    tl.set(0, [5]);
    tl.set(1, [undefined, 0.9, undefined]);
    tl.set(2, ['b']);
    tl.apply(layer);
    const data = byId(effectiveTimeline(s, layer), 'a').components.find((x) => x.id === 'n1')!.data;
    expect(data).toEqual({ cfg: { size: 5, color: [0.1, 0.9, 0.3] }, mode: 'b' });
    expect(c.data.cfg.size).toBe(1);
  });

  it('M1c: a mesh value that is not stored composes over the material value; clear returns it', () => {
    const bare = { id: 'm1', type: 'mesh', data: { kind: 'cube' } };
    const stored = {
      id: 'm1',
      type: 'mesh',
      data: { kind: 'cube', color: [0, 0.1, 0.2], params: { roughness: 1, emissive: [4, 5, 6] } },
    };
    const s = scene(ent('a', [bare]), ent('b', [stored]));
    const layer = createTimelineLayer();
    const of = (entity: string) => [
      { entity, field: 'components.m1.data.color', size: 3 },
      { entity, field: 'components.m1.data.params.emissive', size: 3 },
      { entity, field: 'components.m1.data.params.roughness', size: 1, tuple: false },
    ];
    const tl = fakeTimeline([...of('a'), ...of('b')]);
    bindTimelineLayer(layer, tl.source);
    for (const at of [0, 3]) {
      tl.set(at, [undefined, 1, undefined]);
      tl.set(at + 1, [2, undefined, undefined]);
      tl.set(at + 2, [0], 0.5);
    }
    tl.apply(layer);
    const data = (id: string) =>
      byId(effectiveTimeline(s, layer), id).components.find((c) => c.id === 'm1')!.data;
    expect(data('a')).toEqual({
      kind: 'cube',
      color: [0.8, 1, 0.8],
      params: { emissive: [2, 0, 0], roughness: 0.25 },
    });
    expect(data('b')).toEqual({
      kind: 'cube',
      color: [0, 1, 0.2],
      params: { emissive: [2, 5, 6], roughness: 0.5 },
    });
    expect(bare.data).toEqual({ kind: 'cube' });
    clearTimelineLayer(layer);
    expect(effectiveTimeline(s, layer)).toBe(s);
  });

  it('a non-number field switches to the clip value while w > 0 (A2-5, entity side)', () => {
    const s = scene(
      ent('a', [{ id: 'n1', type: 'nested', data: { mode: 'a', cfg: { size: 10 } } }]),
    );
    const layer = createTimelineLayer();
    const tl = fakeTimeline([
      { entity: 'a', field: 'components.n1.data.mode', size: 1, tuple: false },
      { entity: 'a', field: 'components.n1.data.cfg.size', size: 1, tuple: false },
    ]);
    bindTimelineLayer(layer, tl.source);
    tl.set(0, ['b'], 0.01); // a tiny weight already shows the new value
    tl.set(1, [20], 0.25); // a number blends from the value below
    tl.apply(layer);
    const data = byId(effectiveTimeline(s, layer), 'a').components.find((x) => x.id === 'n1')!.data;
    expect(data).toEqual({ mode: 'b', cfg: { size: 12.5 } });
    tl.set(0, []); // w = 0: not written, the value below shows
    tl.apply(layer);
    expect(
      byId(effectiveTimeline(s, layer), 'a').components.find((x) => x.id === 'n1')!.data['mode'],
    ).toBe('a');
  });

  it('param slots are not entity fields (A2 param port): skipped', () => {
    const layer = createTimelineLayer();
    const tl = fakeTimeline([
      { entity: '', field: 'speed', size: 1, tuple: false, target: 'param' },
    ]);
    bindTimelineLayer(layer, tl.source);
    tl.set(0, [3]);
    tl.apply(layer);
    expect(layer.held.size).toBe(0);
  });

  it('a frame with nothing changed leaves the layer (and its revision) alone', () => {
    const layer = createTimelineLayer();
    const tl = fakeTimeline([{ entity: 'a', field: 'transform.t' }]);
    bindTimelineLayer(layer, tl.source);
    tl.set(0, [1, 1, 1]);
    expect(tl.apply(layer)).toBe(true);
    const rev = layer.revision;
    expect(tl.apply(layer)).toBe(false);
    expect(layer.revision).toBe(rev);
  });

  it('held set, clear (Stop / wrap stop) and the driven-field export', () => {
    const s = scene(ent('a', [{ id: 'n1', type: 'nested', data: {} }]), ent('b'));
    const layer = createTimelineLayer();
    const tl = fakeTimeline(
      [
        { entity: 'b', field: 'transform.s' },
        { entity: 'b', field: 'transform.t' },
      ],
      ['a'],
    );
    bindTimelineLayer(layer, tl.source);
    tl.set(0, [2, undefined, undefined]);
    tl.activate(0, true);
    tl.apply(layer);
    expect(timelineHolds(layer, 'b', 'transform.s')).toBe(true);
    expect(timelineHolds(layer, 'b', 'transform.t')).toBe(false);
    expect(timelineHolds(layer, 'a', 'components.n1.data.enabled')).toBe(true);
    expect(timelineDrivenFields(layer, s)).toEqual([
      {
        id: 'a',
        fields: byId(s, 'a')
          .components.map((c) => `components.${c.id}.data.enabled`)
          .sort(),
      },
      { id: 'b', fields: ['transform.s'] },
    ]);
    clearTimelineLayer(layer);
    expect(timelineDrivenFields(layer, s)).toEqual([]);
    expect(effectiveTimeline(s, layer)).toBe(s);
  });
});

describe('timeline stack: several directors, one layer each (TL17, A2-4)', () => {
  it('layers compose in order: the later on top (blends over the earlier), untouched channels from below', () => {
    const s = scene(ent('a'), ent('b'));
    const l1 = createTimelineLayer();
    const l2 = createTimelineLayer();
    const t1 = fakeTimeline([{ entity: 'a', field: 'transform.t' }]);
    const t2 = fakeTimeline([
      { entity: 'a', field: 'transform.t' },
      { entity: 'b', field: 'transform.s' },
    ]);
    bindTimelineLayer(l1, t1.source);
    bindTimelineLayer(l2, t2.source);
    t1.set(0, [100, 200, undefined]);
    t1.apply(l1);
    t2.set(0, [10, undefined, undefined]); // the later wins on x
    t2.set(1, [5, undefined, undefined]);
    t2.apply(l2);
    const stack = createTimelineStack();
    setTimelineStackLayers(stack, [l1, l2]);
    const out = effectiveTimelineStack(s, stack);
    expect(byId(out, 'a').transform.t).toEqual([10, 200, 3]);
    expect(byId(out, 'b').transform.s).toEqual([5, 1, 1]);
    expect(timelineStackEntity(byId(s, 'a'), stack).transform.t).toEqual([10, 200, 3]);
    // a weight on the later layer blends over the earlier layer's value
    t2.set(0, [0, undefined, undefined], 0.5);
    t2.apply(l2);
    expect(byId(effectiveTimelineStack(s, stack), 'a').transform.t).toEqual([50, 200, 3]);
    // the reverse order: the other director on top
    setTimelineStackLayers(stack, [l2, l1]);
    expect(byId(effectiveTimelineStack(s, stack), 'a').transform.t).toEqual([100, 200, 3]);
  });

  it('holds / drives / activation / driven fields are the union (the later activation wins)', () => {
    const s = scene(ent('a', [{ id: 'n1', type: 'nested', data: {} }]), ent('b'), ent('c'));
    const l1 = createTimelineLayer();
    const l2 = createTimelineLayer();
    const t1 = fakeTimeline([{ entity: 'b', field: 'transform.s' }], ['a']);
    const t2 = fakeTimeline([{ entity: 'c', field: 'transform.t' }], ['a']);
    bindTimelineLayer(l1, t1.source);
    bindTimelineLayer(l2, t2.source);
    t1.set(0, [2, undefined, undefined]);
    t1.activate(0, true);
    t1.apply(l1);
    t2.set(0, [3, undefined, undefined]);
    t2.activate(0, false);
    t2.apply(l2);
    const stack = createTimelineStack();
    setTimelineStackLayers(stack, [l1, l2]);
    expect(timelineStackHolds(stack, 'b', 'transform.s')).toBe(true);
    expect(timelineStackHolds(stack, 'c', 'transform.t')).toBe(true);
    expect(timelineStackHolds(stack, 'c', 'transform.s')).toBe(false);
    expect(timelineStackDrives(stack, 'a')).toBe(true);
    expect(timelineStackDrives(stack, 'b')).toBe(true);
    expect(timelineStackDrives(stack, 'x')).toBe(false);
    expect(timelineStackActivation(stack, 'a')).toBe(false);
    expect(timelineStackDrivenFields(stack, s)).toEqual([
      { id: 'a', fields: ['components.n1.data.enabled'] },
      { id: 'b', fields: ['transform.s'] },
      { id: 'c', fields: ['transform.t'] },
    ]);
    clearTimelineStack(stack);
    expect(timelineStackDrivenFields(stack, s)).toEqual([]);
    expect(effectiveTimelineStack(s, stack)).toBe(s);
  });

  it('the revision only grows: a layer change, a layer dropped or added', () => {
    const l1 = createTimelineLayer();
    const l2 = createTimelineLayer();
    const t1 = fakeTimeline([{ entity: 'a', field: 'transform.t' }]);
    bindTimelineLayer(l1, t1.source);
    const stack = createTimelineStack();
    setTimelineStackLayers(stack, [l1, l2]);
    const seen = [timelineStackRevision(stack)];
    t1.set(0, [1, 1, 1]);
    t1.apply(l1);
    seen.push(timelineStackRevision(stack));
    setTimelineStackLayers(stack, [l2]); // the director with the changes goes
    seen.push(timelineStackRevision(stack));
    setTimelineStackLayers(stack, [l2]); // the same layers: unchanged
    seen.push(timelineStackRevision(stack));
    setTimelineStackLayers(stack, [l2, l1]);
    seen.push(timelineStackRevision(stack));
    expect(seen[1]!).toBeGreaterThan(seen[0]!);
    expect(seen[2]!).toBeGreaterThan(seen[1]!);
    expect(seen[3]!).toBe(seen[2]!);
    expect(seen[4]!).toBeGreaterThan(seen[3]!);
  });

  it('a new stack holds one default layer (a lone timeline layer works as before)', () => {
    const stack = createTimelineStack();
    expect(stack.layers).toHaveLength(1);
    const s = scene(ent('a'));
    const t1 = fakeTimeline([{ entity: 'a', field: 'transform.t' }]);
    bindTimelineLayer(stack.layers[0]!, t1.source);
    t1.set(0, [9, undefined, undefined]);
    t1.apply(stack.layers[0]!);
    expect(byId(effectiveTimelineStack(s, stack), 'a').transform.t).toEqual([9, 2, 3]);
  });
});

// ---- with the script runner -------------------------------------------------------------------

function runnerSetup() {
  const log: string[] = [];
  const Mover = defineComponent({
    id: 'mover',
    update: (self: ComponentSelf) => {
      self.entity.transform.t = [7, 8, 9];
    },
  });
  const Other = defineComponent({
    id: 'other',
    update: (self: ComponentSelf) => {
      self.entity.transform.t = [7, 8, 9];
    },
  });
  const Probe = defineComponent({
    id: 'probe',
    onEnable: (self: ComponentSelf) => void log.push(`onEnable:${self.entity.id}`),
    onDisable: (self: ComponentSelf) => void log.push(`onDisable:${self.entity.id}`),
  });
  const reg = createModuleRegistry();
  registerModule(reg, defineModule({ name: 'project', components: [Mover, Other, Probe] }));
  const runner = createScriptRunner({ registry: reg });
  const warnings: string[] = [];
  setScriptWarnSink((m) => warnings.push(m));
  return { runner, log, warnings };
}

describe('timeline layer in the script runner (A1-2)', () => {
  it('a script write to a held field stays in the patch and shows again outside the clip; one warning per type', () => {
    const { runner, warnings } = runnerSetup();
    const s = scene(
      ent('a', [{ id: 'm1', type: 'mover', data: {} }]),
      ent('b', [{ id: 'm2', type: 'mover', data: {} }]),
      ent('c', [{ id: 'o1', type: 'other', data: {} }]),
    );
    const tl = fakeTimeline([
      { entity: 'a', field: 'transform.t' },
      { entity: 'b', field: 'transform.t' },
      { entity: 'c', field: 'transform.t' },
    ]);
    bindTimelineLayer(runner.timelineLayer, tl.source);
    // inside the clip: x and y written on every entity
    let inClip = true;
    setTimelineEvaluatorScriptRunner(runner, () => {
      for (let i = 0; i < 3; i++) tl.set(i, inClip ? [100, 200, undefined] : []);
      tl.apply(runner.timelineLayer);
      return null;
    });
    setPlayingScriptRunner(runner, true);
    execScriptRunner(runner, s, frame());
    execScriptRunner(runner, s, frame());
    // the script's write is kept in the patch...
    expect(runner.overrides.patch['a']?.transform?.t).toEqual([7, 8, 9]);
    // ...hidden by the timeline on the channels it writes, visible on the others
    expect(byId(effectiveScriptRunner(runner, s), 'a').transform.t).toEqual([100, 200, 9]);
    // one warning per component type (mover twice, other once), not per frame / entity
    expect(warnings.filter((w) => w.includes('timeline'))).toHaveLength(2);
    expect(warnings[0]).toMatch(
      /mover.*transform\.t.*timeline overrides it; put the script on a child entity/,
    );
    // outside the clip the script's value shows again
    inClip = false;
    execScriptRunner(runner, s, frame());
    expect(byId(effectiveScriptRunner(runner, s), 'a').transform.t).toEqual([7, 8, 9]);
    expect(runner.timelineLayer.held.size).toBe(0);
  });

  it('ctx.scene and entity views read the timeline value', () => {
    // RF1: ctx.scene carries this frame's timeline values from onTimeline on (the first
    // evaluating frame too), not the previous frame's
    const seen: { hook: string; scene: unknown; view: unknown }[] = [];
    const Reader = defineComponent({
      id: 'reader',
      onTimeline: (_s, _t, ctx) =>
        void seen.push({
          hook: 'onTimeline',
          scene: ctx.scene.entities[0]!.transform.t,
          view: ctx.findEntity('a')!.transform.t,
        }),
      update: (_s, ctx) =>
        void seen.push({
          hook: 'update',
          scene: ctx.scene.entities[0]!.transform.t,
          view: ctx.findEntity('a')!.transform.t,
        }),
    });
    const reg = createModuleRegistry();
    registerModule(reg, defineModule({ name: 'project', components: [Reader] }));
    const runner = createScriptRunner({ registry: reg });
    const s = scene(ent('a', [{ id: 'r', type: 'reader', data: {} }]));
    const tl = fakeTimeline([{ entity: 'a', field: 'transform.t' }]);
    bindTimelineLayer(runner.timelineLayer, tl.source);
    let v = 5;
    setTimelineEvaluatorScriptRunner(runner, () => {
      tl.set(0, [v, v, v]);
      tl.apply(runner.timelineLayer);
      return { clock: { time: 0, frame: 0, tick: 0, dt: 0, playing: true } };
    });
    setPlayingScriptRunner(runner, true);
    execScriptRunner(runner, s, frame());
    v = 6;
    execScriptRunner(runner, s, frame());
    expect(seen).toEqual([
      { hook: 'onTimeline', scene: [5, 5, 5], view: [5, 5, 5] },
      { hook: 'update', scene: [5, 5, 5], view: [5, 5, 5] },
      { hook: 'onTimeline', scene: [6, 6, 6], view: [6, 6, 6] },
      { hook: 'update', scene: [6, 6, 6], view: [6, 6, 6] },
    ]);
  });

  it('Stop clears the layer', () => {
    const { runner } = runnerSetup();
    const s = scene(ent('a'));
    const tl = fakeTimeline([{ entity: 'a', field: 'transform.t' }]);
    bindTimelineLayer(runner.timelineLayer, tl.source);
    setPlayingScriptRunner(runner, true);
    tl.set(0, [5, 5, 5]);
    tl.apply(runner.timelineLayer);
    expect(byId(effectiveScriptRunner(runner, s), 'a').transform.t).toEqual([5, 5, 5]);
    setPlayingScriptRunner(runner, false);
    expect(effectiveScriptRunner(runner, s)).toBe(s);
  });

  it('activation goes through the same port: every component enabled, script instances get onDisable / onEnable', () => {
    const { runner, log } = runnerSetup();
    const s = scene(
      ent('a', [
        { id: 'p1', type: 'probe', data: { enabled: false } },
        { id: 'n1', type: 'nested', data: {} },
      ]),
    );
    const tl = fakeTimeline([], ['a']);
    bindTimelineLayer(runner.timelineLayer, tl.source);
    setPlayingScriptRunner(runner, true);
    execScriptRunner(runner, s, frame());
    expect(log).toEqual([]); // authored enabled: false
    tl.activate(0, true); // inside a clip: true over the authored false
    tl.apply(runner.timelineLayer);
    const comps = byId(effectiveScriptRunner(runner, s), 'a').components;
    expect(comps.every((c) => c.data['enabled'] === true)).toBe(true);
    execScriptRunner(runner, s, frame());
    expect(log).toEqual(['onEnable:a']);
    tl.activate(0, false); // outside
    tl.apply(runner.timelineLayer);
    execScriptRunner(runner, s, frame());
    expect(log).toEqual(['onEnable:a', 'onDisable:a']);
    expect(
      byId(effectiveScriptRunner(runner, s), 'a').components.every(
        (c) => c.data['enabled'] === false,
      ),
    ).toBe(true);
  });

  it('TL20: activation changes reach the script instances in the same frame, before onTimeline / update', () => {
    const log: string[] = [];
    const Probe = defineComponent({
      id: 'probe',
      onEnable: () => void log.push('onEnable'),
      onDisable: () => void log.push('onDisable'),
      start: () => void log.push('start'),
      onTimeline: () => void log.push('onTimeline'),
      update: () => void log.push('update'),
    });
    const reg = createModuleRegistry();
    registerModule(reg, defineModule({ name: 'project', components: [Probe] }));
    const runner = createScriptRunner({ registry: reg });
    const s = scene(ent('a', [{ id: 'p1', type: 'probe', data: {} }]));
    const tl = fakeTimeline([], ['a']);
    bindTimelineLayer(runner.timelineLayer, tl.source);
    let next: boolean | null = false;
    setTimelineEvaluatorScriptRunner(runner, () => {
      if (next !== null) {
        tl.activate(0, next);
        tl.apply(runner.timelineLayer);
      }
      return {
        clock: { time: 0, dt: 0, duration: 0, playing: true, speed: 1, loop: false },
      } as never;
    });
    setPlayingScriptRunner(runner, true);
    tl.activate(0, false); // the clip has not started: disabled from the very first frame
    tl.apply(runner.timelineLayer);
    next = false;
    execScriptRunner(runner, s, frame());
    expect(log).toEqual([]);
    log.length = 0;
    next = true;
    execScriptRunner(runner, s, frame());
    expect(log).toEqual(['onEnable', 'start', 'onTimeline', 'update']);
    log.length = 0;
    next = null; // nothing changes: no lifecycle work
    execScriptRunner(runner, s, frame());
    expect(log).toEqual(['onTimeline', 'update']);
    log.length = 0;
    next = false;
    execScriptRunner(runner, s, frame());
    expect(log).toEqual(['onDisable']);
    log.length = 0;
    next = true; // enabled again: onEnable, no second start
    execScriptRunner(runner, s, frame());
    expect(log).toEqual(['onEnable', 'onTimeline', 'update']);
  });

  it('TL20b: an entity the timeline starts disabled gets no lifecycle burst on the first Play frame (also after Restart); others keep the order', () => {
    const log: string[] = [];
    const mk = (id: string) =>
      defineComponent({
        id,
        onEnable: () => void log.push(`onEnable:${id}`),
        onDisable: () => void log.push(`onDisable:${id}`),
        start: () => void log.push(`start:${id}`),
        update: () => void log.push(`update:${id}`),
      });
    const reg = createModuleRegistry();
    registerModule(
      reg,
      defineModule({
        name: 'project',
        components: [mk('gated'), mk('plain')],
      }),
    );
    const runner = createScriptRunner({ registry: reg });
    const s = scene(
      ent('a', [{ id: 'g1', type: 'gated', data: {} }]),
      ent('b', [{ id: 'p1', type: 'plain', data: {} }]),
    );
    const tl = fakeTimeline([], ['a']);
    bindTimelineLayer(runner.timelineLayer, tl.source);
    let next = false;
    setTimelineEvaluatorScriptRunner(runner, () => {
      tl.activate(0, next);
      tl.apply(runner.timelineLayer);
      return {
        clock: { time: 0, dt: 0, duration: 0, playing: true, speed: 1, loop: false },
      } as never;
    });
    for (const round of ['play', 'restart']) {
      log.length = 0;
      next = false;
      if (round === 'play') setPlayingScriptRunner(runner, true);
      else restartScriptRunner(runner);
      log.length = 0; // (the teardown's own onDisable of the previous round)
      execScriptRunner(runner, s, frame());
      expect(log.filter((l) => l.endsWith(':a') || l.includes('gated'))).toEqual([]);
      expect(log.slice(0, 2)).toEqual(['onEnable:plain', 'start:plain']);
      log.length = 0;
      next = true;
      execScriptRunner(runner, s, frame());
      expect(log.indexOf('onEnable:gated')).toBeGreaterThanOrEqual(0);
      expect(log.indexOf('start:gated')).toBe(log.indexOf('onEnable:gated') + 1);
      expect(log).not.toContain('onDisable:gated');
    }
  });

  it('TL20b: an activation entity with no activation value (director idle) is enabled after the first evaluation', () => {
    const log: string[] = [];
    const Probe = defineComponent({
      id: 'probe',
      onEnable: () => void log.push('onEnable'),
      start: () => void log.push('start'),
    });
    const reg = createModuleRegistry();
    registerModule(reg, defineModule({ name: 'project', components: [Probe] }));
    const runner = createScriptRunner({ registry: reg });
    const s = scene(ent('a', [{ id: 'p1', type: 'probe', data: {} }]));
    const tl = fakeTimeline([], ['a']);
    bindTimelineLayer(runner.timelineLayer, tl.source);
    setTimelineEvaluatorScriptRunner(runner, () => null);
    setPlayingScriptRunner(runner, true);
    execScriptRunner(runner, s, frame());
    expect(log).toEqual(['onEnable', 'start']);
  });

  it('TL20: activation toggles every component of the entity, works on an Empty, leaves the children alone', () => {
    const { runner } = runnerSetup();
    const s = scene(
      ent('a', [
        { id: 'n1', type: 'nested', data: { enabled: false } },
        { id: 'p1', type: 'probe', data: {} },
      ]),
      ent('empty'),
      { ...ent('kid', [{ id: 'n2', type: 'nested', data: { enabled: false } }]), parent: 'a' },
    );
    const tl = fakeTimeline([], ['a', 'empty']);
    bindTimelineLayer(runner.timelineLayer, tl.source);
    setPlayingScriptRunner(runner, true);
    tl.activate(0, true);
    tl.activate(1, true);
    tl.apply(runner.timelineLayer);
    const out = effectiveScriptRunner(runner, s);
    expect(byId(out, 'a').components.map((c) => c.data['enabled'])).toEqual([true, true]);
    expect(byId(out, 'empty').components).toEqual([]);
    expect(byId(out, 'kid').components[0]!.data['enabled']).toBe(false);
    expect(() => execScriptRunner(runner, s, frame())).not.toThrow();
    tl.activate(0, false);
    tl.activate(1, false);
    tl.apply(runner.timelineLayer);
    expect(
      byId(effectiveScriptRunner(runner, s), 'a').components.map((c) => c.data['enabled']),
    ).toEqual([false, false]);
  });
});
