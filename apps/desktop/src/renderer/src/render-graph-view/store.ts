/**
 * Render graph panel state (F3-4, editor side): the output's graph as `graph.describe` last
 * answered it, the 4 Hz pass timings and view rates from `hud.tick`, and what the panel shows
 * (selected pass, view filter, hidden disabled passes, buffer columns). One store per editor page.
 * Plain data + functions; React reads it through `useRenderGraph`.
 *
 * Cost (f3-render-graph-view.md "性能", A6): nothing runs while the panel is hidden or closed
 * (`connectRenderGraph` drops its `hud.tick` subscription; no request is sent). While it is shown,
 * `graph.describe` is asked once at once and then on every 2nd `hud.tick` (2 Hz at the 4 Hz HUD),
 * never two at a time. A reply whose text equals the last one keeps the same object, so the rows
 * and columns are rebuilt only when the graph or a view's run changed.
 */
import { useSyncExternalStore } from 'react';
import { viewRates, type HostGraphJSON, type TimingsInput, type ViewFilter } from './model';

/** The part of a `hud.tick` the panel reads (`engine.host`). */
export type RenderGraphHud = {
  timings: TimingsInput | undefined;
  viewFrames: Readonly<Record<string, number>> | undefined;
  /** Panic action in effect (`off` / `bypass` / `blackout`); bypass excludes the post passes. */
  panic?: string;
  /** The post chain draws the fallback blit (a post pass failed, or panic bypass). */
  postFallback?: boolean;
};

export type RenderGraphOptions = {
  view: ViewFilter;
  hideDisabled: boolean;
  showBuffers: boolean;
};

export type RenderGraphState = {
  /** `empty` = the output answered null (no graph yet). */
  status: 'idle' | 'ready' | 'empty' | 'error';
  error: string | null;
  json: HostGraphJSON | null;
  timings: TimingsInput | null;
  /** fps by view name (difference of `viewFrames` between two ticks). */
  rates: Record<string, number>;
  /** From the last `hud.tick`: why post passes may be excluded in every view. */
  panic: string;
  postFallback: boolean;
  /** Name of the selected pass. */
  selected: string | null;
  options: RenderGraphOptions;
  /** `graph.describe` requests sent (the panel's `data-describes`: e2e checks none while hidden). */
  describes: number;
  /** F3-5: the last answer of "Frame Debugger" (e.g. the pass was not in the capture). */
  notice: string | null;
};

export type DescribeFn = () => Promise<HostGraphJSON | null>;

export type RenderGraphStore = {
  state: RenderGraphState;
  readonly listeners: Set<() => void>;
  readonly request: DescribeFn;
  readonly now: () => number;
  /** `hud.tick`s since the panel was shown (describe on every 2nd). */
  ticks: number;
  inFlight: boolean;
  lastText: string | null;
  prevFrames: Readonly<Record<string, number>> | undefined;
  prevAt: number;
};

export function createRenderGraphStore(
  request: DescribeFn,
  now: () => number = () => performance.now(),
): RenderGraphStore {
  return {
    state: {
      status: 'idle',
      error: null,
      json: null,
      timings: null,
      rates: {},
      panic: 'off',
      postFallback: false,
      selected: null,
      options: { view: null, hideDisabled: false, showBuffers: false },
      describes: 0,
      notice: null,
    },
    listeners: new Set(),
    request,
    now,
    ticks: 0,
    inFlight: false,
    lastText: null,
    prevFrames: undefined,
    prevAt: 0,
  };
}

function setState(s: RenderGraphStore, patch: Partial<RenderGraphState>): void {
  s.state = { ...s.state, ...patch };
  for (const l of [...s.listeners]) l();
}

export function subscribeRenderGraph(s: RenderGraphStore, cb: () => void): () => void {
  s.listeners.add(cb);
  return () => void s.listeners.delete(cb);
}

/** One `graph.describe` (skipped while one is in flight). */
export async function describeRenderGraph(s: RenderGraphStore): Promise<void> {
  if (s.inFlight) return;
  s.inFlight = true;
  setState(s, { describes: s.state.describes + 1 });
  try {
    const json = await s.request();
    if (!json) {
      s.lastText = null;
      setState(s, { status: 'empty', error: null, json: null });
      return;
    }
    const text = JSON.stringify(json);
    if (text === s.lastText && s.state.status === 'ready') return;
    s.lastText = text;
    setState(s, { status: 'ready', error: null, json });
  } catch (e) {
    setState(s, { status: 'error', error: e instanceof Error ? e.message : String(e) });
  } finally {
    s.inFlight = false;
  }
}

/** A `hud.tick` while the panel is shown: timings, rates, and describe on every 2nd tick. */
export function hudTickRenderGraph(s: RenderGraphStore, hud: RenderGraphHud): void {
  const at = s.now();
  const cur = hud.viewFrames ?? {};
  const rates = viewRates(s.prevFrames, cur, (at - s.prevAt) / 1000);
  s.prevFrames = cur;
  s.prevAt = at;
  setState(s, {
    timings: hud.timings ?? null,
    rates,
    panic: hud.panic ?? 'off',
    postFallback: hud.postFallback ?? false,
  });
  s.ticks++;
  if (s.ticks % 2 === 0) void describeRenderGraph(s);
}

/** What `connectRenderGraph` needs of the page (panel presence, the HUD). */
export type RenderGraphDeps = {
  isShown: () => boolean;
  subscribeShown: (cb: () => void) => () => void;
  subscribeHud: (cb: (hud: RenderGraphHud) => void) => () => void;
};

/**
 * Follow the panel's presence: while shown, listen to `hud.tick` and describe (once at once, then
 * 2 Hz); hidden or closed, listen to nothing. Returns the function that disconnects.
 */
export function connectRenderGraph(s: RenderGraphStore, deps: RenderGraphDeps): () => void {
  let offHud: (() => void) | null = null;
  const follow = () => {
    const shown = deps.isShown();
    if (shown && !offHud) {
      s.ticks = 0;
      s.prevFrames = undefined;
      offHud = deps.subscribeHud((h) => hudTickRenderGraph(s, h));
      void describeRenderGraph(s);
    } else if (!shown && offHud) {
      offHud();
      offHud = null;
    }
  };
  const offShown = deps.subscribeShown(follow);
  follow();
  return () => {
    offShown();
    offHud?.();
    offHud = null;
  };
}

export function selectPassRenderGraph(s: RenderGraphStore, pass: string | null): void {
  setState(s, { selected: pass });
}

export function setNoticeRenderGraph(s: RenderGraphStore, notice: string | null): void {
  setState(s, { notice });
}

export function setOptionsRenderGraph(
  s: RenderGraphStore,
  patch: Partial<RenderGraphOptions>,
): void {
  setState(s, { options: { ...s.state.options, ...patch } });
}

let pageStore: RenderGraphStore | null = null;

/** The page's store (created on first use with `request`). */
export function getRenderGraph(request: DescribeFn): RenderGraphStore {
  pageStore ??= createRenderGraphStore(request);
  return pageStore;
}

/** Tests: forget the page's store. */
export function resetRenderGraphForTest(): void {
  pageStore = null;
}

export function useRenderGraph(s: RenderGraphStore): RenderGraphState {
  return useSyncExternalStore(
    (cb) => subscribeRenderGraph(s, cb),
    () => s.state,
  );
}
