/**
 * F3 Render graph view, output side: the graph's structure and how every registered view runs it,
 * built only when asked (`graph.describe`; nothing per frame but the host's one `Map.set` per ran
 * view into `lastViewByName`).
 *
 * - `graphToJSON` over the LAST graph view of each registered view (`lastViewByName`, which keeps
 *   a view that skipped this frame: divisor, no output) + what only the host knows per view
 *   (`ranLastFrame`, `divisor`, `dynamic`). Why a view skips a pass is `passSkipReason` over this
 *   JSON (the panel's model computes it; not sent).
 * - A registered view that never ran is a normal entry from its HostView (resolution, render size,
 *   queues, exclude) with no passes and `ranLastFrame: false`.
 * - `source` per pass: the pass's own `GraphPass.source` merged with what the host knows of app
 *   passes (`appPassSource`; the user functions come from the engine service, `functionsOf`).
 * - `graphJSONRenderHost` keeps its meaning (views of the last frame; the test hooks use it).
 *
 * Plain functions over the host's state.
 */
import {
  getGraphPass,
  graphToJSON,
  renderSize,
  viewActiveRect,
  type GraphJSON,
  type PassSource,
} from '@render-riff/render-graph';
import { appPassSource } from './frame-capture';
import type { RenderHost } from './render-host';
import { presetSize } from './render-resolution';
import type { GraphDescribe, GraphDescribeSource } from './protocol/graph-describe';

/** Why a view does not run a pass (checked in this order). */
export type PassSkipReason = 'failed' | 'off' | 'not-in-view' | 'queue-off' | 'exclude';

type GraphPassJSON = GraphJSON['passes'][number];
type GraphViewJSON = GraphJSON['views'][number];

/**
 * `GraphJSON` of the output's graph with every registered view (in registration order). Same shape
 * as `HostGraphJSON` in `render-graph-view/model.ts` (F3-3, the consumer); keep them equal.
 */
export type HostGraphJSON = Omit<GraphJSON, 'passes' | 'views'> & {
  /** `source`: shader source the host knows (WGSL files, user function ids); absent = none. */
  passes: Array<GraphPassJSON & { source?: PassSource }>;
  views: Array<
    GraphViewJSON & {
      /** The view was in the host's last rendered frame, or ran within its last `divisor` frames. */
      ranLastFrame: boolean;
      /** Renders on every n-th host frame (`HostView.divisor`, default 1). */
      divisor: number;
      /** Takes part in dynamic resolution now (`HostView.dynamicResolution` and the setting on). */
      dynamic: boolean;
    }
  >;
};

export type DescribeGraphOptions = {
  /** User function ids a pass runs (by pass name). */
  functionsOf?: (pass: string) => readonly string[];
};

/** Why `v` does not run `p`; null = it runs it. */
export function passSkipReason(
  p: Pick<GraphPassJSON, 'name' | 'queue' | 'views' | 'enabled' | 'failed'>,
  v: Pick<GraphViewJSON, 'name' | 'queues' | 'exclude'>,
): PassSkipReason | null {
  if (p.failed) return 'failed';
  if (!p.enabled) return 'off';
  if (p.views && !p.views.includes(v.name)) return 'not-in-view';
  if (v.queues && !v.queues.includes(p.queue)) return 'queue-off';
  if (v.exclude.includes(p.name)) return 'exclude';
  return null;
}

function mergeSource(a?: PassSource, b?: PassSource): PassSource | undefined {
  const wgsl = [...new Set([...(a?.wgsl ?? []), ...(b?.wgsl ?? [])])];
  const functions = [...new Set([...(a?.functions ?? []), ...(b?.functions ?? [])])];
  if (!wgsl.length && !functions.length) return undefined;
  return { ...(wgsl.length ? { wgsl } : {}), ...(functions.length ? { functions } : {}) };
}

/** The output's graph and every registered view (see top); null before the device exists. */
export function describeGraphRenderHost(
  self: RenderHost,
  o: DescribeGraphOptions = {},
): HostGraphJSON | null {
  const g = self.graph_;
  if (!g) return null;
  const json = graphToJSON(g, [...self.lastViewByName.values()]);
  const ranNow = new Set(self.lastViews.map((v) => v.name));
  const byName = new Map(json.views.map((v) => [v.name, v]));
  const views = self.views.map((hv): HostGraphJSON['views'][number] => {
    const info = {
      // a divisor-n view skips n-1 of n host frames: it counts as ran when it ran within the last n
      ranLastFrame:
        ranNow.has(hv.name) ||
        self.index - 1 - (self.viewRates.get(hv)?.lastRanIndex ?? -Infinity) < (hv.divisor ?? 1),
      divisor: hv.divisor ?? 1,
      dynamic: !!hv.dynamicResolution && self.dynResOn,
    };
    const ran = byName.get(hv.name);
    if (ran) return { ...ran, ...info };
    // registered, never ran: what it would run at (no passes yet)
    const v = {
      resolution: hv.resolution?.() ?? presetSize(self.preset, hv.canvasSize()),
      scale: hv.scale ?? 1,
    };
    return {
      name: hv.name,
      resolution: { ...v.resolution },
      scale: v.scale,
      renderSize: renderSize(v),
      queues: hv.queues ? [...hv.queues] : null,
      exclude: [...(hv.exclude ?? [])],
      passes: [],
      activeScale: 1,
      active: viewActiveRect(v),
      ...info,
    };
  });
  const passes = json.passes.map((p): HostGraphJSON['passes'][number] => {
    const source = mergeSource(
      getGraphPass(g, p.name)?.source,
      appPassSource(p.name, o.functionsOf),
    );
    return source ? { ...p, source } : p;
  });
  return { ...json, passes, views };
}

/** The `graph.describe` reply (protocol DTO): `source` with language-tagged shader files. */
export function graphDescribeOf(j: HostGraphJSON): GraphDescribe {
  return {
    ...j,
    passes: j.passes.map(({ source, ...p }) => {
      if (!source) return p;
      const out: GraphDescribeSource = {};
      if (source.wgsl?.length)
        out.shaders = source.wgsl.map((path) => ({ language: 'wgsl', path }));
      if (source.functions?.length) out.functions = [...source.functions];
      return { ...p, source: out };
    }),
  };
}
