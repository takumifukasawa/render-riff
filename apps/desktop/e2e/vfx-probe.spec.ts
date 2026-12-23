// VX3a (docs/plans/active/vfx-expressions.md "VX3"): the value table's probe kernels on real WebGPU
// (graph.vfxValueProbe, host/vfx-lane-swap-probe.ts: a lane on a device of its own, driven by a
// list of ops). Rows are fixed slots; `post` and `spawn` write the particle and the `Value` results.
//
// 1. Values and life of a row: update and initialize `Value`s against the CPU, killed -> dead with
//    its last values, respawn -> alive with another birth, edits, device loss, removal.
// 2. Trails (exactly 8 storage buffers with the probe) works; Trails + density says why not.
// 3. @perf: the numbers at 1M particles (post GPU time with / without, frame times open / closed),
//    logged as `[vx3a]`. Only the limits that hold under load are asserted (relative to the closed
//    frames of the same run); the go / no-go lines are in the plan.
import type {} from '../src/renderer/src/stage3/test-hook';
import type { VfxValueEffect, VfxValueOp } from '../src/renderer/src/host/vfx-lane-swap-probe';
import type { EffectDef, LaneProbeResult, ProbeRow } from '../../../packages/vfx/src/index';
import { expect, test } from './fixtures';

const DT = 1 / 60;
type Table = Extract<LaneProbeResult, { status: 'ok' }>;

const LIFE: EffectDef = {
  schema: 'render-riff.vfx-effect',
  version: 2,
  id: 'vx3aLife',
  name: 'VX3a',
  capacity: 64,
  emitter: [{ id: 'rate', module: 'SpawnRate', params: { trigger: 'rate', rate: 0 } }],
  initialize: [
    { id: 'spawn', module: 'FreeSpawn', params: { seed: 1 } },
    { id: 'life', module: 'SetLifetime', params: { min: 600, max: 600 } },
    { id: 'gain', module: 'Value', params: { value: 2 } },
    {
      id: 'start',
      module: 'Value',
      params: { value: { expr: 'particle.position.x * 3.0 + local.gain' } },
    },
  ],
  update: [
    { id: 'age', module: 'AgeAndKill' },
    { id: 'twice', module: 'Value', params: { value: { expr: 'particle.age * 2.0' } } },
    {
      id: 'sum',
      module: 'Value',
      params: { value: { expr: 'local.twice + particle.position.z' } },
    },
  ],
  render: [{ id: 'out', module: 'OutputPoint' }],
};

async function compiled(def: EffectDef): Promise<VfxValueEffect> {
  const { loadShaderCompiler } = await import('@render-riff/shader-compiler-wasm');
  const vfx = await import('../../../packages/vfx/src/index');
  const sc = loadShaderCompiler();
  const r = await vfx.loadCustomModules(
    def,
    async () => '',
    async (id, src) => sc.compileVfxModule(id, src),
  );
  expect(r.errors).toEqual([]);
  return { def, modules: [...r.modules] };
}

test('VX3a: the rows hold the Value results, follow kill / respawn, edits and a lost device', async ({
  hook,
}) => {
  test.setTimeout(240_000);
  const { spawnFreeParticle } = await import('../../../packages/vfx/src/index');
  const effect = await compiled(LIFE);
  const edited = await compiled({
    ...LIFE,
    update: [...LIFE.update, { id: 'seven', module: 'Value', params: { value: 7 } }],
  });
  const steps: [string, VfxValueOp][] = [
    ['born', { op: 'burst', n: 40 }],
    ['closed frames', { op: 'run', frames: 60 }],
    ['open', { op: 'probe', on: true }],
    ['opened', { op: 'read' }],
    ['', { op: 'kill', slots: [5, 7] }],
    ['killed', { op: 'read' }],
    ['killed later', { op: 'read' }],
    ['', { op: 'burst', n: 1 }],
    ['one back', { op: 'read' }],
    ['', { op: 'param', id: 'gain.value', value: 5 }],
    ['', { op: 'burst', n: 1 }],
    ['both back', { op: 'read' }],
    ['', { op: 'kill', slots: [5, 7] }],
    ['', { op: 'run', frames: 2 }],
    ['', { op: 'burst', n: 2 }],
    ['again', { op: 'read' }],
    ['edit while open', { op: 'edit', effect: edited }],
    ['edited', { op: 'read' }],
    ['', { op: 'probe', on: false }],
    ['off', { op: 'closed' }],
    ['off later', { op: 'run', frames: 60 }],
    ['open while editing', { op: 'edit', effect, probe: true }],
    ['opened with the edit', { op: 'read' }],
    ['lost', { op: 'loseDevice' }],
    ['new device', { op: 'read' }],
    ['', { op: 'burst', n: 3 }],
    ['new device, born', { op: 'read' }],
    ['removed', { op: 'remove' }],
  ];
  const r = await hook.page.evaluate((spec) => window.__renderRiffTest!.graph.vfxValueProbe(spec), {
    effect,
    ops: steps.map(([, op]) => op),
  });
  expect(r.gpuErrors).toEqual([]);
  const at = (name: string) => r.states[steps.findIndex(([n]) => n === name)]!;
  const table = (name: string): Table => {
    const t = at(name).table;
    if (t?.status !== 'ok') throw new Error(`${name}: ${JSON.stringify(t)}`);
    return t;
  };
  const value = (t: Table, row: ProbeRow, id: string) =>
    row.values[t.columns.findIndex((c) => c.id === id)];
  /** Position of slot `slot` when it spawned / `age` seconds later (constant velocity). */
  const cpu = (slot: number, age: number) => {
    const p = new Float32Array(8);
    spawnFreeParticle(p, 0, slot, 1);
    return { x0: p[0]!, z: p[2]! + p[6]! * age };
  };
  const checkUpdate = (t: Table, row: ProbeRow) => {
    const want = cpu(row.slot, row.age);
    expect(row.age / DT).toBeCloseTo(Math.round(row.age / DT), 1);
    expect(value(t, row, 'twice')).toBeCloseTo(2 * row.age, 5);
    expect(row.position[2]).toBeCloseTo(want.z, 3);
    expect(value(t, row, 'sum')).toBeCloseTo(2 * row.age + want.z, 3);
  };

  // closed: nothing copied, no buffer
  expect(at('closed frames')).toMatchObject({ copies: 0, buffers: { probe: 0 } });

  // born before opening: alive, update values, no initialize value
  const opened = table('opened');
  expect(opened).toMatchObject({ stride: 1, alive: 40, capacity: 64 });
  expect(opened.columns).toEqual([
    { stage: 'update', id: 'twice' },
    { stage: 'update', id: 'sum' },
    { stage: 'initialize', id: 'gain' },
    { stage: 'initialize', id: 'start' },
  ]);
  expect(opened.rows.map((x) => x.slot)).toEqual(Array.from({ length: 32 }, (_, i) => i));
  for (const row of opened.rows) {
    expect(row).toMatchObject({ state: 'alive', born: null, lifetime: 600 });
    expect(row.age).toBeGreaterThan(59 * DT); // the pool went over: born 60 frames earlier
    expect([value(opened, row, 'gain'), value(opened, row, 'start')]).toEqual([null, null]);
    checkUpdate(opened, row);
  }

  // killed: dead, and the last values stay as they are
  const killed = table('killed');
  const dead = (t: Table) => t.rows.filter((x) => x.state === 'dead').map((x) => x.slot);
  expect(dead(killed)).toEqual([5, 7]);
  expect(killed.alive).toBe(38);
  for (const row of killed.rows) checkUpdate(killed, row);
  expect(killed.rows[5]!.age).toBeLessThan(killed.rows[6]!.age);
  const later = table('killed later');
  for (const s of [5, 7]) expect(later.rows[s]).toEqual(killed.rows[s]);
  expect(later.rows[6]!.age).toBeGreaterThan(killed.rows[6]!.age);

  // respawned: alive, a birth frame, the initialize values of the spawn
  const checkInit = (t: Table, row: ProbeRow, gain: number) => {
    expect(row.state).toBe('alive');
    expect(value(t, row, 'gain')).toBe(gain);
    expect(value(t, row, 'start')).toBeCloseTo(3 * cpu(row.slot, 0).x0 + gain, 4);
    if (value(t, row, 'twice') !== null) checkUpdate(t, row);
  };
  const one = table('one back');
  expect(dead(one)).toHaveLength(1);
  const first = dead(one)[0] === 5 ? 7 : 5;
  const second = first === 5 ? 7 : 5;
  expect(one.rows[first]!.born).not.toBeNull();
  checkInit(one, one.rows[first]!, 2);
  expect(one.rows[second]).toEqual(later.rows[second]);
  // `gain` moved to 5 since: the particle keeps what it was spawned with
  const both = table('both back');
  expect(dead(both)).toEqual([]);
  checkInit(both, both.rows[first]!, 2);
  checkInit(both, both.rows[second]!, 5);
  expect(both.rows[first]!.born).toBe(one.rows[first]!.born);
  const again = table('again');
  for (const s of [5, 7]) {
    checkInit(again, again.rows[s]!, 5);
    expect(again.rows[s]!.born).toBeGreaterThan(both.rows[s]!.born!);
  }

  // an edit while open: its columns, the same particles, still open
  expect(at('edit while open').edit).toMatchObject({ status: 'staged', kept: true });
  const ed = table('edited');
  expect(ed.alive).toBe(40);
  expect(ed.rows[0]!.age).toBeGreaterThan(again.rows[0]!.age);
  for (const row of ed.rows) {
    expect(value(ed, row, 'seven')).toBe(7);
    checkUpdate(ed, row);
  }

  // closed again: the copies stop, the buffer is gone, the particles stay
  expect(at('off').buffers.probe).toBeLessThanOrEqual(1); // the old lane until the GPU is done
  expect(at('off later')).toMatchObject({ copies: at('off').copies, buffers: { probe: 0 } });
  expect(at('off later').table).toEqual({ status: 'off' });

  // opened while an edit was building: the edit is live (not stale) and the table is open
  expect(at('open while editing').edit).toMatchObject({ status: 'staged', kept: true });
  const withEdit = table('opened with the edit');
  expect(withEdit.columns).toEqual(opened.columns);
  expect(withEdit.alive).toBe(40);
  expect(withEdit.rows[0]!.age).toBeGreaterThan(ed.rows[0]!.age);

  // the device was lost while open: a new pool, rows from empty, then as before
  const lost = table('new device');
  expect(lost.rows.every((x) => x.state === 'empty')).toBe(true);
  const reborn = table('new device, born');
  expect(reborn.rows.map((x) => x.state).slice(0, 4)).toEqual(['alive', 'alive', 'alive', 'empty']);
  for (const row of reborn.rows.slice(0, 3)) checkInit(reborn, row, 5);

  expect(at('removed')).toMatchObject({ table: null, buffers: { lane: 0, probe: 0 } });
});

test('VX3a: Trails opens with exactly 8 storage buffers; with the density field it says why not', async ({
  hook,
}) => {
  test.setTimeout(120_000);
  const { TRAILS } = await import('../../../packages/vfx/src/index');
  const def: EffectDef = {
    ...TRAILS,
    emitter: LIFE.emitter,
    update: [...TRAILS.update, { id: 'two', module: 'Value', params: { value: 2 } }],
  };
  const run = (d: EffectDef) =>
    hook.page.evaluate((spec) => window.__renderRiffTest!.graph.vfxValueProbe(spec), {
      effect: { def: d, modules: [] },
      ops: [
        { op: 'seed', n: 64 },
        { op: 'run', frames: 30 },
        { op: 'probe', on: true, stride: 2 },
        { op: 'read' },
        { op: 'run', frames: 30 },
      ] satisfies VfxValueOp[],
    });
  const ok = await run(def);
  expect(ok.gpuErrors).toEqual([]);
  const t = ok.states.at(-1)!.table as Table;
  expect(t).toMatchObject({ status: 'ok', alive: 64, stride: 2 });
  for (const [i, row] of t.rows.entries())
    expect(row).toMatchObject({ slot: 2 * i, state: 'alive', values: [2] });
  const no = await run({
    ...def,
    update: [{ id: 'splat', module: 'SplatDensity' }, ...def.update],
  });
  expect(no.gpuErrors).toEqual([]);
  expect(no.states.at(-1)).toMatchObject({
    table: { status: 'unsupported', reason: expect.stringContaining('8 of 8 storage buffers') },
    copies: 0,
    buffers: { probe: 0 },
    frames: 30,
  });
});

const PARTICLES = 1 << 20;
const PAIRS = 5;
const FRAMES = 120;
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

test('VX3a: 1M particles, table open vs closed @perf', async ({ hook }) => {
  test.setTimeout(300_000);
  const vfx = await import('../../../packages/vfx/src/index');
  const os = await import('node:os');
  const load = () => os.loadavg()[0]!.toFixed(1);
  const value = (id: string, v: unknown) => ({ id, module: 'Value', params: { value: v } });
  const effect = await compiled({
    ...vfx.POINT_CLOUD,
    id: 'vx3aMany',
    capacity: PARTICLES,
    emitter: LIFE.emitter,
    initialize: [...vfx.POINT_CLOUD.initialize, value('gain', 2)],
    update: [
      { id: 'drag', module: 'Drag', params: { coefficient: 0.5 } },
      ...vfx.POINT_CLOUD.update,
      value('twice', { expr: 'particle.age * 2.0' }),
      value('sum', { expr: 'local.twice + particle.position.z' }),
    ],
  } as EffectDef);

  // GPU time of one post dispatch, base and probe kernel frame by frame in turn
  const eff = vfx.resolveEffect(effect.def, new Map(effect.modules));
  const post = vfx.generateLaneShaders(eff, { probe: true }).post;
  const base = vfx.generateLaneShaders(eff).post;
  for (const stride of [1, PARTICLES / vfx.PROBE_ROWS]) {
    const before = load();
    const r = await hook.page.evaluate(
      (spec) => window.__renderRiffTest!.graph.vfxModuleProbe(spec),
      {
        post,
        base,
        params: [...eff.paramValues],
        particles: PARTICLES,
        frames: 200,
        time: 1,
        dt: DT,
        probe: { bytes: vfx.probeBytes(vfx.probeColumns(eff).length), stride },
      },
    );
    console.log(
      `[vx3a] ${JSON.stringify({ gpu: r.gpuMs, stride, load: [before, load()], delta: r.gpuMs && r.gpuMs.post.median - r.gpuMs.base.median })}`,
    );
  }

  // frames of the lane, closed and open in turn
  const pair: VfxValueOp[] = [
    { op: 'measure', frames: FRAMES },
    { op: 'probe', on: true },
    { op: 'read' },
    { op: 'measure', frames: FRAMES },
    { op: 'probe', on: false },
    { op: 'closed' },
    { op: 'run', frames: 30 },
  ];
  const before = load();
  const r = await hook.page.evaluate((spec) => window.__renderRiffTest!.graph.vfxValueProbe(spec), {
    effect,
    ops: [
      { op: 'seed', n: PARTICLES },
      { op: 'run', frames: 60 },
      ...Array.from({ length: PAIRS }, () => pair).flat(),
    ] as VfxValueOp[],
  });
  expect(r.gpuErrors).toEqual([]);
  const measured = r.states.filter((s) => s.op === 'measure');
  const reads = r.states.filter((s) => s.op === 'read');
  const closed = measured.filter((_, i) => i % 2 === 0);
  const open = measured.filter((_, i) => i % 2 === 1);
  const of = (xs: typeof measured) => ({
    cpuMax: xs.map((s) => s.times!.cpuMs.max),
    cpuP95: xs.map((s) => s.times!.cpuMs.p95),
    cpuMedian: xs.map((s) => s.times!.cpuMs.median),
    rafMax: xs.map((s) => s.times!.rafMs.max),
    rafP95: xs.map((s) => s.times!.rafMs.p95),
  });
  console.log(
    `[vx3a] ${JSON.stringify({ closed: of(closed), open: of(open), opening: { ...of(reads), firstRow: reads.map((s) => [s.ms, s.frames]) }, load: [before, load()] })}`,
  );
  for (const s of reads)
    expect(s.table).toMatchObject({ status: 'ok', alive: PARTICLES, stride: PARTICLES / 32 });
  const rows = (reads.at(-1)!.table as Table).rows;
  expect(rows.filter((x) => x.state === 'alive')).toHaveLength(vfx.PROBE_ROWS);
  // no copy while closed: the count moves only between a closed `measure` and the next `closed`
  for (const [i, s] of r.states.entries())
    if (s.op === 'measure' && s.table?.status === 'off')
      expect(s.copies).toBe(r.states[i - 1]!.copies);
  const p95 = (xs: typeof measured) => median(xs.map((s) => s.times!.rafMs.p95));
  const frame = median(closed.map((s) => s.times!.rafMs.median));
  expect(p95(open)).toBeLessThanOrEqual(p95(closed) + frame);
});
