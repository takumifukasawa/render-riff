/**
 * SA02 (decision 0022 A / B): `defineComponent` and the props schema builders. Runtime checks
 * (defaults, inspector metadata, validation) and type tests (`expectTypeOf` / `@ts-expect-error`
 * are checked by `tsc` in the package typecheck).
 */
import { describe, expect, expectTypeOf, it } from 'vitest';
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
  type ComponentSelf,
  type Props,
  type PropsData,
  type ScriptContext,
  type Vec3,
} from './index';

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
    expectTypeOf<P['target']>().toEqualTypeOf<import('./types').Entity | null>();
    type F = Props<typeof Follower.props>;
    expectTypeOf<F['spinner']>().toEqualTypeOf<ComponentSelf<typeof Spin.props> | null>();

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
