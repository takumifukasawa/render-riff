// VX3b: `vfx.sample` over a fake layer and a fake clock: opening, waiting, the 2 s expiry per lane,
// reselect, stopped time, the numbers in JSON and the refusals.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LaneProbeResult, ProbeRow } from '@render-riff/vfx';
import type { SceneSystemsSource } from '../scene/scene-systems';
import { createLaneSampler, sampleLane } from './lane-sample';
import type { AppVfxLayer } from './vfx-layer';

type FakeLane = {
  effect: string;
  alive: number;
  running: boolean;
  stride: number | null;
  sets: (number | 'off')[];
  revision: number;
  result: LaneProbeResult;
};
type FakeLayer = { lanes: Map<string, FakeLane> };
const lanesOf = (l: unknown) => (l as FakeLayer).lanes;

vi.mock('@render-riff/vfx', async (importActual) => ({
  ...(await importActual<typeof import('@render-riff/vfx')>()),
  laneDefVfxLayer: (l: unknown, id: string) => ({ id: lanesOf(l).get(id)!.effect }),
  laneIdsVfxLayer: (l: unknown) => [...lanesOf(l).keys()],
  laneProbeVfxLayer: (l: unknown, id: string) => lanesOf(l).get(id)!.result,
  laneRunningVfxLayer: (l: unknown, id: string) => lanesOf(l).get(id)!.running,
  rebuildStateVfxLayer: (l: unknown, id: string) => ({ revision: lanesOf(l).get(id)!.revision }),
  statsVfxLayer: (l: unknown) =>
    [...lanesOf(l)].map(([id, x]) => ({ id, alive: x.alive, capacity: 6400 })),
  setLaneProbeVfxLayer: (l: unknown, id: string, on: boolean, o: { stride?: number } = {}) => {
    const x = lanesOf(l).get(id)!;
    x.stride = on ? o.stride! : null;
    x.sets.push(on ? o.stride! : 'off');
    if (!on) x.result = { status: 'off' };
    else if (x.result.status === 'off') x.result = { status: 'preparing' };
  },
}));

const lane = (o: Partial<FakeLane> = {}): FakeLane => ({
  effect: 'fx',
  alive: 3200,
  running: true,
  stride: null,
  sets: [],
  revision: 1,
  result: { status: 'off' },
  ...o,
});
const row = (o: Partial<ProbeRow> = {}): ProbeRow => ({
  slot: 0,
  state: 'alive',
  born: null,
  position: [1, 2, 3],
  velocity: [0, 0, 0],
  age: 0.5,
  lifetime: 2,
  color: [1, 1, 1, 1],
  size: 1,
  random: 0.25,
  user: [0, 0, 0, 0],
  values: [],
  ...o,
});
const table = (frame: number, stride: number, o: Partial<ProbeRow> = {}, revision = 2) =>
  ({
    status: 'ok',
    revision,
    frame,
    alive: 3200,
    capacity: 6400,
    stride,
    columns: [{ stage: 'update', id: 'fade' }],
    rows: [row(o)],
  }) as LaneProbeResult;

const scene = (...entities: object[]): SceneSystemsSource => ({
  scene: { version: 8, entities } as never,
  runtime: { version: 8, entities: [] } as never,
  revision: 1,
  source: 'editor',
});
const particles = (id: string, data: object) => ({
  id,
  components: [{ id: 'c', type: 'particles', data }],
});

function setup(lanes: Record<string, FakeLane>, src: SceneSystemsSource | null = null) {
  const layer: FakeLayer = { lanes: new Map(Object.entries(lanes)) };
  const cur = { layer: layer as FakeLayer | null };
  const self = createLaneSampler({
    layer: () => cur.layer as unknown as AppVfxLayer | null,
    scene: () => src,
  });
  const ask = (entity: string, o: { reselect?: boolean; wait?: boolean } = {}) =>
    sampleLane(self, { entity, reselect: o.reselect ?? false, wait: o.wait ?? true });
  return { self, ask, cur, layer };
}
/** Whether `p` is settled after `ms`. */
async function after<T>(p: Promise<T>, ms: number): Promise<T | 'pending'> {
  p.catch(() => {});
  await vi.advanceTimersByTimeAsync(ms);
  return Promise.race([p, Promise.resolve('pending' as const)]);
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('sampleLane', () => {
  it('the first call opens the probe, waits for its rows and answers them', async () => {
    const a = lane();
    const t = setup({ a });
    const p = t.ask('a');
    expect(await after(p, 100)).toBe('pending');
    expect(a.sets).toEqual([100]); // alive / 32
    a.result = { status: 'waiting' };
    expect(await after(p, 100)).toBe('pending');
    a.result = table(7, 100, { values: [0.5] });
    expect(await after(p, 20)).toMatchObject({
      entity: 'a',
      lane: 'a',
      status: 'ok',
      running: true,
      revision: 2,
      frame: 7,
      alive: 3200,
      capacity: 6400,
      stride: 100,
      columns: [{ stage: 'update', id: 'fade' }],
      rows: [{ slot: 0, position: [1, 2, 3], values: [0.5] }],
    });
  });

  it('wait: false answers at once: preparing, then the latest rows', async () => {
    const a = lane();
    const t = setup({ a });
    expect(await t.ask('a', { wait: false })).toMatchObject({
      status: 'preparing',
      frame: null,
      stride: null,
      columns: [],
      rows: [],
    });
    a.result = table(7, 100);
    expect(await t.ask('a', { wait: false })).toMatchObject({ status: 'ok', frame: 7 });
  });

  it('closes 2 s after the last call, per lane', async () => {
    const a = lane();
    const b = lane();
    const t = setup({ a, b });
    await t.ask('a', { wait: false });
    await t.ask('b', { wait: false });
    for (let i = 0; i < 12; i++) {
      await vi.advanceTimersByTimeAsync(250);
      await t.ask('a', { wait: false }); // the panel at 4 Hz
    }
    expect(b.sets).toEqual([100, 'off']);
    expect(a.sets).toEqual([100]);
    await vi.advanceTimersByTimeAsync(1000);
    await t.ask('a', { wait: false }); // another caller of the same lane
    await vi.advanceTimersByTimeAsync(1999);
    expect(a.sets).toEqual([100]);
    await vi.advanceTimersByTimeAsync(1);
    expect(a.sets).toEqual([100, 'off']);
    expect(t.self.open.size).toBe(0);
  });

  it('a waiting call keeps the probe open, and is bounded; then it expires too', async () => {
    const a = lane();
    const t = setup({ a });
    const p = t.ask('a');
    expect(await after(p, 4900)).toBe('pending');
    expect(a.sets).toEqual([100]);
    expect(await after(p, 200)).toMatchObject({ status: 'preparing', rows: [] });
    await vi.advanceTimersByTimeAsync(2000);
    expect(a.sets).toEqual([100, 'off']);
  });

  it('time stopped / asleep: waiting with running false, well before the timeout', async () => {
    const a = lane({ running: false });
    const t = setup({ a });
    for (const status of ['preparing', 'waiting'] as const) {
      const p = t.ask('a'); // without frames the kernels never switch: preparing for ever
      a.result = { status };
      expect(await after(p, 1100)).toMatchObject({ status: 'waiting', running: false, rows: [] });
    }
  });

  it('rows from before the opening are not the answer', async () => {
    const a = lane();
    const t = setup({ a });
    await t.ask('a', { wait: false });
    await vi.advanceTimersByTimeAsync(2000);
    // reopened before the lane left the probe kernels: the engine still has the last rows
    a.result = { status: 'off' };
    const set = a.sets.push.bind(a.sets);
    a.sets.push = (...v) => {
      a.result = table(7, 100);
      return set(...v);
    };
    const p = t.ask('a');
    expect(await after(p, 50)).toBe('pending');
    a.result = table(9, 100);
    expect(await after(p, 20)).toMatchObject({ status: 'ok', frame: 9 });
  });

  it('reselect moves the rows to the particles alive now and waits for them', async () => {
    const a = lane();
    const t = setup({ a });
    await t.ask('a', { wait: false });
    a.result = table(7, 100);
    a.alive = 320;
    expect(await t.ask('a')).toMatchObject({ frame: 7, stride: 100 }); // rows stay
    const p = t.ask('a', { reselect: true });
    expect(await after(p, 50)).toBe('pending');
    expect(a.sets).toEqual([100, 10]);
    a.result = table(8, 100); // a copy that was on its way
    expect(await after(p, 50)).toBe('pending');
    a.result = table(20, 10);
    expect(await after(p, 20)).toMatchObject({ frame: 20, stride: 10 });
    expect(await t.ask('a', { reselect: true })).toMatchObject({ frame: 20 }); // nothing to move
  });

  it('unsupported and failed answer at once with the reason', async () => {
    const a = lane();
    const t = setup({ a });
    for (const status of ['unsupported', 'failed'] as const) {
      a.result = { status, reason: 'why' };
      expect(await t.ask('a')).toMatchObject({ status, reason: 'why', rows: [] });
    }
  });

  it('NaN and Infinity survive JSON, apart from "no value"', async () => {
    const a = lane();
    const t = setup({ a });
    await t.ask('a', { wait: false });
    a.result = table(7, 100, {
      position: [NaN, 0, -Infinity],
      values: [null, NaN, Infinity, 2],
    });
    const r = JSON.parse(JSON.stringify(await t.ask('a')));
    expect(r.rows[0].position).toEqual(['NaN', 0, '-Infinity']);
    expect(r.rows[0].values).toEqual([null, 'NaN', 'Infinity', 2]);
  });

  it('a layer or lane that went away while the probe was open: the expiry touches nothing', async () => {
    const a = lane();
    const b = lane();
    const t = setup({ a, b });
    await t.ask('a', { wait: false });
    await t.ask('b', { wait: false });
    t.layer.lanes.delete('b');
    const again = lane();
    t.cur.layer = { lanes: new Map([['a', again]]) };
    await vi.advanceTimersByTimeAsync(2000);
    expect([a.sets, b.sets, again.sets]).toEqual([[100], [100], []]);
  });

  it('refusals say what to do', async () => {
    const t = setup(
      { a: lane() },
      scene(
        particles('a', { lane: 'trails' }),
        particles('off', { lane: 'trails', enabled: false }),
        particles('new', { lane: 'mine' }),
        { id: 'cube', components: [] },
      ),
    );
    const refused = async (id: string, wait = false) => {
      const p = t.ask(id, { wait });
      p.catch(() => {});
      await vi.advanceTimersByTimeAsync(6000);
      return p.then(
        () => null,
        (e: { apiError: unknown }) => e.apiError,
      );
    };
    const invalid = (text: string) => ({
      code: 'invalid',
      message: expect.stringContaining(text),
      data: { path: ['entity'] },
    });
    expect(await refused('nope')).toMatchObject(invalid('no entity "nope"'));
    expect(await refused('nope', true)).toMatchObject(invalid('no entity "nope"'));
    expect(await refused('cube')).toMatchObject(invalid('no particles component'));
    expect(await refused('off')).toMatchObject(invalid('switched off'));
    expect(await refused('new')).toMatchObject(invalid('vfx.get {name: "mine"}'));
    t.cur.layer = null;
    expect(await refused('a')).toMatchObject({
      code: 'disabled',
      message: expect.stringContaining('stage3.toggle'),
      data: { reason: 'stage3Closed' },
    });
  });

  it('a lane that appears while the call waits is sampled', async () => {
    const t = setup({}, scene(particles('a', { lane: 'mine' })));
    const p = t.ask('a');
    expect(await after(p, 1000)).toBe('pending');
    t.layer.lanes.set('a', lane({ result: table(3, 100) }));
    expect(await after(p, 20)).toMatchObject({ status: 'ok', frame: 3 });
  });
});
