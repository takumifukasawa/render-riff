/**
 * The editor window's `graph.get` (F3-6): the Render Graph panel's data as compact JSON for
 * agents / MCP. Asks the output's `graph.describe` once per call (nothing polls; the panel need
 * not be open) and joins the timings of the last `hud.tick` (a cached event, no request). Rows,
 * spans and per-view sizes come from the panel's own model (`buildGraphViewModel`), so the two
 * cannot disagree.
 */
import type {
  ApiGraphPass,
  ApiGraphResource,
  ApiGraphView,
  GraphGetResult,
} from '../../../../shared/api/methods-graph';
import { createApiError } from '../../../../shared/api/protocol';
import { getEngineClient, latestEvent } from '../../host/engine-client';
import type { GraphDescribe } from '../../host/protocol/graph-describe';
import { registerApiHandler, type ApiHandlerRegistry } from 'app-mcp-bridge/window';
import { buildGraphViewModel, type TimingsInput } from '../../render-graph-view/model';

/** What `graph.get` reads of the last `hud.tick` (`engine.host`). */
export type GraphGetHud = {
  timings?: TimingsInput;
  panic?: string;
  postFallback?: boolean;
};

export type GraphGetParams = { view?: string; includeBuffers?: boolean };

export function parseGraphGetParams(raw: unknown): GraphGetParams {
  const p = (raw ?? {}) as Record<string, unknown>;
  if (p['view'] !== undefined && typeof p['view'] !== 'string')
    throw createApiError('invalid', 'view must be a view name', { path: ['view'] });
  if (p['includeBuffers'] !== undefined && typeof p['includeBuffers'] !== 'boolean')
    throw createApiError('invalid', 'includeBuffers must be a boolean', {
      path: ['includeBuffers'],
    });
  return {
    ...(p['view'] !== undefined ? { view: p['view'] as string } : {}),
    ...(p['includeBuffers'] !== undefined
      ? { includeBuffers: p['includeBuffers'] as boolean }
      : {}),
  };
}

const GPU_NOTE = {
  gpu: 'gpuMs / computeGpuMs are 16-frame rolling means in ms; no total is given (the sum over-counts on TBDR GPUs).',
  none: 'timestamp-query is not available: every gpuMs is null.',
  nothing: 'no hud.tick has arrived yet: every gpuMs is null.',
};

export function graphGet(
  json: GraphDescribe,
  hud: GraphGetHud | null,
  params: GraphGetParams,
): GraphGetResult {
  const view = params.view ?? null;
  if (view !== null && !json.views.some((v) => v.name === view))
    throw createApiError(
      'invalid',
      `unknown view ${view} (registered: ${json.views.map((v) => v.name).join(', ') || 'none'})`,
      { path: ['view'] },
    );
  const model = buildGraphViewModel(json, {
    view,
    showBuffers: params.includeBuffers === true,
    ...(hud?.timings ? { timings: hud.timings } : {}),
  });
  const keep = <T extends { view: string }>(l: T[]) =>
    view ? l.filter((c) => c.view === view) : l;
  const rawPass = new Map(json.passes.map((p) => [p.name, p]));
  const passes: ApiGraphPass[] = model.rows.map((r) => ({
    name: r.name,
    queue: r.queue,
    reads: r.reads,
    writes: r.writes,
    enabled: r.enabled,
    failed: r.failed,
    phases: r.phases,
    views: keep(r.views),
    computeGpuMs: r.computeGpuMs,
    error: r.error
      ? { phase: r.error.phase, message: r.error.message, count: r.error.count }
      : null,
    warnings: r.warnings,
    source: rawPass.get(r.name)?.source ?? null,
    post: rawPass.get(r.name)?.post ?? null,
  }));
  const decl = new Map(json.resources.map((r) => [r.name, r]));
  const resources: ApiGraphResource[] = model.columns.map((c) => {
    const d = decl.get(c.name)!;
    return {
      name: c.name,
      kind: c.kind,
      format: d.kind === 'texture' ? d.format : null,
      size: d.kind === 'texture' ? d.size : { bytes: d.size },
      mips: d.kind === 'texture' ? d.mips : null,
      usage: d.usage,
      scope: c.scope,
      external: c.external,
      writers: c.writers,
      readers: c.readers,
      span: c.span
        ? { from: model.rows[c.span.from]!.name, to: model.rows[c.span.to]!.name }
        : null,
      views: keep(c.views).map((v) => ({
        view: v.view,
        allocated: v.allocated,
        size: v.sizeText,
        active: v.activeText,
      })),
    };
  });
  const views: ApiGraphView[] = json.views.map((v) => ({
    name: v.name,
    ranLastFrame: v.ranLastFrame,
    renderSize: v.renderSize,
    scale: v.scale,
    divisor: v.divisor,
    dynamic: v.name === 'scene' ? 'not-applicable' : v.dynamic ? 'on' : 'off',
    ...(v.name !== 'scene' && v.dynamic && v.activeScale !== undefined
      ? { activeScale: v.activeScale }
      : {}),
    ...(v.name !== 'scene' && v.dynamic && v.active ? { active: v.active } : {}),
    queues: v.queues,
    exclude: v.exclude,
  }));
  const source = hud?.timings ? hud.timings.source : null;
  return {
    version: 1,
    view,
    gpu: {
      source,
      note: source === 'gpu' ? GPU_NOTE.gpu : source === 'none' ? GPU_NOTE.none : GPU_NOTE.nothing,
    },
    panic: hud?.panic ?? null,
    postFallback: hud?.postFallback ?? false,
    views: view ? views.filter((v) => v.name === view) : views,
    queues: json.queues,
    passes,
    resources,
    errors: model.graphErrors,
    warnings: model.looseWarnings,
  };
}

/** Where `registerEditorGraphHandlers` gets the graph and the HUD (the page's, or a test's). */
export type GraphGetSources = {
  describe: () => Promise<GraphDescribe | null>;
  hud: () => GraphGetHud | null;
};

export function pageGraphGetSources(): GraphGetSources {
  return {
    describe: () => getEngineClient().request('graph.describe', {}),
    hud: () => latestEvent('hud.tick')?.engine.host ?? null,
  };
}

export async function graphGetCall(src: GraphGetSources, raw: unknown): Promise<GraphGetResult> {
  const params = parseGraphGetParams(raw);
  let json: GraphDescribe | null;
  try {
    json = await src.describe();
  } catch (e) {
    throw createApiError(
      'noOutput',
      `the output did not answer graph.describe: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  if (!json) throw createApiError('noOutput', 'the output has no render graph yet (no GPU device)');
  return graphGet(json, src.hud(), params);
}

export function registerEditorGraphHandlers(
  reg: ApiHandlerRegistry,
  src: GraphGetSources = pageGraphGetSources(),
): void {
  registerApiHandler(reg, 'graph.get', (p) => graphGetCall(src, p));
}
