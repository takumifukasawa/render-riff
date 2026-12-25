/**
 * SA02 (decision 0022 A / B): `defineComponent` and the props schema builders. Runtime checks
 * (defaults, inspector metadata, validation) and type tests (`expectTypeOf` / `@ts-expect-error`
 * are checked by `tsc` in the package typecheck).
 */
import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import {
  defaultProps,
  defineComponent,
  Entity,
  isComponentDefinition,
  prop,
  propsMeta,
  propsProblem,
  toComponentTypeDef,
  type Animatable,
  type ComponentHandle,
  type EntityView,
  type UntypedComponentView,
  type Props,
  type PropsData,
  type ScriptContext,
  type ScriptTimeline,
  type Vec3,
} from './index';
import { rot } from './test-builders';

const Spin = defineComponent({
  id: 'spin',
  props: {
    speed: prop.number({ default: 1, min: 0, max: 10, step: 0.1, label: 'Speed' }),
    axis: prop.vec3({ default: [0, 1, 0] }),
    on: prop.boolean({ default: true }),
    tag: prop.string(),
    tint: prop.color({ default: [1, 0.5, 0] }),
    mode: prop.enum(['loop', 'once', 'pingpong'], { default: 'once' }),
    target: prop.ref(Entity),
  },
  update(self, ctx) {
    expectTypeOf(self.props.speed).toEqualTypeOf<number>();
    expectTypeOf(ctx.dt).toEqualTypeOf<number>();
  },
});

const Follower = defineComponent({
  id: 'follower',
  props: { spinner: prop.ref(Spin) },
  start(self) {
    // a ref(<definition>) prop gives the referenced component, typed by its definition
    const s = self.props.spinner;
    if (s) expectTypeOf(s.props.mode).toEqualTypeOf<'loop' | 'once' | 'pingpong'>();
  },
});

// SA05: the access API's types (checked by tsc; the runtime is in runner.test.ts)
const Accessor = defineComponent({
  id: 'accessor',
  props: { other: prop.ref(Entity), spinner: prop.ref(Spin) },
  update(self, ctx) {
    // the definition is the key: the result is typed by it
    const s = ctx.getComponent(self.entity, Spin);
    expectTypeOf(s).toEqualTypeOf<ComponentHandle<typeof Spin.props> | null>();
    if (s) {
      expectTypeOf(s.props.speed).toEqualTypeOf<number>();
      expectTypeOf(s.props.mode).toEqualTypeOf<'loop' | 'once' | 'pingpong'>();
      expectTypeOf(s.entity).toEqualTypeOf<EntityView>();
      // SA05c: another component's props are writable (the override patch)
      s.props.speed = 2;
      s.props.mode = 'loop';
      s.props.target = self.entity;
      s.props.target = null;
      // @ts-expect-error the prop's type
      s.props.speed = 'fast';
      // @ts-expect-error not an option
      s.props.mode = 'bounce';
      // @ts-expect-error a vec3 is 3 numbers
      s.props.axis = [0, 1];
      // @ts-expect-error no such prop
      void s.props.nope;
      // @ts-expect-error the handle's id is not writable
      s.id = 'x';
    }
    const own = self.props;
    // SB00: a component's own props are writable (public fields as in Unity / UE)
    own.other = null;
    const ref = self.props.spinner;
    // a ref(<definition>) prop gives a handle with writable props too
    if (ref) ref.props.speed = 3;
    expectTypeOf(ctx.getComponents('id', Spin)).toEqualTypeOf<
      ComponentHandle<typeof Spin.props>[]
    >();
    // string type ids: untyped
    expectTypeOf(
      ctx.getComponent(self.entity, 'orbit'),
    ).toEqualTypeOf<UntypedComponentView | null>();
    expectTypeOf(ctx.getComponents(self.entity, 'orbit')).toEqualTypeOf<UntypedComponentView[]>();
    expectTypeOf(ctx.findEntity('Main Camera')).toEqualTypeOf<EntityView | null>();
    expectTypeOf(ctx.getChildren(self.entity)).toEqualTypeOf<EntityView[]>();
    // ref props: the entity view / the component
    expectTypeOf(self.props.other).toEqualTypeOf<EntityView | null>();
    expectTypeOf(self.props.spinner).toEqualTypeOf<ComponentHandle<typeof Spin.props> | null>();
    // writes: whole tuples, the whole transform (V604: no actor; the primary via getComponent)
    self.entity.transform.t = [0, 1, 0];
    self.entity.transform = { t: [0, 0, 0], r: rot(), s: [1, 1, 1] };
    // @ts-expect-error V604: the view has no actor (the role is the primary component)
    expectTypeOf(self.entity.actor).toBeUnknown();
    // @ts-expect-error a position is 3 numbers
    self.entity.transform.t = [0, 1];
    // @ts-expect-error the id is not writable
    self.entity.id = 'x';
    // @ts-expect-error not a definition nor a type id
    ctx.getComponent(self.entity, 3);
  },
});
void Accessor;

describe('defineComponent', () => {
  it('returns a typed definition value keeping the hooks and events', () => {
    const update = (): void => {};
    const fire = (): void => {};
    const d = defineComponent({ id: 'blink', props: {}, update, events: { fire } });
    expect(d.kind).toBe('component');
    expect(d.id).toBe('blink');
    expect(d.update).toBe(update);
    expect(d.events?.['fire']).toBe(fire);
    expect(isComponentDefinition(d)).toBe(true);
    expect(isComponentDefinition({ id: 'blink' })).toBe(false);
  });

  it('props may be omitted (no props)', () => {
    const d = defineComponent({ id: 'marker' });
    expect(d.props).toEqual({});
    expect(defaultProps(d)).toEqual({});
  });

  it('refuses a bad id and bad prop defaults', () => {
    expect(() => defineComponent({ id: '' })).toThrow(/id/);
    expect(() =>
      defineComponent({ id: 'x', props: { a: prop.number({ default: 5, max: 1 }) } }),
    ).toThrow(/a/);
    expect(() => prop.enum([])).toThrow(/option/);
    expect(() => prop.enum(['a', 'a'])).toThrow(/option/);
    // @ts-expect-error the default must be one of the options
    expect(() => prop.enum(['a', 'b'], { default: 'c' })).toThrow(/default/);
  });
});

describe('props schema', () => {
  it('gives defaults (fresh copies) per builder', () => {
    const d = defaultProps(Spin);
    expect(d).toEqual({
      speed: 1,
      axis: [0, 1, 0],
      on: true,
      tag: '',
      tint: [1, 0.5, 0],
      mode: 'once',
      target: null,
    });
    d.axis[0] = 9;
    expect(defaultProps(Spin).axis).toEqual([0, 1, 0]);
    expect(prop.number().default).toBe(0);
    expect(prop.boolean().default).toBe(false);
    expect(prop.vec3().default).toEqual([0, 0, 0]);
    expect(prop.color().default).toEqual([1, 1, 1]);
    expect(prop.enum(['a', 'b']).default).toBe('a');
  });

  it('gives inspector metadata in declaration order', () => {
    const m = propsMeta(Spin);
    expect(m.map((x) => x.key)).toEqual(['speed', 'axis', 'on', 'tag', 'tint', 'mode', 'target']);
    expect(m[0]).toEqual({
      key: 'speed',
      kind: 'number',
      label: 'Speed',
      default: 1,
      min: 0,
      max: 10,
      step: 0.1,
    });
    expect(m[1]!.label).toBe('axis');
    expect(m.find((x) => x.key === 'mode')!.options).toEqual(['loop', 'once', 'pingpong']);
    expect(m.find((x) => x.key === 'target')!.target).toEqual({ kind: 'entity' });
    expect(propsMeta(Follower)[0]!.target).toEqual({ kind: 'component', type: 'spin' });
  });

  it('checks stored data against the schema (missing keys take the default)', () => {
    expect(propsProblem(Spin, {})).toBeNull();
    expect(propsProblem(Spin, defaultProps(Spin))).toBeNull();
    expect(propsProblem(Spin, { speed: { param: 'audio.level' } })).toBeNull();
    expect(propsProblem(Spin, { target: 'cube' })).toBeNull();
    expect(propsProblem(Spin, { speed: 'fast' })).toMatch(/speed/);
    expect(propsProblem(Spin, { speed: 11 })).toMatch(/speed/);
    expect(propsProblem(Spin, { axis: [0, 1] })).toMatch(/axis/);
    expect(propsProblem(Spin, { on: 1 })).toMatch(/on/);
    expect(propsProblem(Spin, { tag: 3 })).toMatch(/tag/);
    expect(propsProblem(Spin, { mode: 'nope' })).toMatch(/mode/);
    expect(propsProblem(Spin, { target: 3 })).toMatch(/target/);
  });

  it('bridges to a scene registry component type', () => {
    const t = toComponentTypeDef(Spin, { owner: 'project', label: 'Spin' });
    expect(t.id).toBe('spin');
    expect(t.owner).toBe('project');
    expect(t.addable).toBe(true);
    expect(t.defaultData()).toEqual(defaultProps(Spin));
    expect(t.validate?.({ speed: 'x' })).toMatch(/speed/);
  });
});

describe('type inference', () => {
  it('infers runtime props and stored data types', () => {
    type P = Props<typeof Spin.props>;
    expectTypeOf<P['speed']>().toEqualTypeOf<number>();
    expectTypeOf<P['axis']>().toEqualTypeOf<Vec3>();
    expectTypeOf<P['on']>().toEqualTypeOf<boolean>();
    expectTypeOf<P['tag']>().toEqualTypeOf<string>();
    expectTypeOf<P['tint']>().toEqualTypeOf<Vec3>();
    expectTypeOf<P['mode']>().toEqualTypeOf<'loop' | 'once' | 'pingpong'>();
    expectTypeOf<P['target']>().toEqualTypeOf<EntityView | null>();
    type F = Props<typeof Follower.props>;
    expectTypeOf<F['spinner']>().toEqualTypeOf<ComponentHandle<typeof Spin.props> | null>();

    type D = PropsData<typeof Spin.props>;
    expectTypeOf<D['speed']>().toEqualTypeOf<Animatable<number>>();
    expectTypeOf<D['target']>().toEqualTypeOf<string | null>();
    expectTypeOf(defaultProps(Spin)).toEqualTypeOf<D>();
  });

  it('types the lifecycle hooks and reserves onTimeline / onSeek', () => {
    defineComponent({
      id: 'hooks',
      props: { n: prop.number() },
      onEnable: (self, ctx) => {
        expectTypeOf(self.props.n).toEqualTypeOf<number>();
        expectTypeOf(ctx).toEqualTypeOf<ScriptContext>();
      },
      fixedUpdate: (_self, ctx) => expectTypeOf(ctx.fixedDt).toEqualTypeOf<number>(),
      lateUpdate: (_self, ctx) => expectTypeOf(ctx.timeline.time).toEqualTypeOf<number>(),
      onDisable: () => {},
      onDestroy: () => {},
      onTimeline: (_self, t) => expectTypeOf(t).toEqualTypeOf<number>(),
      onSeek: (_self, t) => expectTypeOf(t).toEqualTypeOf<number>(),
    });
    // @ts-expect-error a prop that is not declared
    defineComponent({ id: 'bad', props: { n: prop.number() }, update: (self) => self.props.m });
    // @ts-expect-error no awake stage (decision 0022 B)
    defineComponent({ id: 'bad2', awake: () => {} });
    expect(true).toBe(true);
  });
});

describe('SB00: self.props writable, self.state typed', () => {
  it('types state from the initialiser; no state gives an empty object', () => {
    defineComponent({
      id: 'sb00',
      props: { speed: prop.number({ default: 1 }) },
      state: () => ({ n: 0, tag: 'a', last: null as Vec3 | null }),
      update(self) {
        expectTypeOf(self.state.n).toEqualTypeOf<number>();
        expectTypeOf(self.state.last).toEqualTypeOf<Vec3 | null>();
        self.state.n += 1;
        self.state.tag = 'b';
        // @ts-expect-error not the state's type
        self.state.n = 'x';
        // @ts-expect-error no such field
        void self.state.nope;
        self.props.speed = 2;
        // @ts-expect-error the prop's type
        self.props.speed = 'fast';
      },
    });
    defineComponent({
      id: 'sb00-plain',
      update(self) {
        expectTypeOf(self.state).toEqualTypeOf<Record<never, never>>();
        // @ts-expect-error no state declared
        void self.state.anything;
      },
    });
  });
});

describe('CA3 (0037 §6): events are called by event tracks', () => {
  it('defining events, onTimeline / onSeek / previewInEdit warns nothing', () => {
    const warn = vi
      .spyOn((globalThis as unknown as { console: { warn(m: string): void } }).console, 'warn')
      .mockImplementation(() => {});
    try {
      defineComponent({ id: 'ca3-warn', onTimeline: () => {}, events: { a: () => {} } });
      defineComponent({
        id: 'ca3-tl',
        onTimeline: () => {},
        onSeek: () => {},
        previewInEdit: true,
      });
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('an event handler takes (self, ctx, arg, info)', () => {
    const seen: unknown[] = [];
    const D = defineComponent({
      id: 'ca3-sig',
      events: {
        hit: (self, ctx, arg, info) => void seen.push(self.id, ctx.time, arg, info.tick),
      },
    });
    expect(Object.keys(D.events ?? {})).toEqual(['hit']);
  });

  it('refuses events that are not an object of functions', () => {
    expect(() =>
      defineComponent({ id: 'ca3-bad', events: { hit: 1 as unknown as () => void } }),
    ).toThrow(/ca3-bad: events\.hit must be a function/);
    expect(() =>
      defineComponent({ id: 'ca3-bad2', events: [] as unknown as Record<string, () => void> }),
    ).toThrow(/ca3-bad2: events must be an object/);
    expect(() => defineComponent({ id: 'ca3-bad3', events: { '': () => {} } })).toThrow(
      /ca3-bad3: an event name must be a non-empty string/,
    );
  });
});

describe('TL05: timeline hooks in defineComponent', () => {
  it('onTimeline / onSeek take (self, t, ctx); previewInEdit is kept', () => {
    const D = defineComponent({
      id: 'tl05-hooks',
      props: { k: prop.number({ default: 1 }) },
      previewInEdit: true,
      onTimeline: (self, t, ctx) => {
        expectTypeOf(t).toEqualTypeOf<number>();
        expectTypeOf(self.props.k).toEqualTypeOf<number>();
        expectTypeOf(ctx.timeline).toEqualTypeOf<ScriptTimeline>();
      },
      onSeek: (_self, t, ctx) => {
        expectTypeOf(t).toEqualTypeOf<number>();
        expectTypeOf(ctx.timeline.playing).toEqualTypeOf<boolean>();
      },
    });
    expect(D.previewInEdit).toBe(true);
    expect(typeof D.onTimeline).toBe('function');
  });

  it('VS1: state must be a function', () => {
    expect(() =>
      defineComponent({ id: 'vs1-bad', state: { n: 0 } as unknown as () => { n: number } }),
    ).toThrow(/vs1-bad: state must be a function/);
  });

  it('previewInEdit must be a boolean', () => {
    expect(() =>
      defineComponent({ id: 'tl05-bad', previewInEdit: 'yes' as unknown as boolean }),
    ).toThrow(/previewInEdit must be a boolean/);
  });
});
