import { describe, expect, it, vi } from 'vitest';
import {
  applyTimelineOutput,
  bindTimelineLayer,
  coreModule,
  createMidiFeed,
  createModuleRegistry,
  createVfxModule,
  createVfxOutput,
  defineComponent,
  defineModule,
  prop,
  registerModule,
  pushMidiMessage,
  registerModules,
  vfxScriptApi,
  type Entity,
  type MidiFeed,
  type Scene,
} from '@render-riff/scene';
import type { HostClient, HostFrame } from './render-host';
import type { ScriptErrorEvent, ScriptOverridesEvent, ScriptValuesEvent } from './protocol';
import { createScriptOutput, isKeptField } from './script-output';
import { directorStampKey } from './effective-values';
import { registerTestComponentTypes, rot, testEntity } from '@render-riff/scene/src/test-builders';

// V6R01: `other` is a registered (plain) type here: a script never writes a Missing component's data
registerTestComponentTypes('other');

const scene = (components: Entity['components']): Scene => ({
  version: 8,
  entities: [
    testEntity({
      id: 'e',
      name: 'Cube',
      parent: null,
      transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
      role: 'empty',
      data: {},
      components,
    }),
  ],
});
const hostFrame = (o: Partial<HostFrame> = {}): HostFrame => ({
  timestamp: 0,
  time: 0.5,
  dt: 1 / 60,
  steps: 1,
  fixedDt: 1 / 120,
  simDt: 1 / 120,
  index: 0,
  ...o,
});

function setup(o: { safe?: () => boolean; midi?: MidiFeed } = {}) {
  const calls: string[] = [];
  const Spin = defineComponent({
    id: 'spin',
    props: { speed: prop.number({ default: 1 }) },
    update: (self, ctx) => {
      calls.push(`update ${self.props.speed} t=${ctx.time}`);
      if (self.props.speed < 0) throw new Error('negative');
      if (self.props.speed === 3) ctx.write(self.entity, ['transform', 't'], [ctx.time, 0, 0]);
      // SA05c: another component's data
      if (self.props.speed === 4)
        ctx.write(self.entity, ['components', 'o', 'data', 'distance'], ctx.time);
    },
    onDestroy: () => void calls.push('destroy'),
    events: {
      boom: () => {
        throw new Error('kaboom');
      },
    },
  });
  const registry = createModuleRegistry();
  registerModules(registry, [coreModule], { builtin: true, alwaysOn: true });
  registerModule(registry, defineModule({ name: 'project', components: [Spin] }));
  let client: HostClient | null = null;
  const removed = vi.fn();
  const errors: ScriptErrorEvent[] = [];
  const overrides: ScriptOverridesEvent[] = [];
  const values: ScriptValuesEvent[] = [];
  const clock = { now: 0 };
  const logged: string[] = [];
  let current = scene([{ id: 'c', type: 'spin', data: { speed: { param: 'p.speed' } } }]);
  const out = createScriptOutput({
    registry,
    addClient: (c) => {
      client = c;
      return removed;
    },
    scene: () => current,
    resolveParam: (id) => (id === 'p.speed' ? 2 : undefined),
    emit: (e) => errors.push(e),
    emitOverrides: (e) => overrides.push(e),
    emitValues: (e) => values.push(e),
    now: () => clock.now,
    logError: (m) => logged.push(m),
    ...(o.safe ? { safe: o.safe } : {}),
    ...(o.midi ? { midi: o.midi } : {}),
  });
  return {
    out,
    calls,
    errors,
    overrides,
    values,
    clock,
    logged,
    removed,
    frame: (f?: Partial<HostFrame>) => client!.frame(hostFrame(f)),
    setScene: (s: Scene) => (current = s),
    order: () => client!.order,
  };
}

describe('script output (SA03)', () => {
  it('a host client before the stage-3 view; runs the scene mirror only while playing', () => {
    const t = setup();
    expect(t.order()).toBeLessThan(0);
    t.frame();
    expect(t.calls).toEqual([]);
    t.out.setPlaying(true);
    t.frame();
    expect(t.calls).toEqual(['update 2 t=0.5']);
    t.out.setPlaying(false);
    expect(t.calls).toEqual(['update 2 t=0.5', 'destroy']);
    t.frame();
    expect(t.calls).toHaveLength(2);
    expect(t.out.status().playing).toBe(false);
    t.out.dispose();
    expect(t.removed).toHaveBeenCalled();
  });

  it('Restart tears the instances down; they start again on the next frame', () => {
    const t = setup();
    t.out.setPlaying(true);
    t.frame();
    t.out.restart();
    expect(t.calls).toEqual(['update 2 t=0.5', 'destroy']);
    t.frame({ time: 0 });
    expect(t.calls.at(-1)).toBe('update 2 t=0');
  });

  it('SC02: Play and Restart drop the MIDI notes queued before them and take the CC values', () => {
    const midi = createMidiFeed();
    const t = setup({ midi });
    pushMidiMessage(midi, [0x90, 60, 100]);
    pushMidiMessage(midi, [0xb0, 1, 50]);
    t.out.setPlaying(true);
    expect(midi.pending).toEqual([]);
    expect(midi.frame[1]).toBe(50);
    pushMidiMessage(midi, [0x90, 61, 100]);
    t.out.restart();
    expect(midi.pending).toEqual([]);
    expect(midi.notes).toEqual([]);
  });

  it('an exception goes to the console and to `script.error` (component type, entity, stage)', () => {
    const t = setup();
    t.setScene(scene([{ id: 'c', type: 'spin', data: { speed: -1 } }]));
    t.out.setPlaying(true);
    t.frame();
    t.frame();
    expect(t.errors).toEqual([
      {
        kind: 'component',
        componentType: 'spin',
        entity: 'e',
        entityName: 'Cube',
        component: 'c',
        stage: 'update',
        message: 'negative',
      },
    ]);
    expect(t.logged).toEqual([
      '[script] spin on Cube (e/c): update threw: negative; this component is off until Restart',
    ]);
    expect(t.out.status().instances[0]!.state).toBe('failed');
  });

  it('CA3: a throwing event handler reports stage event with the event name', () => {
    const t = setup();
    t.setScene(scene([{ id: 'c', type: 'spin', data: {} }]));
    t.out.setTimelineEvaluator(() => null);
    t.out.setTimelineEvents(() => [
      {
        director: { entity: 'd', component: 'td', timelineName: 'intro' },
        tick: 0,
        time: 0,
        entity: 'e',
        event: 'boom',
        arg: undefined,
        trackId: 'ev',
        markerId: 'm',
      },
    ]);
    t.out.setPlaying(true);
    t.frame();
    expect(t.errors).toEqual([
      expect.objectContaining({ component: 'c', stage: 'event', event: 'boom', message: 'kaboom' }),
    ]);
    expect(t.logged).toEqual([
      '[script] spin on Cube (e/c): event "boom" threw: kaboom; this component is off until Restart',
    ]);
  });

  it('no scene yet: nothing runs', () => {
    const t = setup();
    t.setScene(null as unknown as Scene);
    t.out.setPlaying(true);
    expect(() => t.frame()).not.toThrow();
    expect(t.calls).toEqual([]);
  });
});

describe('script output: the timeline layer (TL06)', () => {
  const mirror = (s: Scene) => ({ scene: s, revision: 1 });
  it('the view shows the timeline layer over the patch (new revision on a layer change); fields export; Stop clears', () => {
    const t = setup();
    const authored = scene([{ id: 'c', type: 'spin', data: { speed: 3 } }]);
    t.setScene(authored);
    t.out.setPlaying(true);
    t.frame({ time: 0.25 });
    const m = mirror(authored);
    const v0 = t.out.view(m);
    expect(v0.scene.entities[0]!.transform.t).toEqual([0.25, 0, 0]);
    bindTimelineLayer(t.out.timelineStack().layers[0]!, {
      fields: [
        {
          target: 'entity',
          entity: 'e',
          field: 'transform.t',
          path: ['transform', 't'],
          tuple: true,
          size: 3,
        },
      ],
      activations: [],
    });
    applyTimelineOutput(t.out.timelineStack().layers[0]!, {
      fields: [
        { numbers: [0, 5, 0], weights: [1, 1, 1], written: [0, 1, 0], values: [null, null, null] },
      ],
      activations: [],
      changedFields: [0],
      changedFieldCount: 1,
      changedActivations: [],
      changedActivationCount: 0,
    });
    const v1 = t.out.view(m);
    expect(v1.revision).not.toBe(v0.revision);
    // y from the timeline, x from the script patch below
    expect(v1.scene.entities[0]!.transform.t).toEqual([0.25, 5, 0]);
    expect(t.out.timelineFields()).toEqual([{ id: 'e', fields: ['transform.t'] }]);
    t.out.setPlaying(false);
    expect(t.out.timelineFields()).toEqual([]);
    expect(t.out.view(m).scene).toBe(authored);
  });

  it('TL11: the held set goes out with script.overrides on change only; Stop sends it empty', () => {
    const t = setup();
    const authored = scene([{ id: 'c', type: 'spin', data: { speed: 3 } }]);
    t.setScene(authored);
    t.out.setPlaying(true);
    t.frame({ time: 0.25 });
    expect(t.overrides.every((o) => o.timeline === undefined)).toBe(true);
    bindTimelineLayer(t.out.timelineStack().layers[0]!, {
      fields: [
        {
          target: 'entity',
          entity: 'e',
          field: 'transform.t',
          path: ['transform', 't'],
          tuple: true,
          size: 3,
        },
      ],
      activations: [],
    });
    applyTimelineOutput(t.out.timelineStack().layers[0]!, {
      fields: [
        { numbers: [0, 5, 0], weights: [1, 1, 1], written: [0, 1, 0], values: [null, null, null] },
      ],
      activations: [],
      changedFields: [0],
      changedFieldCount: 1,
      changedActivations: [],
      changedActivationCount: 0,
    });
    t.frame({ time: 0.3 });
    expect(t.overrides.at(-1)!.timeline).toEqual([{ id: 'e', fields: ['transform.t'] }]);
    expect(t.out.timelineDrivenFields()).toEqual([{ id: 'e', fields: ['transform.t'] }]);
    const n = t.overrides.length;
    t.frame({ time: 0.35 });
    expect(t.overrides).toHaveLength(n); // unchanged: nothing sent
    const held = t.out.timelineDrivenFields();
    t.frame({ time: 0.4 });
    expect(t.out.timelineDrivenFields()).toBe(held);
    t.out.setPlaying(false);
    expect(t.overrides.at(-1)!.timeline).toBeUndefined();
    expect(t.out.timelineDrivenFields()).toEqual([]);
  });
});

describe('script output: the override patch (SA04)', () => {
  const mirror = (s: Scene, revision = 1) => ({
    scene: s,
    runtime: { version: 8 as const, entities: [] },
    revision,
    source: 'editor',
  });
  const writer = () => scene([{ id: 'c', type: 'spin', data: { speed: 3 } }]);

  it('the view renders the effective scene with its own revision, bumped on a patch change only', () => {
    const t = setup();
    const authored = writer();
    t.setScene(authored);
    const m = mirror(authored);
    const v0 = t.out.view(m);
    expect(v0.scene).toBe(authored);
    expect(t.out.view(m)).toBe(v0);
    t.out.setPlaying(true);
    t.frame({ time: 0.25 });
    const v1 = t.out.view(m);
    expect(v1.revision).not.toBe(v0.revision);
    expect(v1.scene.entities[0]!.transform.t).toEqual([0.25, 0, 0]);
    expect(v1.source).toBe('editor');
    // the authored mirror is untouched
    expect(authored.entities[0]!.transform.t).toEqual([0, 0, 0]);
    // the same value written again: no new revision
    t.frame({ time: 0.25 });
    expect(t.out.view(m)).toBe(v1);
    // a mirror change: a new revision
    const m2 = mirror(authored, 2);
    expect(t.out.view(m2).revision).not.toBe(v1.revision);
  });

  it('sends the overridden fields when they change (not per frame); Stop sends none', () => {
    const t = setup();
    t.setScene(writer());
    t.out.setPlaying(true);
    t.frame({ time: 0.1 });
    t.frame({ time: 0.2 });
    expect(t.overrides).toEqual([{ entities: [{ id: 'e', fields: ['transform.t'] }] }]);
    expect(t.out.fields()).toEqual([{ id: 'e', fields: ['transform.t'] }]);
    t.out.setPlaying(false);
    expect(t.overrides.at(-1)).toEqual({ entities: [] });
    expect(t.out.view(mirror(writer())).scene.entities[0]!.transform.t).toEqual([0, 0, 0]);
    // a new editor link gets the current set again
    t.out.resendOverrides();
    expect(t.overrides).toHaveLength(3);
  });

  it('SA04b: the patch and the driven fields are readable (same objects while unchanged)', () => {
    const t = setup();
    t.setScene(writer());
    expect(t.out.patch()).toEqual({});
    t.out.setPlaying(true);
    t.frame({ time: 0.1 });
    expect(t.out.patch()).toEqual({ e: { transform: { t: [0.1, 0, 0] } } });
    const d = t.out.drivenFields();
    expect(d).toEqual([{ id: 'e', fields: ['transform.t'] }]);
    t.frame({ time: 0.2 });
    expect(t.out.drivenFields()).toBe(d);
    t.out.setPlaying(false);
    expect(t.out.drivenFields()).toEqual([]);
  });

  it('SA04b: sends the effective values (script.values) on change, at most every 100 ms; Stop sends none', () => {
    const t = setup();
    t.setScene(writer());
    t.out.setPlaying(true);
    t.clock.now = 1000;
    t.frame({ time: 0.1 });
    expect(t.values).toEqual([{ patch: { e: { transform: { t: [0.1, 0, 0] } } } }]);
    // changed again within 100 ms: held back, sent on the first frame after
    t.clock.now = 1050;
    t.frame({ time: 0.2 });
    expect(t.values).toHaveLength(1);
    t.clock.now = 1101;
    t.frame({ time: 0.2 });
    expect(t.values.at(-1)).toEqual({ patch: { e: { transform: { t: [0.2, 0, 0] } } } });
    // unchanged: nothing more
    t.clock.now = 1300;
    t.frame({ time: 0.2 });
    expect(t.values).toHaveLength(2);
    // the sent patch is a copy (the runner mutates its own)
    t.clock.now = 1500;
    t.frame({ time: 0.3 });
    expect(t.values[1]!.patch['e']!.transform!.t).toEqual([0.2, 0, 0]);
    // Stop: an empty patch at once
    t.clock.now = 1510;
    t.out.setPlaying(false);
    expect(t.values.at(-1)).toEqual({ patch: {} });
    // a new editor link gets the current values again
    const n = t.values.length;
    t.out.resendOverrides();
    expect(t.values).toHaveLength(n + 1);
  });

  it('SA07: a field marked Keep after Stop is sent at once (no 100 ms hold), the mark ends with Play', () => {
    const t = setup();
    t.setScene(writer());
    t.out.setPlaying(true);
    t.clock.now = 1000;
    t.frame({ time: 0.1 });
    t.out.setKeep([{ id: 'e', field: 'transform.t' }]);
    t.clock.now = 1005; // 5 ms later: normally held back
    t.frame({ time: 0.2 });
    expect(t.values.at(-1)).toEqual({ patch: { e: { transform: { t: [0.2, 0, 0] } } } });
    t.clock.now = 1006;
    t.frame({ time: 0.3 });
    expect(t.values.at(-1)).toEqual({ patch: { e: { transform: { t: [0.3, 0, 0] } } } });
    // another field of the entity / another entity kept: the throttle stays
    t.out.setKeep([{ id: 'e', field: 'transform.s' }]);
    const n = t.values.length;
    t.clock.now = 1010;
    t.frame({ time: 0.4 });
    expect(t.values).toHaveLength(n);
    // Stop ends the marks
    t.out.setKeep([{ id: 'e', field: 'transform.t' }]);
    t.out.setPlaying(false);
    t.out.setPlaying(true);
    t.clock.now = 2000;
    t.frame({ time: 0.1 });
    const m = t.values.length;
    t.clock.now = 2005;
    t.frame({ time: 0.2 });
    expect(t.values).toHaveLength(m);
  });

  it('SA05c: a kept component (whole data or one prop) is sent at once; the fields name the prop', () => {
    for (const field of ['components.o.data', 'components.o.data.distance']) {
      const t = setup();
      t.setScene(
        scene([
          { id: 'c', type: 'spin', data: { speed: 4 } },
          { id: 'o', type: 'other', data: { distance: 1 } },
        ]),
      );
      t.out.setPlaying(true);
      t.clock.now = 1000;
      t.frame({ time: 0.1 });
      expect(t.out.drivenFields()).toEqual([{ id: 'e', fields: ['components.o.data.distance'] }]);
      t.out.setKeep([{ id: 'e', field }]);
      t.clock.now = 1005;
      t.frame({ time: 0.2 });
      expect(t.values.at(-1)).toEqual({
        patch: { e: { components: { o: { data: { distance: 0.2 } } } } },
      });
      // another component kept: the throttle stays
      t.out.setKeep([{ id: 'e', field: 'components.c.data' }]);
      const n = t.values.length;
      t.clock.now = 1010;
      t.frame({ time: 0.3 });
      expect(t.values).toHaveLength(n);
    }
  });

  it('RV02: marking a written field flushes the current values at once', () => {
    const t = setup();
    t.setScene(writer());
    t.out.setPlaying(true);
    t.clock.now = 1000;
    t.frame({ time: 0.1 });
    t.clock.now = 1050;
    t.frame({ time: 0.2 }); // held back by the throttle
    expect(t.values.at(-1)).toEqual({ patch: { e: { transform: { t: [0.1, 0, 0] } } } });
    t.out.setKeep([{ id: 'e', field: 'transform.t' }]);
    expect(t.values.at(-1)).toEqual({ patch: { e: { transform: { t: [0.2, 0, 0] } } } });
    // a mark on a field no script writes sends nothing
    const n = t.values.length;
    t.out.setKeep([{ id: 'e', field: 'transform.s' }]);
    expect(t.values).toHaveLength(n);
  });

  it('RV02: a prefix keep (transform., components.<id>., components.) unthrottles the fields under it', () => {
    for (const field of ['transform.', 'components.']) {
      const t = setup();
      t.setScene(writer());
      t.out.setPlaying(true);
      t.clock.now = 1000;
      t.frame({ time: 0.1 });
      t.out.setKeep([{ id: 'e', field }]);
      t.clock.now = 1005;
      t.frame({ time: 0.2 });
      const kept = field === 'transform.';
      expect(t.values.at(-1)!.patch['e']!.transform!.t![0]).toBe(kept ? 0.2 : 0.1);
    }
    const t = setup();
    t.setScene(
      scene([
        { id: 'c', type: 'spin', data: { speed: 4 } },
        { id: 'o', type: 'other', data: { distance: 1 } },
      ]),
    );
    t.out.setPlaying(true);
    t.clock.now = 1000;
    t.frame({ time: 0.1 });
    t.out.setKeep([{ id: 'e', field: 'components.o.' }]);
    t.clock.now = 1005;
    t.frame({ time: 0.2 });
    expect(t.values.at(-1)).toEqual({
      patch: { e: { components: { o: { data: { distance: 0.2 } } } } },
    });
  });

  it('Restart drops the patch', () => {
    const t = setup();
    t.setScene(writer());
    t.out.setPlaying(true);
    t.frame({ time: 0.5 });
    t.out.restart();
    expect(t.out.fields()).toEqual([]);
    expect(t.overrides.at(-1)).toEqual({ entities: [] });
  });
});

describe('SB02 project script loads', () => {
  function gated(
    locate?: (
      e: unknown,
    ) => ReturnType<NonNullable<Parameters<typeof createScriptOutput>[0]['locate']>>,
  ) {
    const calls: string[] = [];
    const registry = createModuleRegistry();
    let resolveLoad: (() => void) | null = null;
    const reloads: number[] = [];
    const purposes: string[] = [];
    let client: HostClient | null = null;
    const errors: ScriptErrorEvent[] = [];
    const logged: string[] = [];
    const out = createScriptOutput({
      registry,
      addClient: (c) => {
        client = c;
        return () => {};
      },
      scene: () => scene([{ id: 'c', type: 'spin', data: {} }]),
      resolveParam: () => undefined,
      emit: (e) => errors.push(e),
      logError: (m) => logged.push(m),
      reload: (purpose) => {
        reloads.push(reloads.length + 1);
        purposes.push(purpose);
        return new Promise<void>((r) => {
          resolveLoad = () => {
            // the load puts the project module in place
            if (!registry.modules.has('project'))
              registerModule(
                registry,
                defineModule({
                  name: 'project',
                  components: [
                    defineComponent({
                      id: 'spin',
                      update: () => {
                        calls.push('update');
                        throw new Error('boom');
                      },
                    }),
                  ],
                }),
              );
            r();
          };
        });
      },
      ...(locate ? { locate } : {}),
    });
    const frame = () => client!.frame(hostFrame());
    return {
      out,
      calls,
      reloads,
      purposes,
      errors,
      logged,
      frame,
      finish: () => resolveLoad!(),
    };
  }

  it('SB05: a press loads for `play`; a re-link resend (no press) for `resume`', async () => {
    const t = gated();
    t.out.setPlaying(true);
    t.out.restart();
    await Promise.resolve();
    t.finish();
    await new Promise((r) => setTimeout(r, 0));
    t.out.setPlaying(false);
    t.out.setPlaying(true, false);
    await Promise.resolve();
    expect(t.purposes).toEqual(['play', 'resume']);
  });

  it('Play loads once (setPlaying + restart of one play.set) and the runner waits for it', async () => {
    const t = gated();
    t.out.setPlaying(true);
    t.out.restart();
    expect(t.out.loading()).toBe(true);
    await Promise.resolve();
    expect(t.reloads).toEqual([1]);
    t.frame();
    expect(t.calls).toEqual([]); // still loading: no frame runs
    t.finish();
    await new Promise((r) => setTimeout(r, 0));
    expect(t.out.loading()).toBe(false);
    t.frame();
    expect(t.calls).toEqual(['update']);
  });

  it('RB02: Stop opens the gate while a load is still pending; the next Play waits for its own load', async () => {
    const t = gated();
    t.out.setPlaying(true);
    await Promise.resolve();
    expect(t.out.loading()).toBe(true); // the load never settles
    t.out.setPlaying(false);
    expect(t.out.loading()).toBe(false); // back to not playing
    t.out.setPlaying(true);
    expect(t.out.loading()).toBe(true);
    await Promise.resolve();
    expect(t.reloads).toEqual([1, 2]);
    t.finish(); // the second load settles (the first stays pending)
    await new Promise((r) => setTimeout(r, 0));
    expect(t.out.loading()).toBe(false);
    t.frame();
    expect(t.calls).toEqual(['update']);
  });

  it('Restart in Edit and Stop do not load', async () => {
    const t = gated();
    t.out.restart();
    t.out.setPlaying(false);
    await Promise.resolve();
    expect(t.reloads).toEqual([]);
    expect(t.out.loading()).toBe(false);
  });

  it("a project script's exception carries its file / line / col", async () => {
    const t = gated(() => ({ file: 'scripts/spin.ts', line: 4, col: 9, stack: 'mapped' }));
    t.out.setPlaying(true);
    await Promise.resolve();
    t.finish();
    await new Promise((r) => setTimeout(r, 0));
    t.frame();
    expect(t.errors[0]).toMatchObject({
      kind: 'component',
      componentType: 'spin',
      file: 'scripts/spin.ts',
      line: 4,
      col: 9,
    });
    expect(t.logged[0]).toContain('at scripts/spin.ts:4:9');
  });
});

describe('SB05b Panic Safe stops only the project scripts', () => {
  it('a project component is torn down (its fields dropped) while a built-in Orbit keeps writing', () => {
    let safe = false;
    const t = setup({ safe: () => safe });
    const two = (): Scene => {
      const s = scene([{ id: 'c', type: 'spin', data: { speed: 3 } }]);
      s.entities.push({
        ...s.entities[0]!,
        id: 'cam',
        name: 'Cam',
        components: [{ id: 'orb', type: 'orbit', data: {} }],
      });
      return s;
    };
    t.setScene(two());
    t.out.setPlaying(true);
    t.frame({ time: 1 });
    expect(Object.keys(t.out.patch()).sort()).toEqual(['cam', 'e']);

    safe = true;
    t.frame({ time: 2 });
    expect(t.calls).toEqual(['update 3 t=1', 'destroy']);
    expect(Object.keys(t.out.patch())).toEqual(['cam']); // Orbit still drives the camera
    expect(t.out.status().instances.map((i) => i.type)).toEqual(['orbit']);
    expect(t.out.held()).toBe(true);
    t.frame({ time: 3, dt: 0.5 });
    expect(t.out.status().instances.map((i) => i.state)).toEqual(['enabled']);
    expect(t.out.patch().cam).toBeDefined();

    // Safe back off: the project scripts stay stopped; Restart brings them back
    safe = false;
    t.frame({ time: 4 });
    expect(t.calls).toHaveLength(2);
    t.out.restart();
    t.frame({ time: 5 });
    expect(t.calls.at(-1)).toBe('update 3 t=5');
    expect(t.out.held()).toBe(false);
  });
});

describe('SB05 Panic Safe stops the scripts', () => {
  it('turning Safe on tears every instance down and runs no frame until a Play / Restart with Safe off', () => {
    let safe = false;
    const t = setup({ safe: () => safe });
    t.setScene(scene([{ id: 'c', type: 'spin', data: { speed: 3 } }]));
    t.out.setPlaying(true);
    t.frame({ time: 1 });
    expect(t.calls).toEqual(['update 3 t=1']);
    expect(Object.keys(t.out.patch())).toEqual(['e']);
    expect(t.out.running()).toBe(true);

    safe = true;
    t.frame({ time: 2 });
    t.frame({ time: 3 });
    expect(t.calls).toEqual(['update 3 t=1', 'destroy']);
    expect(t.out.patch()).toEqual({}); // the plain scene
    expect(t.out.held()).toBe(true);
    expect(t.out.running()).toBe(false);
    expect(t.out.status().instances).toEqual([]);
    expect(t.logged.join('\n')).toMatch(/Panic Safe: the project scripts are stopped/);

    // leaving Safe does not start them by itself
    safe = false;
    t.frame({ time: 4 });
    expect(t.calls).toHaveLength(2);
    // Restart while Safe is on: still stopped
    safe = true;
    t.out.restart();
    t.frame({ time: 5 });
    expect(t.calls).toHaveLength(2);
    // Restart with Safe off: fresh instances
    safe = false;
    t.out.restart();
    t.frame({ time: 6 });
    expect(t.calls.at(-1)).toBe('update 3 t=6');
    expect(t.out.held()).toBe(false);
  });
});

describe('isKeptField (SB07: nested data fields)', () => {
  const keep = (...fields: string[]) => new Set(fields.map((f) => `e\0${f}`));
  it('a leaf mark, a group mark (with or without the trailing dot) and the structural prefixes', () => {
    const f = 'actor.data.bloom.intensity';
    expect(isKeptField(keep(f), 'e', f)).toBe(true);
    expect(isKeptField(keep(f), 'x', f)).toBe(false);
    expect(isKeptField(keep('actor.data.bloom'), 'e', f)).toBe(true);
    expect(isKeptField(keep('actor.data.bloom.'), 'e', f)).toBe(true);
    expect(isKeptField(keep('actor.data.'), 'e', f)).toBe(true);
    expect(isKeptField(keep('actor.'), 'e', f)).toBe(true);
    expect(isKeptField(keep('actor.data.bloo'), 'e', f)).toBe(false);
    expect(isKeptField(keep('actor.data.bloom.threshold'), 'e', f)).toBe(false);
    expect(isKeptField(keep('actor.data.bloom.intensity.'), 'e', f)).toBe(false);
    const c = 'components.n.data.cfg.size';
    expect(isKeptField(keep('components.n.data.cfg'), 'e', c)).toBe(true);
    expect(isKeptField(keep('components.n.data'), 'e', c)).toBe(true);
    expect(isKeptField(keep('components.n.'), 'e', c)).toBe(true);
    expect(isKeptField(keep('components.'), 'e', c)).toBe(true);
    expect(isKeptField(keep('components.m.'), 'e', c)).toBe(false);
    expect(isKeptField(keep('transform.'), 'e', 'transform.t')).toBe(true);
  });
});

describe('script output: render-riff/vfx bursts (SC04b)', () => {
  function vfxSetup(lane: string) {
    const warnings: string[] = [];
    const vfx = createVfxOutput((m) => warnings.push(m));
    const Burster = defineComponent({
      id: 'burster',
      update: () => vfxScriptApi(vfx).burst('e', 4),
    });
    const registry = createModuleRegistry();
    registerModules(registry, [coreModule, createVfxModule(vfx)], {
      builtin: true,
      alwaysOn: true,
    });
    registerModule(registry, defineModule({ name: 'project', components: [Burster] }));
    let client: HostClient | null = null;
    const bursts: string[] = [];
    const out = createScriptOutput({
      registry,
      vfx,
      burst: (l, n) => {
        bursts.push(`${l} ${n}`);
        // G1d: the lane is the entity's (id `e`); the output runs it when it knows the effect
        return l === 'e' && lane === 'pointcloud';
      },
      addClient: (c) => {
        client = c;
        return () => {};
      },
      scene: () =>
        scene([
          { id: 'p', type: 'particles', data: { lane } },
          { id: 'b', type: 'burster', data: {} },
        ]),
      resolveParam: () => undefined,
      emit: () => {},
    });
    return { vfx, out, bursts, warnings, frame: () => client!.frame(hostFrame()) };
  }

  it('hands the frame’s requests to the VFX layer after the scripts ran, only in Play', () => {
    const t = vfxSetup('pointcloud');
    t.frame();
    expect(t.bursts).toEqual([]);
    t.out.setPlaying(true);
    t.frame();
    t.frame();
    expect(t.bursts).toEqual(['e 4', 'e 4']);
    expect(t.warnings).toEqual([]);
    t.out.setPlaying(false);
    vfxScriptApi(t.vfx).burst('e', 1); // e.g. a timer callback after Stop
    t.frame();
    expect(t.bursts).toHaveLength(2);
    expect(t.warnings).toEqual([
      'render-riff/vfx: burst works only in Play on the output; ignored',
    ]);
    t.out.dispose();
    expect(t.vfx.context).toBeNull();
  });

  it('a lane the output does not run: one warning per Play / Restart', () => {
    const t = vfxSetup('ghost');
    t.out.setPlaying(true);
    t.frame();
    t.frame();
    expect(t.bursts).toEqual(['e 4', 'e 4']);
    expect(t.warnings).toHaveLength(1);
    expect(t.warnings[0]).toMatch(/no VFX lane "e" runs in the output/);
    t.out.restart();
    t.frame();
    expect(t.warnings).toHaveLength(2);
  });
});

describe('RC01: run boundaries of the output (C1 / C3 / CC2)', () => {
  function runSetup(o: { captureLive?: () => boolean; withReload?: boolean } = {}) {
    const warnings: string[] = [];
    const vfx = createVfxOutput((m) => warnings.push(m));
    const midi = createMidiFeed();
    const cleared: string[] = [];
    const Burster = defineComponent({
      id: 'burster',
      update: () => {},
      onDestroy: () => vfxScriptApi(vfx).burst('e', 7),
    });
    const registry = createModuleRegistry();
    registerModules(registry, [coreModule, createVfxModule(vfx)], {
      builtin: true,
      alwaysOn: true,
    });
    registerModule(registry, defineModule({ name: 'project', components: [Burster] }));
    let client: HostClient | null = null;
    const bursts: string[] = [];
    let finishLoad: (() => void) | null = null;
    const out = createScriptOutput({
      registry,
      vfx,
      midi,
      burst: (l, n) => {
        bursts.push(`${l} ${n}`);
        return true;
      },
      clearBursts: () => void cleared.push('clear'),
      ...(o.captureLive ? { captureLive: o.captureLive } : {}),
      ...(o.withReload ? { reload: () => new Promise<void>((r) => void (finishLoad = r)) } : {}),
      addClient: (c) => {
        client = c;
        return () => {};
      },
      scene: () =>
        scene([
          { id: 'p', type: 'particles', data: { lane: 'pointcloud' } },
          { id: 'b', type: 'burster', data: {} },
        ]),
      resolveParam: () => undefined,
      emit: () => {},
    });
    return {
      vfx,
      out,
      midi,
      bursts,
      warnings,
      cleared,
      frame: () => client!.frame(hostFrame()),
      finish: () => finishLoad!(),
    };
  }

  it('C1: an onDestroy burst of a Restart does not land in the new run', () => {
    const t = runSetup();
    t.out.setPlaying(true);
    t.frame(); // lastCtx exists
    t.out.restart(); // teardown: onDestroy bursts into the queue
    expect(t.vfx.requests.size).toBe(0);
    t.frame();
    expect(t.bursts).toEqual([]);
  });

  it('C1: an onDestroy burst of a Stop does not fire in Edit', () => {
    const t = runSetup();
    t.out.setPlaying(true);
    t.frame();
    t.out.setPlaying(false);
    t.frame();
    expect(t.bursts).toEqual([]);
    expect(t.cleared.length).toBeGreaterThan(0); // handed-over bursts end with the run
  });

  it('C2: Restart clears the bursts already handed to the lanes', () => {
    const t = runSetup();
    t.out.setPlaying(true);
    const before = t.cleared.length;
    t.out.restart();
    expect(t.cleared.length).toBeGreaterThan(before);
  });

  it('C3: notes received while the Play load is pending belong to no frame', async () => {
    const t = runSetup({ withReload: true });
    t.out.setPlaying(true);
    await Promise.resolve();
    pushMidiMessage(t.midi, [0x90, 60, 100]);
    pushMidiMessage(t.midi, [0xb0, 1, 50]);
    t.finish();
    await new Promise((r) => setTimeout(r, 0));
    expect(t.midi.pending).toEqual([]);
    expect(t.midi.frame[1]).toBe(50); // the CC values at the gate's opening
    pushMidiMessage(t.midi, [0x90, 61, 100]);
    expect(t.midi.pending).toHaveLength(1);
  });

  it('CC2: a burst with no live capture warns once per run, still goes to the lane', () => {
    let live = false;
    const t = runSetup({ captureLive: () => live });
    t.out.setPlaying(true);
    const Burst = () => vfxScriptApi(t.vfx).burst('e', 3);
    t.frame(); // the runner's context exists from its first frame
    Burst();
    t.frame();
    Burst();
    t.frame();
    expect(t.bursts).toEqual(['e 3', 'e 3']);
    expect(t.warnings.filter((w) => /no live capture/.test(w))).toHaveLength(1);
    t.out.restart();
    t.frame();
    Burst();
    t.frame();
    expect(t.warnings.filter((w) => /no live capture/.test(w))).toHaveLength(2);
    live = true;
    t.out.restart();
    t.frame();
    Burst();
    t.frame();
    expect(t.warnings.filter((w) => /no live capture/.test(w))).toHaveLength(2);
  });
});

describe('TBR2: effective values of the selection (0031 D16)', () => {
  const k = directorStampKey({ entity: 'dir', component: 'd' });
  /** Bind the default layer to e's transform.t and write y = `y`. */
  const hold = (t: ReturnType<typeof setup>, y: number) => {
    const layer = t.out.timelineStack().layers[0]!;
    if (layer.slots.length === 0)
      bindTimelineLayer(layer, {
        fields: [
          {
            target: 'entity',
            entity: 'e',
            field: 'transform.t',
            path: ['transform', 't'],
            tuple: true,
            size: 3,
          },
        ],
        activations: [],
      });
    applyTimelineOutput(layer, {
      fields: [
        { numbers: [0, y, 0], weights: [1, 1, 1], written: [0, 1, 0], values: [null, null, null] },
      ],
      activations: [],
      changedFields: [0],
      changedFieldCount: 1,
      changedActivations: [],
      changedActivationCount: 0,
    });
  };
  const wired = () => {
    const t = setup();
    t.setScene(scene([{ id: 'c', type: 'spin', data: { speed: 3 } }]));
    let selected: readonly string[] = [];
    let tick: number | null = 100;
    const stampCalls = { n: 0 };
    const primaries: (string | null)[] = [];
    t.out.setSelectionSource(() => selected);
    t.out.setStampSource((prev, primary) => {
      stampCalls.n++;
      primaries.push(primary);
      if (tick === null) return null;
      return prev && prev[k] === tick ? prev : { [k]: tick };
    });
    return {
      t,
      stampCalls,
      primaries,
      select: (ids: readonly string[]) => (selected = ids),
      setTick: (v: number | null) => (tick = v),
    };
  };

  it('nothing selected: no effective values, the stamp is not even asked (no per-frame allocation)', () => {
    const w = wired();
    w.t.out.setPlaying(true);
    hold(w.t, 5);
    w.t.frame({ time: 0.25 });
    expect(w.t.out.effectiveValues()).toBeNull();
    expect(w.stampCalls.n).toBe(0);
    expect(w.t.values.every((v) => v.effective === undefined)).toBe(true);
  });

  it('RR3: the stamp is asked for the primary (first) selected entity, and a second entity changes nothing', () => {
    const w = wired();
    w.t.out.setPlaying(true);
    hold(w.t, 5);
    w.select(['e', 'other']);
    w.t.frame({ time: 0.25 });
    const a = w.t.out.effectiveValues()!;
    expect(w.primaries.at(-1)).toBe('e');
    w.select(['e', 'third']);
    expect(w.t.out.effectiveValues()).toBe(a);
  });

  it('selected + evaluated: the held fields as rendered with the stamp; the same object while unchanged', () => {
    const w = wired();
    w.t.out.setPlaying(true);
    hold(w.t, 5);
    w.select(['e']);
    w.t.frame({ time: 0.25 });
    const a = w.t.out.effectiveValues()!;
    // x from the script patch (speed 3 writes t.x = time), y from the timeline
    expect(a).toEqual({ held: { e: { transform: { t: [0.25, 5, 0] } } }, stamp: { [k]: 100 } });
    expect(w.t.out.effectiveValues()).toBe(a);
    // the values event carries them (selected entity only)
    expect(w.t.values.at(-1)!.effective).toEqual(a);
    w.setTick(200);
    hold(w.t, 6);
    w.t.clock.now = 1000;
    w.t.frame({ time: 0.25 });
    const b = w.t.out.effectiveValues()!;
    expect(b).not.toBe(a);
    expect(b.stamp).toEqual({ [k]: 200 });
    expect(a.held['e']!.transform!.t).toEqual([0.25, 5, 0]); // a snapshot: never mutated
    expect(w.t.values.at(-1)!.effective).toEqual(b);
  });

  it('selected but not held: an empty held patch, still stamped (a record start knows the tick)', () => {
    const w = wired();
    w.select(['e']);
    w.t.frame();
    expect(w.t.out.effectiveValues()).toEqual({ held: {}, stamp: { [k]: 100 } });
  });

  it('no evaluation (Edit without Preview): null; deselecting sends values without effective once', () => {
    const w = wired();
    w.setTick(null);
    w.select(['e']);
    w.t.frame();
    expect(w.t.out.effectiveValues()).toBeNull();
    w.setTick(100);
    w.t.clock.now = 1000;
    w.t.frame();
    expect(w.t.values.at(-1)!.effective).toBeDefined();
    w.select([]);
    w.t.clock.now = 2000;
    w.t.frame();
    expect(w.t.values.at(-1)!.effective).toBeUndefined();
    const n = w.t.values.length;
    w.t.clock.now = 3000;
    w.t.frame();
    expect(w.t.values).toHaveLength(n);
  });
});

describe('TBR2: the frame patch snapshot (review: no JSON clone per frame)', () => {
  it('null while empty; one copy per patch revision, the same object on still frames', () => {
    const t = setup();
    t.setScene(scene([{ id: 'c', type: 'spin', data: { speed: 3 } }]));
    expect(t.out.framePatch()).toBeNull();
    t.out.setPlaying(true);
    t.frame({ time: 0.25 });
    const a = t.out.framePatch()!;
    expect(a).toEqual({ e: { transform: { t: [0.25, 0, 0] } } });
    expect(a).not.toBe(t.out.patch());
    expect(t.out.framePatch()).toBe(a);
    t.frame({ time: 0.5 });
    const b = t.out.framePatch()!;
    expect(b).not.toBe(a);
    expect(a).toEqual({ e: { transform: { t: [0.25, 0, 0] } } }); // never mutated
    t.out.setPlaying(false);
    expect(t.out.framePatch()).toBeNull();
  });
});
