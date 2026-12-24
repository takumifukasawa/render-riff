/**
 * S1H: views that rest (`HostView.resting`): the stage-1 view while the stage-3 view covers it. A
 * resting view stays registered but is not executed and its canvas texture is not asked for. Its
 * targets and the histories passes keep per view (the full pass's feedback, the post passes' `prev`)
 * are freed (`releaseGraphView` -> `GraphPass.releaseView`), so nothing of the picture before the
 * rest can come back: its first frame afterwards starts like a new view's.
 *
 * A resting view is drawn all the same on a frame no other view draws (the stage-3 view has no
 * WebGPU context, say): every host frame ends in a submit, on which applies and the after-frame
 * listeners wait.
 */
import { releaseGraphView, type GraphPass } from '@render-riff/render-graph';
import type { HostTimings, HostView, RenderHost } from './render-host';

export function isResting(v: Pick<HostView, 'resting'>): boolean {
  return v.resting?.() === true;
}

/** Free what the graph holds of a resting view (once: a view that did not run since has nothing). */
export function releaseRestingView(self: RenderHost, name: string): void {
  if (!self.graph_ || !self.lastViewByName.delete(name)) return;
  releaseGraphView(self.graph_, name);
}

/**
 * The timings without the last numbers of resting views: their `<view>/<pass>` entries and the
 * `compute/<pass>` ones of passes that run in no other view.
 */
export function timingsOfActiveViews(
  t: HostTimings,
  views: readonly HostView[],
  passes: readonly Pick<GraphPass, 'name' | 'views'>[],
): HostTimings {
  const resting = new Set(views.filter(isResting).map((v) => v.name));
  if (resting.size === 0) return t;
  const stale = new Set(
    passes
      .filter((p) => p.views?.length && p.views.every((n) => resting.has(n)))
      .map((p) => `compute/${p.name}`),
  );
  return {
    ...t,
    passes: t.passes.filter(
      ({ name }) => !stale.has(name) && !resting.has(name.slice(0, name.indexOf('/'))),
    ),
  };
}
