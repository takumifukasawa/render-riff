/**
 * Render graph view model (F3-3, editor side): pure functions from the output window's
 * `HostGraphJSON` (+ the 4 Hz pass timings, + view rates) to the rows / columns / spans the panel
 * draws. No React, no GPU, no classes.
 *
 * - Rows = passes in graph order, grouped by queue (same rule as the Frame Debugger's
 *   `groupByQueue`); columns = resources (textures; buffers only on request).
 * - A resource's span runs from its first write to its last read over the passes considered. The
 *   graph does no pooling / aliasing, so a span is a usage interval, not a memory reuse (legend).
 * - Times: `<view>/<pass>` is only shown when the view ran the pass in its last frame; the stats
 *   map keeps the last mean of a pass that stopped running, which must not be shown (A3).
 */
import type {
  GraphDescribe,
  GraphDescribePost,
  GraphDescribeSource,
} from '../host/protocol/graph-describe';

// ---- input ----

/**
 * The output window's `graph.describe` reply (F3-2): `GraphJSON` + host fields, as the protocol
 * DTO (`passes[].source` lists the shader files with their language; decision 0030 C4 / C5).
 */
export type HostGraphJSON = GraphDescribe;

/** Shader files / user functions the host knows of a pass. */
export type PassSourceInfo = GraphDescribeSource;

type JsonPass = HostGraphJSON['passes'][number];
type JsonView = HostGraphJSON['views'][number];
type JsonResource = HostGraphJSON['resources'][number];

/** The `engine.host.timings` part the view reads (same shape as `HostTimings`). */
export type TimingsInput = {
  source: 'gpu' | 'none';
  frameSpanMs?: number | null;
  passes: ReadonlyArray<{ name: string; gpuMs: number | null; cpuMs: number | null }>;
};

export type ViewFilter = string | null; // null = all views

export type ModelOptions = {
  /** Only this view's passes draw spans and the resource sizes; all views when null. */
  view?: ViewFilter;
  hideDisabled?: boolean;
  showBuffers?: boolean;
  timings?: TimingsInput;
  /** fps by view name (see `viewRates`). */
  rates?: Readonly<Record<string, number>>;
};

// ---- output ----

export type PassViewState =
  'ran' | 'not-targeted' | 'queue-off' | 'exclude' | 'off' | 'failed' | 'not-run';

export const STATE_REASON: Record<Exclude<PassViewState, 'ran'>, string> = {
  'not-targeted': 'not a target of this pass (pass.views)',
  'queue-off': 'queue is off in this view',
  exclude: 'excluded in this view',
  off: 'pass is off',
  failed: 'pass failed',
  'not-run': 'not run in the last frame',
};

export type PassViewCell = {
  view: string;
  state: PassViewState;
  reason: string | null;
  /** `<view>/<pass>` rolling mean; null when not running, not measured, or no timestamp-query. */
  gpuMs: number | null;
};

export type PassError = { phase: string; message: string; count: number; text: string };

/** `off` and `failed` of any pass; `waiting`: a pass of `post/` without a shader yet. */
export type RowStatus = 'off' | 'waiting' | 'failed';

export type PassRow = {
  index: number;
  name: string;
  queue: string;
  reads: string[];
  writes: string[];
  enabled: boolean;
  failed: boolean;
  /** Why the pass does not run in any view; null = it is on. */
  status: RowStatus | null;
  /** The reason behind `status`, when the output gave one. */
  statusReason: string | null;
  /** A pass of `post/` (G5P7): `final, priority 10`; null for the others. */
  place: string | null;
  phases: Array<'compute' | 'encode'>;
  views: PassViewCell[];
  /** `compute/<pass>` rolling mean (once per frame, all views); null when none. */
  computeGpuMs: number | null;
  /** The pass has a compute phase, so the per-view time does not include it. */
  computeNotInViewTime: boolean;
  error: PassError | null;
  warnings: string[];
  source: PassSourceInfo | null;
  /** Per column (same order as `columns`). */
  cells: UsageCell[];
};

export type QueueGroup = { queue: string; rows: PassRow[] };

export type UsageCell = { access: 'W' | 'R' | 'RW' | null; inSpan: boolean };

export type ResourceViewInfo = {
  view: string;
  /** Allocated in this view (a pass of the view uses it; global: any view). */
  allocated: boolean;
  /** `1920x1080`; null for buffers. */
  sizeText: string | null;
  /** Active part under dynamic resolution (`1440x810`); null when the whole target is drawn. */
  activeText: string | null;
};

export type ResourceColumn = {
  index: number;
  name: string;
  kind: 'texture' | 'buffer';
  /** `rgba16float 1920x1080` etc, from the declaration (relative size: `x0.5`). */
  text: string;
  scope: 'view' | 'global';
  external: boolean;
  writers: string[];
  readers: string[];
  /** Row index range of the span (inclusive); null when no considered pass uses it. */
  span: { from: number; to: number } | null;
  views: ResourceViewInfo[];
};

export type ViewBand = {
  name: string;
  ranLastFrame: boolean;
  renderSize: string;
  scaleText: string;
  fps: number | null;
  /** `not-applicable` = Scene view (dynamic resolution never applies). */
  dynamic: 'on' | 'off' | 'not-applicable';
  /** `1440x810 / 1920x1080, 0.75` when dynamic; null otherwise. */
  activeText: string | null;
  note: string | null;
};

export type TimingNotes = {
  /** `gpu` times shown; false = timestamp-query is missing (or nothing measured yet). */
  gpuAvailable: boolean;
  /** Replaces the numbers when `gpuAvailable` is false. */
  unavailableReason: string | null;
  /** Always shown with times: the sum over-counts on TBDR (S402), rolling mean only. */
  tbdrNote: string;
};

export type GraphViewModel = {
  groups: QueueGroup[];
  rows: PassRow[];
  columns: ResourceColumn[];
  views: ViewBand[];
  timing: TimingNotes;
  /** Errors from validateGraph and warnings that name no pass of the graph. */
  graphErrors: string[];
  looseWarnings: string[];
  legend: string[];
};

export const LEGEND: string[] = [
  'Rows are passes in graph order; columns are resources. W = the pass writes, R = reads.',
  'A band runs from the first write to the last read of a resource. It is a usage interval, not memory reuse: the graph does no pooling or aliasing (one GPU object per resource and view; global resources are shared by all views).',
  'GPU time is the 16-frame rolling mean of the pass (per view). The sum over-counts on TBDR GPUs, so no total is shown.',
  'A pass with a compute phase also has `compute/<pass>` time, which is not part of the per-view time.',
  'Per-pass times are indicative: on Apple GPUs the timestamp stream can jitter (E2EFIX), so read the last digit as noise.',
  'Passes a view did not run show no time (the stats keep the last value of a pass that stopped).',
];

const TBDR_NOTE = 'GPU times are rolling means; their sum over-counts on TBDR GPUs (S402).';

// ---- helpers ----

const fmtSize = (s: { width: number; height: number }) => `${s.width}x${s.height}`;

const roundSize = (base: { width: number; height: number }, scale: number) => ({
  width: Math.max(1, Math.round(base.width * scale)),
  height: Math.max(1, Math.round(base.height * scale)),
});

/** Text of the grouped queues in order; a queue repeats when the graph interleaves them. */
export function groupRowsByQueue(rows: readonly PassRow[]): QueueGroup[] {
  const out: QueueGroup[] = [];
  for (const r of rows) {
    const last = out[out.length - 1];
    if (last && last.queue === r.queue) last.rows.push(r);
    else out.push({ queue: r.queue, rows: [r] });
  }
  return out;
}

/** Why `view` does not run `pass` (or 'ran'). Order: failed, off, targets, queue, exclude. */
export function passViewState(p: JsonPass, v: JsonView): PassViewState {
  if (p.failed) return 'failed';
  if (!p.enabled) return 'off';
  if (p.views && !p.views.includes(v.name)) return 'not-targeted';
  if (v.queues && !v.queues.includes(p.queue)) return 'queue-off';
  if (v.exclude.includes(p.name)) return 'exclude';
  return v.passes.includes(p.name) ? 'ran' : 'not-run';
}

export function describeError(e: NonNullable<JsonPass['error']>): PassError {
  const times = e.count > 1 ? ` (x${e.count})` : '';
  return { ...e, text: `${e.phase}: ${e.message}${times}` };
}

/** fps by view from two `host.viewFrames` samples `dtSec` apart (views that did not advance: 0). */
export function viewRates(
  prev: Readonly<Record<string, number>> | undefined,
  cur: Readonly<Record<string, number>>,
  dtSec: number,
): Record<string, number> {
  const out: Record<string, number> = {};
  if (!prev || !(dtSec > 0)) return out;
  for (const [name, n] of Object.entries(cur)) {
    const p = prev[name];
    if (p !== undefined && n >= p) out[name] = (n - p) / dtSec;
  }
  return out;
}

/** Attach `validateGraph` strings to pass names. Unparsed strings stay loose. */
export function splitIssues(issues: HostGraphJSON['issues']): {
  byPass: Map<string, string[]>;
  loose: string[];
  errors: string[];
} {
  const byPass = new Map<string, string[]>();
  const loose: string[] = [];
  const add = (pass: string, text: string) => {
    const l = byPass.get(pass);
    if (l) l.push(text);
    else byPass.set(pass, [text]);
  };
  const errors: string[] = [];
  for (const w of issues?.warnings ?? []) {
    const m = /^view (\S+): pass (\S+) reads (\S+) before any pass writes it$/.exec(w);
    if (m) add(m[2]!, `${m[1]}: reads ${m[3]} before any pass writes it`);
    else loose.push(w);
  }
  for (const e of issues?.errors ?? []) {
    const m = /^pass (\S+) uses undeclared resource (\S+)$/.exec(e);
    if (m) add(m[1]!, `error: uses undeclared resource ${m[2]}`);
    else errors.push(e);
  }
  return { byPass, loose, errors };
}

/** The status of a pass: what the graph says, and for one of `post/` why it is off there. */
export function passStatus(p: Pick<JsonPass, 'enabled' | 'failed' | 'post'>): {
  status: RowStatus | null;
  reason: string | null;
} {
  if (p.failed) return { status: 'failed', reason: null }; // (its error is in the row)
  if (p.enabled) return { status: null, reason: null };
  const state = p.post?.state;
  if (state === 'waiting' || state === 'failed')
    return { status: state, reason: p.post?.reason ?? null };
  return { status: 'off', reason: null };
}

const placeText = (p: GraphDescribePost) => `${p.point}, priority ${p.priority}`;

function bandOf(v: JsonView, rates: ModelOptions['rates']): ViewBand {
  const dynamic: ViewBand['dynamic'] =
    v.name === 'scene' ? 'not-applicable' : v.dynamic ? 'on' : 'off';
  const scale = v.activeScale ?? 1;
  const activeText =
    dynamic === 'on' && v.active
      ? `${v.active.width}x${v.active.height} / ${fmtSize(v.renderSize)}, ${+scale.toFixed(3)}`
      : null;
  const fps = rates?.[v.name];
  return {
    name: v.name,
    ranLastFrame: v.ranLastFrame,
    renderSize: fmtSize(v.renderSize),
    scaleText: `x${v.scale}`,
    fps: fps === undefined ? null : fps,
    dynamic,
    activeText,
    note:
      dynamic === 'not-applicable'
        ? 'dynamic resolution does not apply (not scaled)'
        : v.ranLastFrame
          ? null
          : 'did not render in the last frame',
  };
}

function timingNotes(t: TimingsInput | undefined): TimingNotes {
  if (!t) return { gpuAvailable: false, unavailableReason: 'no timings yet', tbdrNote: TBDR_NOTE };
  if (t.source !== 'gpu')
    return {
      gpuAvailable: false,
      unavailableReason: 'timestamp-query is not available: no GPU times',
      tbdrNote: TBDR_NOTE,
    };
  return { gpuAvailable: true, unavailableReason: null, tbdrNote: TBDR_NOTE };
}

function resourceText(r: JsonResource): string {
  if (r.kind === 'buffer') return `buffer ${r.size} B`;
  const size = 'scale' in r.size ? `x${r.size.scale}` : `${r.size.width}x${r.size.height}`;
  const mips =
    r.mips === 'full' || (typeof r.mips === 'number' && r.mips > 1) ? ` ${r.mips} mips` : '';
  return `${r.format} ${size}${mips}${r.external ? ' external' : ''}`;
}

function resourceViewInfo(r: JsonResource, v: JsonView, used: boolean): ResourceViewInfo {
  if (r.kind === 'buffer')
    return { view: v.name, allocated: used, sizeText: null, activeText: null };
  const size = 'scale' in r.size ? roundSize(v.renderSize, r.size.scale) : r.size;
  let activeText: string | null = null;
  if (v.dynamic && v.active && 'scale' in r.size && v.name !== 'scene') {
    const kx = v.active.width / v.renderSize.width;
    const ky = v.active.height / v.renderSize.height;
    if (kx < 1 || ky < 1)
      activeText = fmtSize({
        width: Math.max(1, Math.round(size.width * kx)),
        height: Math.max(1, Math.round(size.height * ky)),
      });
  }
  return { view: v.name, allocated: used, sizeText: fmtSize(size), activeText };
}

// ---- main ----

export function buildGraphViewModel(json: HostGraphJSON, opts: ModelOptions = {}): GraphViewModel {
  const filter = opts.view ?? null;
  const t = opts.timings;
  const notes = timingNotes(t);
  const times = new Map<string, number | null>();
  if (t) for (const p of t.passes) times.set(p.name, p.gpuMs);
  const { byPass, loose, errors } = splitIssues(json.issues);
  const filterView = filter ? json.views.find((v) => v.name === filter) : undefined;

  const visible = json.passes.filter((p) => !(opts.hideDisabled && (!p.enabled || p.failed)));
  const rows: PassRow[] = visible.map((p, index) => {
    const { status, reason } = passStatus(p);
    const views = json.views.map<PassViewCell>((v) => {
      const state = passViewState(p, v);
      const ran = state === 'ran' && v.ranLastFrame;
      const raw = ran && notes.gpuAvailable ? (times.get(`${v.name}/${p.name}`) ?? null) : null;
      return {
        view: v.name,
        state,
        reason: state === 'ran' ? null : (state === 'off' && reason) || STATE_REASON[state],
        gpuMs: raw,
      };
    });
    const hasCompute = p.phases?.includes('compute') ?? false;
    // compute/<pass> keeps its last label mean: show it only while some view runs the pass
    const computeRan =
      hasCompute &&
      p.enabled &&
      !p.failed &&
      notes.gpuAvailable &&
      views.some((c) => c.state === 'ran');
    return {
      index,
      name: p.name,
      queue: p.queue,
      reads: [...p.reads],
      writes: [...p.writes],
      enabled: p.enabled,
      failed: p.failed,
      status,
      statusReason: reason,
      place: p.post ? placeText(p.post) : null,
      phases: p.phases ? [...p.phases] : [],
      views,
      computeGpuMs: computeRan ? (times.get(`compute/${p.name}`) ?? null) : null,
      computeNotInViewTime: hasCompute,
      error: p.error ? describeError(p.error) : null,
      warnings: byPass.get(p.name) ?? [],
      source: p.source ?? null,
      cells: [],
    };
  });

  // passes that count for spans / sizes: those the filtered view runs, else any view runs
  const counts = (r: PassRow) =>
    filterView
      ? r.views.some((c) => c.view === filterView.name && c.state === 'ran')
      : r.views.some((c) => c.state === 'ran');

  const decls = json.resources.filter((r) => opts.showBuffers || r.kind === 'texture');
  const columns: ResourceColumn[] = decls.map((r, index) => {
    const writers: string[] = [];
    const readers: string[] = [];
    let firstW = -1;
    let lastR = -1;
    let first = -1;
    let last = -1;
    for (const row of rows) {
      const w = row.writes.includes(r.name);
      const rd = row.reads.includes(r.name);
      if (!(w || rd)) continue;
      if (w) writers.push(row.name);
      if (rd) readers.push(row.name);
      if (!counts(row)) continue;
      if (first < 0) first = row.index;
      last = row.index;
      if (w && firstW < 0) firstW = row.index;
      if (rd) lastR = row.index;
    }
    const from = firstW >= 0 ? firstW : first;
    const to = lastR >= 0 ? Math.max(lastR, from) : last;
    const span = first < 0 ? null : { from, to };
    const usedIn = (v: JsonView) =>
      rows.some(
        (row) =>
          (row.reads.includes(r.name) || row.writes.includes(r.name)) &&
          row.views.some((c) => c.view === v.name && c.state === 'ran'),
      );
    const viewInfos = json.views.map((v) => resourceViewInfo(r, v, usedIn(v)));
    return {
      index,
      name: r.name,
      kind: r.kind,
      text: resourceText(r),
      scope: r.scope,
      external: r.kind === 'texture' ? r.external : false,
      writers,
      readers,
      span,
      views: viewInfos,
    };
  });

  for (const row of rows) {
    row.cells = columns.map((c) => {
      const w = row.writes.includes(c.name);
      const rd = row.reads.includes(c.name);
      const active = counts(row);
      return {
        access: active ? (w && rd ? 'RW' : w ? 'W' : rd ? 'R' : null) : null,
        inSpan: !!c.span && row.index >= c.span.from && row.index <= c.span.to,
      };
    });
  }

  return {
    groups: groupRowsByQueue(rows),
    rows,
    columns,
    views: json.views.map((v) => bandOf(v, opts.rates)),
    timing: notes,
    graphErrors: errors,
    looseWarnings: loose,
    legend: LEGEND,
  };
}
