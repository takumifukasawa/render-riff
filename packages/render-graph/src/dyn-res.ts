/**
 * Dynamic resolution (decision 0011 #12, T419): the controller that picks a per-view active
 * scale from the measured GPU frame time, and the active rect of a render target at that scale.
 * Only the viewport shrinks (the targets keep their size), so a pass renders into the rect
 * `PassContext.activeRect` and samples within it. Lives in render-graph because `View` and
 * `PassContext` carry the contract; the host owns the state per view.
 *
 * Plain data + functions (dyn-res.test.ts).
 */

export const DYN_RES_MIN = 0.5;
export const DYN_RES_MAX = 1;
export const DYN_RES_STEP = 0.05;
/** Consecutive frames above `LOWER_ABOVE` x budget before one step down. */
export const DYN_RES_LOWER_FRAMES = 10;
/** Consecutive frames below `RAISE_BELOW` x budget before one step up. */
export const DYN_RES_RAISE_FRAMES = 30;
export const DYN_RES_LOWER_ABOVE = 0.9;
export const DYN_RES_RAISE_BELOW = 0.7;

export type DynRes = {
  /** 0.5..1.0 in steps of 0.05. */
  scale: number;
  /** Consecutive frames above the lower threshold / below the raise threshold. */
  over: number;
  under: number;
};

export function createDynRes(): DynRes {
  return { scale: DYN_RES_MAX, over: 0, under: 0 };
}

const round2 = (x: number) => Math.round(x * 100) / 100;

/**
 * One frame. `frameGpuMs` null (no GPU timestamps) resets to 1.0: without a measurement the
 * controller must not guess. Returns the next state.
 */
export function stepDynRes(s: DynRes, frameGpuMs: number | null, budgetMs: number): DynRes {
  if (frameGpuMs === null || !(budgetMs > 0)) return createDynRes();
  const over = frameGpuMs > budgetMs * DYN_RES_LOWER_ABOVE ? s.over + 1 : 0;
  const under = frameGpuMs < budgetMs * DYN_RES_RAISE_BELOW ? s.under + 1 : 0;
  if (over >= DYN_RES_LOWER_FRAMES) {
    return { scale: round2(Math.max(DYN_RES_MIN, s.scale - DYN_RES_STEP)), over: 0, under: 0 };
  }
  if (under >= DYN_RES_RAISE_FRAMES) {
    return { scale: round2(Math.min(DYN_RES_MAX, s.scale + DYN_RES_STEP)), over: 0, under: 0 };
  }
  return { scale: s.scale, over, under };
}

export type ActiveRect = { x: number; y: number; width: number; height: number };

/**
 * The active rect inside a render target of `size` at `activeScale` (default 1 = the full
 * target). Anchored at the origin, rounded up to whole pixels, at least 1 px.
 */
export function activeRectOf(size: { width: number; height: number }, activeScale = 1): ActiveRect {
  const k = Math.min(1, Math.max(0, activeScale));
  return {
    x: 0,
    y: 0,
    width: Math.min(size.width, Math.max(1, Math.ceil(size.width * k - 1e-6))),
    height: Math.min(size.height, Math.max(1, Math.ceil(size.height * k - 1e-6))),
  };
}
