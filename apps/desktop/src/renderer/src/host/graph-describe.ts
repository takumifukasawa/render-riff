/**
 * F3 Render graph view, output side: the graph's structure and how every registered view runs it,
 * built only when asked (`graph.describe`; nothing per frame but the host's one `Map.set` per ran
 * view into `lastViewByName`).
 *
 * - `graphToJSON` over the LAST graph view of each registered view (`lastViewByName`, which keeps
 *   a view that skipped this frame: divisor, no output) + what only the host knows per view
 *   (`ranLastFrame`, `divisor`, `dynamic`) + why each pass the view does not run is skipped.
 * - A registered view that never ran is `ran: false` with its name and host fields only.
 * - `source` per pass: the pass's own `GraphPass.source` merged with what the host knows of app
 *   passes (`appPassSource`; the user functions come from the engine service, `functionsOf`).
 * - `graphJSONRenderHost` keeps its meaning (views of the last frame; the test hooks use it).
 *
 * Plain functions over the host's state.
 */
import {
  getGraphPass,
  graphToJSON,
  type GraphJSON,
  type PassSource,
} from '@render-riff/render-graph';
import { appPassSource } from './frame-capture';
import type { RenderHost } from './render-host';

/** Why a view does not run a pass (checked in this order). */
export type PassSkipReason = 'failed' | 'off' | 'not-in-view' | 'queue-off' | 'exclude';

type GraphPassJSON = GraphJSON['passes'][number];
type GraphViewJSON = GraphJSON['views'][number];

/** What the host knows of a registered view. */
export type HostViewInfo = {
  name: string;
  /** The view ran in the host's last graph frame (`graphJSONRenderHost`'s views). */
  ranLastFrame: boolean;
  /** Renders on every n-th host frame (`HostView.divisor`, default 1). */
  divisor: number;
  /** Takes part in dynamic resolution now (`HostView.dynamicResolution` and the setting on). */
  dynamic: boolean;
};

export type HostGraphViewJSON =
  /** Registered, never ran yet: no graph view to describe. */
  | (HostViewInfo & { ran: false })
  /** The view as it ran last (`GraphJSON` view) + the reason for every pass it skips. */
  | (GraphViewJSON & HostViewInfo & { ran: true; skipped: Record<string, PassSkipReason> });

export type HostGraphPassJSON = GraphPassJSON & {
  /** Shader source the host knows (WGSL files, user function ids); absent = not described. */
  source?: PassSource;
};

/** `GraphJSON` of the output's graph with every registered view (in registration order). */
export type HostGraphJSON = Omit<GraphJSON, 'views' | 'passes'> & {
  passes: HostGraphPassJSON[];
  views: HostGraphViewJSON[];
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
  const views = self.views.map((hv): HostGraphViewJSON => {
    const info: HostViewInfo = {
      name: hv.name,
      ranLastFrame: ranNow.has(hv.name),
      divisor: hv.divisor ?? 1,
      dynamic: !!hv.dynamicResolution && self.dynResOn,
    };
    const v = byName.get(hv.name);
    if (!v) return { ...info, ran: false };
    const skipped: Record<string, PassSkipReason> = {};
    for (const p of json.passes) {
      const r = passSkipReason(p, v);
      if (r) skipped[p.name] = r;
    }
    return { ...v, ...info, ran: true, skipped };
  });
  const passes = json.passes.map((p): HostGraphPassJSON => {
    const source = mergeSource(
      getGraphPass(g, p.name)?.source,
      appPassSource(p.name, o.functionsOf),
    );
    return source ? { ...p, source } : p;
  });
  return { ...json, passes, views };
}
