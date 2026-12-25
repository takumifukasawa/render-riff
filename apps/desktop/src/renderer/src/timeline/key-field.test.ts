import { describe, expect, it } from 'vitest';
import {
  createSceneRegistry,
  registerComponentType,
  type Entity,
  type Scene,
  type ScenePath,
} from '@render-riff/scene';
import {
  createBindingResolver,
  createTimelineAsset,
  type ParamTrack,
  type PropertyClip,
  type PropertyTrack,
  type TimelineAsset,
} from '@render-riff/timeline';
import {
  applyValid,
  customEaseAsset,
  gestureAsset,
  key,
  retimedAsset,
  TPF,
} from './gesture-fixtures';
import {
  clipAtTick,
  fieldTrackIndex,
  fieldTrackIndexBuilds,
  keyFieldOps,
  markerField,
  markerState,
  type FieldTrackIndexInput,
  type KeyFieldInput,
  type MarkerEnv,
  type MarkerField,
} from './key-field';
import { MAX_LEFT_EXTENSION_KEYS, type RecordDirector } from './record';

/** TBK1 (decision 0032): key markers and click-to-key, the pure model. */

const registry = createSceneRegistry();
registerComponentType(registry, {
  id: 'spin',
  label: 'Spin',
  owner: 'project',
  addable: true,
  defaultData: () => ({ speed: 1 }),
  props: [
    { key: 'enabled', kind: 'boolean', label: 'Enabled', default: true },
    { key: 'speed', kind: 'number', label: 'Speed', default: 1 },
    { key: 'tint', kind: 'color', label: 'Tint', default: [1, 1, 1] },
  ],
});

const entity = (id: string, name: string, components: Entity['components'] = []): Entity =>
  ({
    id,
    name,
    parent: null,
    transform: { t: [1, 2, 3], r: [0, 90, 0], s: [1, 1, 1] },
    components,
  }) as unknown as Entity;

const cam = entity('e1', 'Cam', [
  { id: 'a', type: 'spin', data: { speed: 4, tint: [0.5, 0.25, 1] } },
] as Entity['components']);
const twin = entity('e2', 'Twin');
const scene = {
  entities: [cam, twin, entity('e3', 'Twin')],
} as unknown as Scene;
const resolver = createBindingResolver(scene, { bindings: {} });

const OK_ENV: MarkerEnv = {
  file: 'ok',
  outputLinked: true,
  directorProblem: null,
  clockRunning: false,
};

const T: ScenePath = ['transform', 't'];
const SPEED: ScenePath = ['components', 'a', 'data', 'speed'];
const TINT: ScenePath = ['components', 'a', 'data', 'tint'];

const fieldOf = (path: ScenePath, e: Entity = cam): MarkerField => {
  const f = markerField({ kind: 'path', entity: e, registry, path });
  if ('problem' in f) throw new Error(f.problem);
  return f;
};
const paramField = (param: string): MarkerField => {
  const f = markerField({ kind: 'param', param });
  if ('problem' in f) throw new Error(f.problem);
  return f;
};

const indexInput = (over: Partial<FieldTrackIndexInput> = {}): FieldTrackIndexInput => ({
  asset: gestureAsset(),
  resolver,
  entity: cam,
  directors: [],
  director: 'd1',
  file: 'main',
  ...over,
});

const stateAt = (
  asset: TimelineAsset,
  field: MarkerField,
  tick: number,
  env: MarkerEnv = OK_ENV,
  over: Partial<FieldTrackIndexInput> = {},
) => markerState(fieldTrackIndex(indexInput({ asset, ...over })), field, tick, env);

const keyInput = (over: Partial<KeyFieldInput> = {}): KeyFieldInput => ({
  index: indexInput(over.index ?? {}),
  field: fieldOf(T),
  tick: 4000 + 1200,
  action: 'add',
  shown: [7, 8, 9],
  ...over,
});

const clipOf = (a: TimelineAsset, trackId: string, clipId: string): PropertyClip =>
  (a.tracks.find((t) => t.id === trackId) as PropertyTrack).clips.find((c) => c.id === clipId)!;
const keysOf = (c: { curves: PropertyClip['curves'] }, id: string): [number, unknown][] => {
  const found = c.curves.find(
    (x) => `${'component' in x ? `${x.component}/` : ''}${x.property}:${x.channel ?? ''}` === id,
  );
  return found ? found.keys.map((k) => [k.tick, k.value]) : [];
};
const refs = (keys: readonly { trackId: string; clipId: string; curve: string; tick: number }[]) =>
  keys.map((k) => `${k.trackId}/${k.clipId}/${k.curve}@${k.tick}`);

function run(input: KeyFieldInput): { doc: TimelineAsset; keys: string[] } {
  const r = keyFieldOps(input);
  if (!r.ok) throw new Error(r.problem);
  return { doc: applyValid(input.index.asset, r.ops), keys: refs(r.keys) };
}

describe('clipAtTick: one rule [start, start + duration)', () => {
  const clips = [
    { id: 'a', start: 4000, duration: 8000 },
    { id: 'b', start: 12000, duration: 400 },
    { id: 'c', start: 20000, duration: 4000 },
  ];
  it('finds the clip holding the tick; the clip end belongs to the next clip or none', () => {
    expect(clipAtTick(clips, 3999)).toBeUndefined();
    expect(clipAtTick(clips, 4000)?.id).toBe('a');
    expect(clipAtTick(clips, 11999)?.id).toBe('a');
    expect(clipAtTick(clips, 12000)?.id).toBe('b'); // a's end, b's start
    expect(clipAtTick(clips, 12400)).toBeUndefined(); // b's end, a gap
    expect(clipAtTick(clips, 23999)?.id).toBe('c');
    expect(clipAtTick(clips, 24000)).toBeUndefined();
    expect(clipAtTick([], 0)).toBeUndefined();
  });
});

describe('markerField: which rows have a slot (D3, U4 b)', () => {
  it('recordable fields and params; nested / non-number props have none', () => {
    expect(fieldOf(T)).toMatchObject({ kind: 'path', key: 'transform.t', channels: 3 });
    expect(fieldOf(SPEED)).toMatchObject({ kind: 'path', key: 'spin/speed', channels: 0 });
    expect(paramField('fx.amount')).toMatchObject({ kind: 'param', key: 'param:fx.amount' });
    const nested = markerField({
      kind: 'path',
      entity: cam,
      registry,
      path: ['components', 'a', 'data', 'tint', 0, 1],
    });
    expect(nested).toHaveProperty('problem');
    const enabled = markerField({
      kind: 'path',
      entity: cam,
      registry,
      path: ['components', 'a', 'data', 'enabled'],
    });
    expect(enabled).toHaveProperty('problem');
  });
});

describe('fieldTrackIndex (D5: memoised per document)', () => {
  it('maps a field to its winning (later) track and params to their track', () => {
    const a = gestureAsset();
    a.tracks.push({
      id: 'mv2',
      kind: 'property',
      binding: 'Cam',
      clips: [
        {
          id: 'x',
          start: 0,
          duration: 1000,
          curves: [{ property: 'transform.t', channel: 2, keys: [key(0, 1)] }],
        },
      ],
    });
    const ix = fieldTrackIndex(indexInput({ asset: a }));
    expect(ix.tracks.get('transform.t')?.id).toBe('mv2');
    expect(ix.tracks.get('light/intensity')?.id).toBe('mv');
    expect(ix.tracks.get('param:post.bloom')?.id).toBe('p1');
    expect(ix.tracks.has('spin/speed')).toBe(false);
    expect(ix.newBinding).toEqual({ binding: 'Cam', trackId: null });
  });

  it('is rebuilt only for a new document (or other inputs), not per call', () => {
    const a = gestureAsset();
    const inp = indexInput({ asset: a });
    const n0 = fieldTrackIndexBuilds();
    const first = fieldTrackIndex(inp);
    expect(fieldTrackIndexBuilds()).toBe(n0 + 1);
    for (let i = 0; i < 10; i++) expect(fieldTrackIndex({ ...inp })).toBe(first);
    expect(fieldTrackIndexBuilds()).toBe(n0 + 1);
    // a scene update giving a new entity object with the same id / name: no rebuild
    expect(fieldTrackIndex({ ...inp, entity: { ...cam } as Entity })).toBe(first);
    expect(fieldTrackIndexBuilds()).toBe(n0 + 1);
    // a new document (every commit makes one): rebuilt once
    const b = applyValid(a, [{ op: 'set', path: ['duration'], value: 250_000 }]);
    const second = fieldTrackIndex({ ...inp, asset: b });
    expect(second).not.toBe(first);
    expect(fieldTrackIndexBuilds()).toBe(n0 + 2);
    expect(fieldTrackIndex({ ...inp, asset: b })).toBe(second);
    expect(fieldTrackIndexBuilds()).toBe(n0 + 2);
    // an equivalent resolver / directors built apart (a click's, the API's): the marker's entry hits
    const same = createBindingResolver(scene, { bindings: {} });
    expect(
      fieldTrackIndex({ ...inp, asset: b, resolver: same, directors: [...inp.directors] }),
    ).toBe(second);
    expect(fieldTrackIndexBuilds()).toBe(n0 + 2);
    // another resolver (other bindings): rebuilt
    fieldTrackIndex({
      ...inp,
      asset: b,
      resolver: createBindingResolver(scene, { bindings: { Other: cam.id } }),
    });
    expect(fieldTrackIndexBuilds()).toBe(n0 + 3);
  });
});

describe('markerState: the four states (U2 b)', () => {
  const a = gestureAsset();
  // mv / c1 [4000, 12000): x keys at rel 0 / 400 / 800 / 8000, y at 400; c2 [20000, 24000): x at 0
  it('untracked: no track has the field for the entity', () => {
    expect(stateAt(a, fieldOf(SPEED), 5200)).toMatchObject({
      state: 'untracked',
      blocked: null,
      action: 'add',
    });
  });
  it('animated: a track, no key at the tick on its channels (also outside every clip)', () => {
    expect(stateAt(a, fieldOf(T), 5200)).toMatchObject({ state: 'animated', action: 'add' });
    expect(stateAt(a, fieldOf(T), 14000)).toMatchObject({ state: 'animated', action: 'add' });
    expect(stateAt(a, fieldOf(T), 0)).toMatchObject({ state: 'animated' });
  });
  it('keyed: every channel the clip animates (x, y; z has no curve) keyed at the tick', () => {
    expect(stateAt(a, fieldOf(T), 4400)).toMatchObject({
      state: 'keyed',
      blocked: null,
      action: 'remove',
    });
    expect(stateAt(a, fieldOf(T), 20000)).toMatchObject({ state: 'keyed' }); // c2: x only
  });
  it('partial: some of the channels keyed (a tuple)', () => {
    expect(stateAt(a, fieldOf(T), 4000)).toMatchObject({ state: 'partial', action: 'add' });
    expect(stateAt(a, fieldOf(T), 4800)).toMatchObject({ state: 'partial' });
  });
  it('a one-channel row looks at its channel only', () => {
    expect(stateAt(a, fieldOf(['transform', 't', 0]), 4000)).toMatchObject({ state: 'keyed' });
    expect(stateAt(a, fieldOf(['transform', 't', 1]), 4000)).toMatchObject({
      state: 'animated',
    });
  });
  it('tick == clip end is outside the clip (animated), the same rule as the op', () => {
    // c1 ends at 12000 and x has a key at rel 8000 = the clip end
    expect(stateAt(a, fieldOf(T), 12000)).toMatchObject({ state: 'animated' });
  });
  it('a key off the frame grid is not at the key tick: animated', () => {
    const b = gestureAsset();
    const c1 = (b.tracks[0] as PropertyTrack).clips[0]!;
    c1.curves[0]!.keys.splice(3, 0, key(1210, 9));
    c1.curves[1]!.keys.push(key(1210, 9));
    expect(stateAt(b, fieldOf(T), 5200)).toMatchObject({ state: 'animated', action: 'add' });
  });
  it('param rows: keyed / animated on the param track', () => {
    expect(stateAt(a, paramField('post.bloom'), 0)).toMatchObject({
      state: 'keyed',
      action: 'remove',
    });
    expect(stateAt(a, paramField('post.bloom'), 400)).toMatchObject({ state: 'animated' });
  });
  it('a token per (state, flag, tip part) for the selector', () => {
    const s1 = stateAt(a, fieldOf(T), 4400);
    const s2 = stateAt(a, fieldOf(T), 4400);
    expect(s1.token).toBe(s2.token);
    expect(stateAt(a, fieldOf(T), 4000).token).not.toBe(s1.token);
    expect(stateAt(a, fieldOf(T), 4400, { ...OK_ENV, clockRunning: true }).token).not.toBe(
      s1.token,
    );
  });
});

describe('markerState: blocked reasons (persistent, first wins)', () => {
  const a = gestureAsset();
  const blocked = (s: ReturnType<typeof markerState>) => [s.blocked?.reason, s.blocked?.text];
  it('file not loaded (no index) / bad file / no output link / director problem', () => {
    expect(markerState(null, fieldOf(T), 4400, { ...OK_ENV, file: 'not-loaded' })).toMatchObject({
      state: 'untracked',
      action: null,
      blocked: { reason: 'not-loaded' },
    });
    expect(blocked(stateAt(a, fieldOf(T), 4400, { ...OK_ENV, file: 'bad-file' }))[0]).toBe(
      'bad-file',
    );
    expect(blocked(stateAt(a, fieldOf(T), 4400, { ...OK_ENV, outputLinked: false }))[0]).toBe(
      'no-output',
    );
    expect(
      blocked(stateAt(a, fieldOf(T), 4400, { ...OK_ENV, directorProblem: 'director d1 is off' })),
    ).toEqual(['director', 'director d1 is off']);
  });
  it('binding problem (D22): an untracked field of an entity the name cannot bind', () => {
    const s = markerState(
      fieldTrackIndex(indexInput({ asset: a, entity: twin })),
      fieldOf(T, twin),
      4400,
      OK_ENV,
    );
    expect(s.state).toBe('untracked');
    expect(s.blocked?.reason).toBe('binding');
    expect(s.blocked?.text).toMatch(/make the name unique or add a director binding/);
  });
  it('later director holds the field (D23), with its text; an earlier one only adds a tip (D8)', () => {
    const other = gestureAsset();
    const later: RecordDirector = {
      id: 'd2',
      enabled: true,
      file: 'other',
      asset: other,
      resolver,
    };
    const me: RecordDirector = { id: 'd1', enabled: true, file: 'main', asset: a, resolver };
    const s = stateAt(a, fieldOf(T), 4400, OK_ENV, { directors: [me, later] });
    expect(s.blocked?.reason).toBe('later-director');
    expect(s.blocked?.text).toBe(
      'a later director (d2, timeline other, track mv) holds this field; edit it there',
    );
    expect(s.action).toBeNull();
    // disabled / same file / unloaded later directors are skipped
    for (const d of [
      { ...later, enabled: false },
      { ...later, file: 'main' },
      { ...later, asset: null },
    ])
      expect(stateAt(a, fieldOf(T), 4400, OK_ENV, { directors: [me, d] }).blocked).toBeNull();
    // earlier director: allowed, the tip says so
    const e = stateAt(a, fieldOf(T), 4400, OK_ENV, { directors: [later, me] });
    expect(e).toMatchObject({ state: 'keyed', blocked: null, alsoHeldBy: 'd2' });
  });
  it('param tracks get the same later / earlier director check (D23 / D8, TBK2)', () => {
    const later: RecordDirector = {
      id: 'd2',
      enabled: true,
      file: 'other',
      asset: gestureAsset(),
      resolver,
    };
    const me: RecordDirector = { id: 'd1', enabled: true, file: 'main', asset: a, resolver };
    const s = stateAt(a, paramField('post.bloom'), 0, OK_ENV, { directors: [me, later] });
    expect(s.blocked).toEqual({
      reason: 'later-director',
      text: 'a later director (d2, timeline other, track p1) holds this field; edit it there',
    });
    expect(s.action).toBeNull();
    // a param this file has no track for is still blocked by the later one first
    const noTrack = { ...later, asset: gestureAsset() };
    expect(
      stateAt(createTimelineAsset(24000), paramField('post.bloom'), 0, OK_ENV, {
        directors: [me, noTrack],
      }).blocked?.reason,
    ).toBe('later-director');
    const e = stateAt(a, paramField('post.bloom'), 0, OK_ENV, { directors: [later, me] });
    expect(e).toMatchObject({ blocked: null, alsoHeldBy: 'd2' });
    for (const action of ['add', 'remove'] as const)
      expect(
        keyFieldOps(
          keyInput({
            index: indexInput({ asset: a, directors: [me, later] }),
            field: paramField('post.bloom'),
            action,
            tick: 0,
            shown: 1,
          }),
        ),
      ).toMatchObject({ ok: false, reason: 'later-director' });
  });
  it('script-driven field, clock running (document-only state), param without a track', () => {
    expect(
      markerState(fieldTrackIndex(indexInput({ asset: a })), fieldOf(T), 4400, {
        ...OK_ENV,
        scriptDriven: true,
      }).blocked?.reason,
    ).toBe('script-driven');
    const running = stateAt(a, fieldOf(T), 4400, { ...OK_ENV, clockRunning: true });
    expect(running).toMatchObject({
      state: 'animated',
      action: null,
      blocked: { reason: 'clock-running', text: 'pause to key' },
    });
    expect(stateAt(a, fieldOf(SPEED), 4400, { ...OK_ENV, clockRunning: true }).state).toBe(
      'untracked',
    );
    expect(stateAt(a, paramField('fx.none'), 0)).toMatchObject({
      state: 'untracked',
      blocked: { reason: 'param-no-track', text: 'add it with + Track › Scene params' },
    });
  });
  it('the order: file > output > director > binding > later > script > clock > param', () => {
    const s = stateAt(a, fieldOf(T), 4400, {
      file: 'bad-file',
      outputLinked: false,
      directorProblem: 'x',
      clockRunning: true,
      scriptDriven: true,
    });
    expect(s.blocked?.reason).toBe('bad-file');
    const t = stateAt(a, fieldOf(T), 4400, {
      ...OK_ENV,
      clockRunning: true,
      scriptDriven: true,
    });
    expect(t.blocked?.reason).toBe('script-driven');
  });
});

describe('keyFieldOps add (U2 b, U1 a values)', () => {
  it('untracked: a new track `<binding>.<prop>` keying every channel with the shown value', () => {
    const r = run(keyInput({ field: fieldOf(TINT), tick: 5200, shown: [0.5, 0.25, 1] }));
    const t = r.doc.tracks.find((x) => x.id === 'Cam.tint') as PropertyTrack;
    expect(t.binding).toBe('Cam');
    expect(t.clips[0]).toMatchObject({ start: 0, duration: r.doc.duration });
    expect(keysOf(t.clips[0]!, 'spin/tint:0')).toEqual([[5200, 0.5]]);
    expect(keysOf(t.clips[0]!, 'spin/tint:2')).toEqual([[5200, 1]]);
    expect(stateAt(r.doc, fieldOf(TINT), 5200).state).toBe('keyed');
    const one = run(keyInput({ field: fieldOf(SPEED), tick: 5200, shown: 4 }));
    expect(keysOf(clipOf(one.doc, 'Cam.speed', 'Cam.speed.clip'), 'spin/speed:')).toEqual([
      [5200, 4],
    ]);
  });

  it('animated: keys the channels the clip animates (not z), each at its curve value', () => {
    const a = gestureAsset();
    const r = keyFieldOps(keyInput({ index: indexInput({ asset: a }) }));
    if (!r.ok) throw new Error(r.problem);
    expect(r).toMatchObject({ action: 'add', tick: 5200, frame: 13, easeRemoved: null });
    expect(refs(r.keys)).toEqual(['mv/c1/transform.t:0@1200', 'mv/c1/transform.t:1@1200']);
    const doc = applyValid(a, r.ops);
    const c = clipOf(doc, 'mv', 'c1');
    const x = keysOf(c, 'transform.t:0').find((k) => k[0] === 1200)![1] as number;
    expect(x).toBeCloseTo(2 + 400 / 7200, 6); // linear between (800, 2) and (8000, 3)
    expect(keysOf(c, 'transform.t:1')).toEqual([
      [400, 5],
      [1200, 5],
    ]);
    expect(keysOf(c, 'transform.t:2')).toEqual([]);
    expect(stateAt(doc, fieldOf(T), 5200).state).toBe('keyed');
  });

  it('partial: keys only the missing channels (a keyed channel is skipped, never updated)', () => {
    const r = run(keyInput({ tick: 4000 }));
    expect(r.keys).toEqual(['mv/c1/transform.t:1@0']);
    expect(keysOf(clipOf(r.doc, 'mv', 'c1'), 'transform.t:0')[0]).toEqual([0, 0]);
    expect(keysOf(clipOf(r.doc, 'mv', 'c1'), 'transform.t:1')[0]).toEqual([0, 5]);
  });

  it('add on keyed: a no-op (no ops, never a removal)', () => {
    const r = keyFieldOps(keyInput({ tick: 4400 }));
    expect(r).toMatchObject({ ok: true, ops: [], keys: [], note: 'already keyed' });
  });

  it('replace (a given value, 0032 D13): keys the value as is, an existing key gets it', () => {
    const r = run(keyInput({ tick: 4400, replace: true, shown: [7, 8, 9] }));
    expect(r.keys).toEqual(['mv/c1/transform.t:0@400', 'mv/c1/transform.t:1@400']);
    const c = clipOf(r.doc, 'mv', 'c1');
    expect(keysOf(c, 'transform.t:0').find((k) => k[0] === 400)![1]).toBe(7);
    expect(keysOf(c, 'transform.t:1').find((k) => k[0] === 400)![1]).toBe(8);
    expect(keysOf(c, 'transform.t:2')).toEqual([]); // U2 b: z is not pinned
    // an animated tick: the given value, not the curve value
    const a = run(keyInput({ tick: 5200, replace: true, shown: [7, 8, 9] }));
    expect(keysOf(clipOf(a.doc, 'mv', 'c1'), 'transform.t:0').find((k) => k[0] === 1200)![1]).toBe(
      7,
    );
  });

  it('a one-channel row keys its channel only', () => {
    const r = run(keyInput({ field: fieldOf(['transform', 't', 1]), tick: 5200, shown: 8 }));
    expect(r.keys).toEqual(['mv/c1/transform.t:1@1200']);
  });

  it('off-grid key: a second key at the frame (0031 D26)', () => {
    const a = gestureAsset();
    (a.tracks[0] as PropertyTrack).clips[0]!.curves[0]!.keys.splice(3, 0, key(1210, 9));
    const r = run(keyInput({ index: indexInput({ asset: a }) }));
    const ticks = keysOf(clipOf(r.doc, 'mv', 'c1'), 'transform.t:0').map((k) => k[0]);
    expect(ticks).toEqual([0, 400, 800, 1200, 1210, 8000]);
  });

  it('outside every clip, after one: extend-end with the ease out removed (M2), shown value', () => {
    const a = gestureAsset();
    const r = keyFieldOps(keyInput({ index: indexInput({ asset: a }), tick: 14000 }));
    if (!r.ok) throw new Error(r.problem);
    expect(r.easeRemoved).toBe('out');
    const c = clipOf(applyValid(a, r.ops), 'mv', 'c1');
    expect(c.duration).toBe(14400 - 4000);
    expect(c.easeOut).toBeUndefined();
    expect(c.easeIn).toEqual({ ticks: 800, ease: 'quadIn' });
    expect(keysOf(c, 'transform.t:0').at(-1)).toEqual([10000, 7]);
    expect(keysOf(c, 'transform.t:1').at(-1)).toEqual([10000, 8]);
    expect(keysOf(c, 'transform.t:2')).toEqual([]);
  });

  it('tick == clip end: extend-end; a key already at the old end is kept, not updated', () => {
    const a = gestureAsset();
    const r = keyFieldOps(keyInput({ index: indexInput({ asset: a }), tick: 12000 }));
    if (!r.ok) throw new Error(r.problem);
    expect(refs(r.keys)).toEqual(['mv/c1/transform.t:1@8000']);
    const doc = applyValid(a, r.ops);
    const c = clipOf(doc, 'mv', 'c1');
    expect(c.duration).toBe(8400);
    expect(keysOf(c, 'transform.t:0').at(-1)).toEqual([8000, 3]); // kept
    expect(keysOf(c, 'transform.t:1').at(-1)).toEqual([8000, 8]); // shown value
    expect(stateAt(doc, fieldOf(T), 12000).state).toBe('keyed');
  });

  it('before the first clip: extend-start, keys shifted, ease in removed (M2)', () => {
    const a = gestureAsset();
    const r = keyFieldOps(keyInput({ index: indexInput({ asset: a }), tick: 2000 }));
    if (!r.ok) throw new Error(r.problem);
    expect(r.easeRemoved).toBe('in');
    const c = clipOf(applyValid(a, r.ops), 'mv', 'c1');
    expect(c).toMatchObject({ start: 2000, duration: 10000 });
    expect(c.easeIn).toBeUndefined();
    expect(keysOf(c, 'transform.t:0').map((k) => k[0])).toEqual([0, 2000, 2400, 2800, 10000]);
    expect(keysOf(c, 'transform.t:0')[0]).toEqual([0, 7]);
    expect(keysOf(c, 'transform.t:1')).toEqual([
      [0, 8],
      [2400, 5],
    ]);
    expect(keysOf(c, 'light/intensity:').map((k) => k[0])).toEqual([2000]); // shifted, not keyed
  });

  it('before a clip with too many keys: a gap clip [0, next start) holding only the new keys', () => {
    const a = gestureAsset();
    const c1 = (a.tracks[0] as PropertyTrack).clips[0]!;
    c1.curves[0]!.keys = Array.from({ length: MAX_LEFT_EXTENSION_KEYS + 1 }, (_, i) => key(i, i));
    const r = keyFieldOps(keyInput({ index: indexInput({ asset: a }), tick: 2000 }));
    if (!r.ok) throw new Error(r.problem);
    expect(r.easeRemoved).toBeNull();
    const doc = applyValid(a, r.ops);
    const t = doc.tracks[0] as PropertyTrack;
    expect(t.clips.map((c) => [c.id, c.start, c.duration])).toEqual([
      ['mv.clip', 0, 4000],
      ['c1', 4000, 8000],
      ['c2', 20000, 4000],
    ]);
    // no curve of the field in the new clip: the channels the track animates (x, y)
    expect(keysOf(t.clips[0]!, 'transform.t:0')).toEqual([[2000, 7]]);
    expect(keysOf(t.clips[0]!, 'transform.t:1')).toEqual([[2000, 8]]);
    expect(keysOf(t.clips[0]!, 'transform.t:2')).toEqual([]);
  });

  it('param track: keys at the curve value; no track is refused (U4 b)', () => {
    const a = gestureAsset();
    const r = keyFieldOps(
      keyInput({
        index: indexInput({ asset: a }),
        field: paramField('post.bloom'),
        tick: 400,
        shown: 99,
      }),
    );
    if (!r.ok) throw new Error(r.problem);
    const doc = applyValid(a, r.ops);
    const p = doc.tracks.find((t) => t.id === 'p1') as ParamTrack;
    expect(p.clips[0]!.curves[0]!.keys.map((k) => [k.tick, k.value])).toEqual([
      [0, 0],
      [400, 0.05],
      [8000, 1],
    ]);
    expect(keyFieldOps(keyInput({ field: paramField('fx.none'), shown: 1 }))).toMatchObject({
      ok: false,
      reason: 'param-no-track',
      problem: 'add it with + Track › Scene params',
    });
  });

  it('D22: an unbindable entity makes no track; D23: a later director refuses', () => {
    expect(
      keyFieldOps(keyInput({ index: indexInput({ entity: twin }), field: fieldOf(T, twin) })),
    ).toMatchObject({ ok: false, reason: 'binding' });
    const later: RecordDirector = {
      id: 'd2',
      enabled: true,
      file: 'other',
      asset: gestureAsset(),
      resolver,
    };
    const me: RecordDirector = { id: 'd1', enabled: true, file: 'main', asset: null, resolver };
    for (const action of ['add', 'remove'] as const)
      expect(
        keyFieldOps(
          keyInput({ index: indexInput({ directors: [me, later] }), action, tick: 4400 }),
        ),
      ).toMatchObject({ ok: false, reason: 'later-director' });
  });

  it('the tick follows D1 (frame, clamped to the last frame)', () => {
    const a = gestureAsset();
    const r = keyFieldOps(keyInput({ index: indexInput({ asset: a }), tick: a.duration + 999 }));
    if (!r.ok) throw new Error(r.problem);
    expect(r.tick).toBe(a.duration - TPF);
    const s = keyFieldOps(keyInput({ index: indexInput({ asset: a }), tick: 5190 }));
    expect(s.ok && s.tick).toBe(5200);
  });

  it('a missing shown value for a channel without a curve value is refused', () => {
    expect(keyFieldOps(keyInput({ field: fieldOf(SPEED), shown: null }))).toMatchObject({
      ok: false,
      reason: 'value',
    });
  });
});

describe('keyFieldOps remove (U3 a)', () => {
  it('removes the field keys at the tick; an emptied curve stays as an empty channel (UX4)', () => {
    const a = gestureAsset();
    const r = keyFieldOps(
      keyInput({ index: indexInput({ asset: a }), action: 'remove', tick: 4400 }),
    );
    if (!r.ok) throw new Error(r.problem);
    expect(refs(r.keys)).toEqual(['mv/c1/transform.t:0@400', 'mv/c1/transform.t:1@400']);
    const c = clipOf(applyValid(a, r.ops), 'mv', 'c1');
    expect(keysOf(c, 'transform.t:0').map((k) => k[0])).toEqual([0, 800, 8000]);
    expect(c.curves.find((x) => !('component' in x) && x.channel === 1)?.keys).toEqual([]);
  });
  it('the last key of the field: the empty curve, clip and track stay (UX4)', () => {
    const a = gestureAsset();
    const doc = run(
      keyInput({ index: indexInput({ asset: a }), action: 'remove', tick: 20000 }),
    ).doc;
    const t = doc.tracks.find((x) => x.id === 'mv') as PropertyTrack;
    expect(t.clips.find((c) => c.id === 'c2')).toMatchObject({
      curves: [{ property: 'transform.t', channel: 0, keys: [] }],
    });
  });
  it('partial: removes the keyed channels only', () => {
    const r = run(keyInput({ action: 'remove', tick: 4000 }));
    expect(r.keys).toEqual(['mv/c1/transform.t:0@0']);
  });
  it('param key removal', () => {
    const r = run(keyInput({ field: paramField('post.bloom'), action: 'remove', tick: 0 }));
    expect(r.keys).toEqual(['p1/pc/:@0']);
  });
  it('no key at the tick (also untracked / off-grid / clip end) is refused', () => {
    for (const [field, tick] of [
      [fieldOf(T), 5200],
      [fieldOf(T), 12000],
      [fieldOf(SPEED), 5200],
    ] as const)
      expect(keyFieldOps(keyInput({ field, action: 'remove', tick }))).toMatchObject({
        ok: false,
        reason: 'no-key',
        problem: `no key at f${tick / TPF}`,
      });
  });
});

describe('LS2c: the marker and keyFieldOps in a clip with loop / speed', () => {
  it('keyed / partial at the playhead read the key at u = r·speed', () => {
    const a = retimedAsset({ speed: 2 });
    expect(stateAt(a, fieldOf(T), 4200)).toMatchObject({ state: 'keyed' }); // u 400: x and y
    expect(stateAt(a, fieldOf(T), 4400)).toMatchObject({ state: 'partial' }); // u 800: x only
    expect(stateAt(a, fieldOf(T), 4000 + 1200)).toMatchObject({ state: 'animated' }); // u 2400
  });

  it('a looped clip: a later cycle shows the first-cycle key as keyed', () => {
    const a = retimedAsset({ loop: { ticks: 800 } });
    expect(stateAt(a, fieldOf(T), 4000 + 1200)).toMatchObject({ state: 'keyed' }); // u 400
  });

  it('add keys at u with the value the curve shows there; remove takes the keys at u', () => {
    const a = retimedAsset({ loop: { ticks: 600 } });
    const r = run(keyInput({ index: indexInput({ asset: a }), tick: 4800 }));
    expect(r.keys).toEqual(['mv/c1/transform.t:0@200', 'mv/c1/transform.t:1@200']);
    expect(keysOf(clipOf(r.doc, 'mv', 'c1'), 'transform.t:0')).toContainEqual([200, 0.5]);
    const b = retimedAsset({ loop: { ticks: 800 } });
    const del = run(keyInput({ index: indexInput({ asset: b }), tick: 5200, action: 'remove' }));
    expect(del.keys).toEqual(['mv/c1/transform.t:0@400', 'mv/c1/transform.t:1@400']);
  });
});

describe('second ids of a param (FU3 `aliasOf`): one track, one marker', () => {
  const OWN = 'vfx.cloud.throttle';
  const OLD = 'vfx.free-particles.throttle';
  const aliases = new Map([[OLD, OWN]]);
  const withTrack = (param: string): TimelineAsset => {
    const a = gestureAsset();
    const t = a.tracks.find((x) => x.id === 'p1') as ParamTrack;
    a.tracks = [{ ...t, param }];
    return a;
  };
  const start = (a: TimelineAsset) => (a.tracks[0] as ParamTrack).clips[0]!.start;

  it('a track on the second id is the track of the param', () => {
    const a = withTrack(OLD);
    const at = (x?: ReadonlyMap<string, string>) =>
      stateAt(a, paramField(OWN), start(a), OK_ENV, x ? { aliases: x } : {});
    expect(at().state).toBe('untracked');
    expect(at(aliases).state).not.toBe('untracked');
    expect(at(aliases).blocked).toBeNull();
    // a row that asks by the second id finds a track on the param's own id
    const own = withTrack(OWN);
    expect(stateAt(own, paramField(OLD), start(own), OK_ENV, { aliases }).state).not.toBe(
      'untracked',
    );
  });

  it('a click keys and removes on that track: no second track', () => {
    const a = withTrack(OLD);
    const tick = start(a) + 5 * TPF;
    const op = (asset: TimelineAsset, action: 'add' | 'remove') =>
      keyFieldOps({
        index: indexInput({ asset, aliases }),
        field: paramField(OWN),
        tick,
        action,
        shown: 0.5,
      });
    const add = op(a, 'add');
    if (!add.ok) throw new Error(add.problem);
    expect(add.trackId).toBe('p1');
    const keyed = applyValid(a, add.ops);
    expect(keyed.tracks.map((t) => (t as ParamTrack).param)).toEqual([OLD]);
    expect(stateAt(keyed, paramField(OWN), tick, OK_ENV, { aliases }).state).toBe('keyed');
    const remove = op(keyed, 'remove');
    if (!remove.ok) throw new Error(remove.problem);
    expect(remove.keys.map((k) => k.trackId)).toEqual(['p1']);
  });

  it('a later director holding the second id blocks the marker', () => {
    const other: RecordDirector = {
      id: 'd2',
      enabled: true,
      file: 'other',
      asset: withTrack(OLD),
      resolver,
    };
    const me: RecordDirector = { ...other, id: 'd1', file: 'main', asset: gestureAsset() };
    const m = stateAt(gestureAsset(), paramField(OWN), 0, OK_ENV, {
      aliases,
      directors: [me, other],
    });
    expect(m.blocked?.reason).toBe('later-director');
  });

  it('new second ids (the first entity changed) rebuild the index of the same document', () => {
    const a = withTrack(OLD);
    const f = paramField('vfx.other.throttle');
    expect(stateAt(a, f, start(a), OK_ENV, { aliases }).state).toBe('untracked');
    const moved = new Map([[OLD, 'vfx.other.throttle']]);
    expect(stateAt(a, f, start(a), OK_ENV, { aliases: moved }).state).not.toBe('untracked');
  });
});

describe('TF1: custom easings', () => {
  it('a marker key in a custom-ease segment takes the value the evaluator shows', () => {
    const a = customEaseAsset();
    const r = run(keyInput({ index: indexInput({ asset: a }), tick: 4000, shown: [0, 0, 0] }));
    const c = clipOf(r.doc, 'mv', 'c1');
    expect(keysOf(c, 'transform.t:0')).toContainEqual([4000, 0]);
    expect(keysOf(c, 'transform.t:1')).toContainEqual([4000, 0]);
  });
});
