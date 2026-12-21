/**
 * The editor page's render graph store and what it connects to (F3-4): the engine client's
 * `graph.describe`, the dock's panel presence and the cached `hud.tick`. Shared by the panel and
 * the `renderGraph.*` commands.
 */
import { getEngineClient, latestEvent, subscribeLatest } from '../host/engine-client';
import { panelPresence, subscribePanelPresence } from '../shell/panel-presence';
import { getFrameDebugger, type FrameDebuggerStore } from '../frame-debugger/store';
import { PANEL_IDS } from '../../../shared/panels';
import { getRenderGraph, type RenderGraphDeps, type RenderGraphStore } from './store';

export function pageRenderGraph(): RenderGraphStore {
  return getRenderGraph(() => getEngineClient().request('graph.describe', {}));
}

/** The Frame Debugger's page store (the same one its panel reads). */
export function pageFrameDebugger(): FrameDebuggerStore {
  return getFrameDebugger((req) => getEngineClient().request('frameDebugger.capture', req));
}

/** The page's panel presence and `hud.tick` (engine-client cache). */
export function pageRenderGraphDeps(): RenderGraphDeps {
  return {
    isShown: () => panelPresence(PANEL_IDS.renderGraph) === 'shown',
    subscribeShown: subscribePanelPresence,
    subscribeHud: (cb) =>
      subscribeLatest('hud.tick', () => {
        const host = latestEvent('hud.tick')?.engine.host;
        if (host)
          cb({
            timings: host.timings,
            viewFrames: host.viewFrames,
            panic: host.panic,
            postFallback: host.postFallback,
          });
      }),
  };
}
