/**
 * F3-5: Render Graph -> Frame Debugger (Q-F36 (a)). The Frame Debugger captures the `game` view
 * only (`FRAME_CAPTURE_VIEW`, host/frame-capture.ts), so only passes the game view ran link;
 * the others are disabled with the reason. Opening shows the Frame Debugger panel, captures when
 * needed and selects the pass by name (`openPassFrameDebugger`).
 */
import { openPassFrameDebugger, type FrameDebuggerStore } from '../frame-debugger/store';
import type { PassRow } from './model';
import { describeRenderGraph, setNoticeRenderGraph, type RenderGraphStore } from './store';

/** A link capture older than this is taken again (the scene may have changed since). */
export const LINK_CAPTURE_STALE_MS = 2000;
/** The graph text at the capture each Frame Debugger store last made for a link. */
const linkedGraph = new WeakMap<FrameDebuggerStore, string | null>();

/** The view the Frame Debugger captures: `game` (the output picture), else the first view. */
export const FRAME_DEBUGGER_VIEW = 'game';
export function captureViewName(views: readonly string[]): string | null {
  return views.includes(FRAME_DEBUGGER_VIEW) ? FRAME_DEBUGGER_VIEW : (views[0] ?? null);
}

export type LinkState = { enabled: boolean; reason: string | null };

/** Whether "Frame Debugger" can open this pass, and why not (`views`: the graph's view names). */
export function frameDebuggerLink(row: PassRow, views: readonly string[]): LinkState {
  const view = captureViewName(views);
  const c = row.views.find((v) => v.view === view);
  if (!view || !c) return { enabled: false, reason: 'The output has no view to capture.' };
  if (c.state === 'ran') return { enabled: true, reason: null };
  return {
    enabled: false,
    reason: `The Frame Debugger captures the ${view} view only; there: ${c.reason ?? c.state}.`,
  };
}

export type OpenInFrameDebuggerResult = { pass: string; ok: boolean; message: string | null };

/**
 * Show the Frame Debugger, capture if needed, select `pass`. The graph is described once first (F3R M2).
 * A pass the graph says the game view does not run is refused without a capture; an unknown
 * graph just tries and lets the capture decide. A capture older than `LINK_CAPTURE_STALE_MS`, or
 * one made before the graph changed, is taken again (F3R L1).
 */
export async function openInFrameDebugger(
  rg: RenderGraphStore,
  fd: FrameDebuggerStore,
  pass: string,
  showFrameDebugger: () => void,
): Promise<OpenInFrameDebuggerResult> {
  // the panel does not describe while hidden: refresh once so the decision uses the current graph
  await describeRenderGraph(rg);
  const p = rg.state.json?.passes.find((x) => x.name === pass);
  const viewNames = rg.state.json?.views.map((v) => v.name) ?? [];
  const name = captureViewName(viewNames);
  const game = rg.state.json?.views.find((v) => v.name === name);
  let message: string | null = null;
  if (rg.state.json && !p) message = `Pass "${pass}" is not in the render graph.`;
  else if (rg.state.json && !game) message = 'The output has no view to capture.';
  else if (game && !game.passes.includes(pass))
    message = `Pass "${pass}" is not run by the ${name} view, which is the only view the Frame Debugger captures.`;
  if (message === null) {
    showFrameDebugger();
    const graphText = rg.lastText;
    const changed = linkedGraph.has(fd) && linkedGraph.get(fd) !== graphText;
    const r = await openPassFrameDebugger(fd, pass, changed ? 0 : LINK_CAPTURE_STALE_MS);
    linkedGraph.set(fd, graphText);
    if (!r.ok) message = r.message;
  }
  setNoticeRenderGraph(rg, message);
  return { pass, ok: message === null, message };
}
