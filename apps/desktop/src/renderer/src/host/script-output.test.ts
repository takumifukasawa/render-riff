import { describe, expect, it, vi } from 'vitest';
import {
  createModuleRegistry,
  defineComponent,
  defineModule,
  prop,
  registerModule,
  type Entity,
  type Scene,
} from '@render-riff/scene';
import type { HostClient, HostFrame } from './render-host';
import type { ScriptErrorEvent } from './protocol';
import { createScriptOutput } from './script-output';

const scene = (components: Entity['components']): Scene => ({
  version: 5,
  entities: [
    {
      id: 'e',
      name: 'Cube',
      parent: null,
      transform: { t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
      actor: { type: 'empty', data: {} },
      components,
    },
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

function setup() {
  const calls: string[] = [];
  const Spin = defineComponent({
    id: 'spin',
    props: { speed: prop.number({ default: 1 }) },
    update: (self, ctx) => {
      calls.push(`update ${self.props.speed} t=${ctx.time}`);
      if (self.props.speed < 0) throw new Error('negative');
    },
    onDestroy: () => void calls.push('destroy'),
  });
  const registry = createModuleRegistry();
  registerModule(registry, defineModule({ name: 'project', components: [Spin] }));
  let client: HostClient | null = null;
  const removed = vi.fn();
  const errors: ScriptErrorEvent[] = [];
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
    logError: (m) => logged.push(m),
  });
  return {
    out,
    calls,
    errors,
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

  it('no scene yet: nothing runs', () => {
    const t = setup();
    t.setScene(null as unknown as Scene);
    t.out.setPlaying(true);
    expect(() => t.frame()).not.toThrow();
    expect(t.calls).toEqual([]);
  });
});
