import { describe, expect, it } from 'vitest';
import {
  buildGraphViewModel,
  passViewState,
  splitIssues,
  viewRates,
  type HostGraphJSON,
  type TimingsInput,
} from './model';

type P = HostGraphJSON['passes'][number];
type V = HostGraphJSON['views'][number];

const pass = (name: string, o: Partial<P> = {}): P => ({
  name,
  queue: 'opaque',
  reads: [],
  writes: [],
  views: null,
  enabled: true,
  failed: false,
  ...o,
});
const view = (name: string, passes: string[], o: Partial<V> = {}): V => ({
  name,
  resolution: { width: 1920, height: 1080 },
  scale: 1,
  renderSize: { width: 1920, height: 1080 },
  queues: null,
  exclude: [],
  passes,
  ranLastFrame: true,
  divisor: 1,
  dynamic: false,
  ...o,
});
const tex = (name: string, o: Record<string, unknown> = {}) => ({
  kind: 'texture' as const,
  name,
  format: 'rgba16float',
  size: { scale: 1 },
  mips: 1 as const,
  usage: ['render', 'sampled'],
  scope: 'view' as const,
  external: false,
  ...o,
});

const base = (): HostGraphJSON => ({
  version: 1,
  queues: ['opaque', 'post'],
  resources: [
    tex('color'),
    tex('bloom', { size: { scale: 0.5 } }),
    { kind: 'buffer', name: 'lights', size: 64, usage: ['storage'], scope: 'global' },
  ],
  passes: [
    pass('geometry', { writes: ['color'] }),
    pass('bloom', { queue: 'post', reads: ['color'], writes: ['bloom'] }),
    pass('tonemap', { queue: 'post', reads: ['color', 'bloom', 'lights'] }),
  ],
  views: [view('game', ['geometry', 'bloom', 'tonemap'])],
});

const timings = (
  list: Array<[string, number | null]>,
  source: 'gpu' | 'none' = 'gpu',
): TimingsInput => ({
  source,
  passes: list.map(([name, gpuMs]) => ({ name, gpuMs, cpuMs: 0.1 })),
});

describe('queue groups', () => {
  it('splits by queue in graph order and repeats an interleaved queue', () => {
    const j = base();
    j.passes.push(pass('gizmo', { queue: 'opaque' }));
    const m = buildGraphViewModel(j);
    expect(m.groups.map((g) => [g.queue, g.rows.map((r) => r.name)])).toEqual([
      ['opaque', ['geometry']],
      ['post', ['bloom', 'tonemap']],
      ['opaque', ['gizmo']],
    ]);
  });
});

describe('columns and spans', () => {
  it('hides buffers by default and shows them on request', () => {
    expect(buildGraphViewModel(base()).columns.map((c) => c.name)).toEqual(['color', 'bloom']);
    expect(buildGraphViewModel(base(), { showBuffers: true }).columns.map((c) => c.name)).toEqual([
      'color',
      'bloom',
      'lights',
    ]);
  });

  it('draws a span from the first write to the last read with W / R marks', () => {
    const m = buildGraphViewModel(base());
    const color = m.columns[0]!;
    expect(color.span).toEqual({ from: 0, to: 2 });
    expect(color.writers).toEqual(['geometry']);
    expect(color.readers).toEqual(['bloom', 'tonemap']);
    expect(m.rows.map((r) => r.cells[0])).toEqual([
      { access: 'W', inSpan: true },
      { access: 'R', inSpan: true },
      { access: 'R', inSpan: true },
    ]);
    const bloom = m.columns[1]!;
    expect(bloom.span).toEqual({ from: 1, to: 2 });
    expect(m.rows[0]!.cells[1]).toEqual({ access: null, inSpan: false });
  });

  it('marks a pass that reads and writes the same resource RW', () => {
    const j = base();
    j.passes[1] = pass('bloom', { queue: 'post', reads: ['color'], writes: ['color'] });
    expect(buildGraphViewModel(j).rows[1]!.cells[0]!.access).toBe('RW');
  });

  it('draws spans from the passes of the selected view only', () => {
    const j = base();
    j.views.push(view('scene', ['geometry']));
    const m = buildGraphViewModel(j, { view: 'scene' });
    expect(m.columns[0]!.span).toEqual({ from: 0, to: 0 });
    expect(m.rows[1]!.cells[0]!.access).toBeNull();
    expect(m.columns[1]!.span).toBeNull();
  });

  it('can hide disabled and failed passes', () => {
    const j = base();
    j.passes[1]!.enabled = false;
    j.passes[2]!.failed = true;
    const m = buildGraphViewModel(j, { hideDisabled: true });
    expect(m.rows.map((r) => r.name)).toEqual(['geometry']);
  });
});

describe('per-view state and reason', () => {
  const j = (): HostGraphJSON => ({
    ...base(),
    views: [view('game', []), view('scene', [])],
  });
  it('orders failed, off, not-targeted, queue-off, exclude, not-run', () => {
    const jj = j();
    const p = jj.passes[1]!;
    const v = jj.views[0]!;
    expect(passViewState({ ...p, failed: true, enabled: false }, v)).toBe('failed');
    expect(passViewState({ ...p, enabled: false }, v)).toBe('off');
    expect(passViewState({ ...p, views: ['scene'] }, v)).toBe('not-targeted');
    expect(passViewState(p, { ...v, queues: ['opaque'] })).toBe('queue-off');
    expect(passViewState(p, { ...v, exclude: ['bloom'] })).toBe('exclude');
    expect(passViewState(p, v)).toBe('not-run');
    expect(passViewState(p, { ...v, passes: ['bloom'] })).toBe('ran');
  });

  it('gives a reason for every state that is not ran', () => {
    const jj = j();
    jj.views[1]!.exclude = ['geometry'];
    const m = buildGraphViewModel(jj);
    const cell = m.rows[0]!.views.find((c) => c.view === 'scene')!;
    expect(cell.state).toBe('exclude');
    expect(cell.reason).toMatch(/excluded/);
  });

  it('has only the registered views as columns', () => {
    expect(buildGraphViewModel(j()).rows[0]!.views.map((c) => c.view)).toEqual(['game', 'scene']);
    expect(buildGraphViewModel(base()).rows[0]!.views.map((c) => c.view)).toEqual(['game']);
  });
});

describe('timings', () => {
  it('joins <view>/<pass> and compute/<pass>', () => {
    const j = base();
    j.passes[0]!.phases = ['compute', 'encode'];
    const m = buildGraphViewModel(j, {
      timings: timings([
        ['game/geometry', 1.5],
        ['compute/geometry', 0.4],
        ['game/bloom', 0.3],
      ]),
    });
    expect(m.rows[0]!.views[0]!.gpuMs).toBe(1.5);
    expect(m.rows[0]!.computeGpuMs).toBe(0.4);
    expect(m.rows[0]!.computeNotInViewTime).toBe(true);
    expect(m.rows[1]!.views[0]!.gpuMs).toBe(0.3);
    expect(m.rows[1]!.computeNotInViewTime).toBe(false);
    expect(m.rows[2]!.views[0]!.gpuMs).toBeNull(); // never measured
  });

  it('drops stale values of passes the view did not run', () => {
    const j = base();
    j.views = [view('game', ['geometry', 'tonemap'], { exclude: ['bloom'] })];
    const m = buildGraphViewModel(j, {
      timings: timings([
        ['game/bloom', 9.9],
        ['game/geometry', 1],
      ]),
    });
    expect(m.rows[1]!.views[0]!.gpuMs).toBeNull();
    expect(m.rows[0]!.views[0]!.gpuMs).toBe(1);
  });

  it('M4: hides compute/<pass> when no view ran the pass', () => {
    const j = base();
    j.passes[0]!.phases = ['compute', 'encode'];
    j.views = [view('game', ['tonemap'], { exclude: ['geometry'] })];
    const m = buildGraphViewModel(j, { timings: timings([['compute/geometry', 2]]) });
    expect(m.rows[0]!.computeGpuMs).toBeNull();
    j.views = [view('game', ['geometry', 'tonemap'])];
    expect(
      buildGraphViewModel(j, { timings: timings([['compute/geometry', 2]]) }).rows[0]!.computeGpuMs,
    ).toBe(2);
  });

  it('drops times of a view that did not run last frame, and of a disabled compute pass', () => {
    const j = base();
    j.views[0]!.ranLastFrame = false;
    j.passes[0]!.phases = ['compute', 'encode'];
    j.passes[0]!.enabled = false;
    const m = buildGraphViewModel(j, {
      timings: timings([
        ['game/geometry', 1],
        ['compute/geometry', 2],
      ]),
    });
    expect(m.rows[0]!.views[0]!.gpuMs).toBeNull();
    expect(m.rows[0]!.computeGpuMs).toBeNull();
    expect(m.views[0]!.note).toMatch(/did not render/);
  });

  it('says why there are no numbers without timestamp-query', () => {
    const m = buildGraphViewModel(base(), { timings: timings([['game/geometry', 1]], 'none') });
    expect(m.timing.gpuAvailable).toBe(false);
    expect(m.timing.unavailableReason).toMatch(/timestamp-query/);
    expect(m.rows[0]!.views[0]!.gpuMs).toBeNull();
    expect(m.timing.tbdrNote).toMatch(/TBDR/);
  });
});

describe('view bands and sizes', () => {
  const j = (): HostGraphJSON => {
    const x = base();
    x.views = [
      view('game', ['geometry', 'bloom', 'tonemap'], {
        dynamic: true,
        activeScale: 0.75,
        active: { x: 0, y: 0, width: 1440, height: 810 },
      }),
      view('scene', ['geometry'], {
        renderSize: { width: 1000, height: 500 },
        activeScale: 1,
        active: { x: 0, y: 0, width: 1000, height: 500 },
      }),
    ];
    return x;
  };

  it('shows the active rect, and marks Scene as not scaled', () => {
    const m = buildGraphViewModel(j(), { rates: { game: 59.9 } });
    expect(m.views[0]).toMatchObject({
      dynamic: 'on',
      activeText: '1440x810 / 1920x1080, 0.75',
      fps: 59.9,
      renderSize: '1920x1080',
    });
    expect(m.views[1]).toMatchObject({ dynamic: 'not-applicable', activeText: null, fps: null });
    expect(m.views[1]!.note).toMatch(/not scaled/);
  });

  it('computes actual sizes per view, with the active part for relative sizes', () => {
    const m = buildGraphViewModel(j());
    const bloom = m.columns[1]!;
    expect(bloom.views[0]).toMatchObject({
      sizeText: '960x540',
      activeText: '720x405',
      allocated: true,
    });
    expect(bloom.views[1]).toMatchObject({
      sizeText: '500x250',
      activeText: null,
      allocated: false,
    });
    expect(m.columns[0]!.views[1]).toMatchObject({ sizeText: '1000x500', allocated: true });
  });

  it('keeps fixed sizes as declared', () => {
    const x = j();
    x.resources[1] = tex('bloom', { size: { width: 256, height: 128 } });
    expect(buildGraphViewModel(x).columns[1]!.views[0]!.sizeText).toBe('256x128');
  });

  it('derives fps from viewFrames samples', () => {
    expect(viewRates({ game: 100, scene: 5 }, { game: 130, scene: 5, tab: 3 }, 0.5)).toEqual({
      game: 60,
      scene: 0,
    });
    expect(viewRates(undefined, { game: 1 }, 1)).toEqual({});
  });
});

describe('errors and warnings', () => {
  it('attaches the pass error and validateGraph warnings to rows', () => {
    const j = base();
    j.passes[1]!.error = { phase: 'encode', message: 'bad bind group', count: 3 };
    j.passes[1]!.failed = true;
    j.issues = {
      errors: ['pass tonemap uses undeclared resource ghost', 'something else'],
      warnings: ['view game: pass tonemap reads bloom before any pass writes it', 'odd warning'],
    };
    const m = buildGraphViewModel(j);
    expect(m.rows[1]!.error?.text).toBe('encode: bad bind group (x3)');
    expect(m.rows[2]!.warnings).toEqual([
      'game: reads bloom before any pass writes it',
      'error: uses undeclared resource ghost',
    ]);
    expect(m.graphErrors).toEqual(['something else']);
    expect(m.looseWarnings).toEqual(['odd warning']);
    expect(m.rows[0]!.error).toBeNull();
  });

  it('splitIssues tolerates missing issues', () => {
    expect(splitIssues(undefined)).toEqual({ byPass: new Map(), loose: [], errors: [] });
  });
});

describe('legend', () => {
  it('states that spans are not memory reuse and the graph does no aliasing', () => {
    const m = buildGraphViewModel(base());
    expect(m.legend.join(' ')).toMatch(/no pooling or aliasing/);
    expect(m.legend.join(' ')).toMatch(/not memory reuse/);
  });
});

describe('the passes of post/ (G5P7)', () => {
  const post = (state: 'on' | 'off' | 'waiting' | 'failed', reason?: string): Partial<P> => ({
    queue: 'post',
    enabled: state === 'on',
    post: { point: 'final', priority: 10, state, ...(reason ? { reason } : {}) },
  });
  const rows = () => {
    const j = base();
    j.passes.push(
      pass('post:on', post('on')),
      pass('post:off', post('off')),
      pass('post:wait', post('waiting', 'waits for its shader post/w.glsl')),
      pass('post:bad', post('failed', 'its shader post/b.glsl did not compile')),
      pass('post:threw', { ...post('on'), failed: true }),
    );
    j.views = [view('game', ['geometry', 'post:on'])];
    return buildGraphViewModel(j, { timings: timings([['game/post:on', 0.07]]) }).rows;
  };
  const row = (name: string) => rows().find((r) => r.name === name)!;

  it('have a point, a priority and the GPU time; other passes have no place', () => {
    expect(row('post:on')).toMatchObject({ place: 'final, priority 10', status: null });
    expect(row('post:on').views[0]).toMatchObject({ state: 'ran', gpuMs: 0.07 });
    expect(row('geometry').place).toBeNull();
  });

  it('off, waiting for a shader and failed are told apart, with the reason in the view cell', () => {
    expect(
      ['off', 'wait', 'bad', 'threw'].map((n) => {
        const r = row(`post:${n}`);
        return [r.status, r.statusReason, r.views[0]!.reason];
      }),
    ).toEqual([
      ['off', null, 'pass is off'],
      ['waiting', ...Array(2).fill('waits for its shader post/w.glsl')],
      ['failed', ...Array(2).fill('its shader post/b.glsl did not compile')],
      ['failed', null, 'pass failed'],
    ]);
  });
});
