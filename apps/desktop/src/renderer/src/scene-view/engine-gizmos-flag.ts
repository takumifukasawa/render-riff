/**
 * SV02 development flag (decision 0018 addendum "SV02 look and rollout", SV02-Q4): the engine draws
 * the Scene view's editor parts (helpers, icons, gizmo, selection outline) instead of the editor's
 * 2D overlay. Off by default; the 2D overlay stays the default until every part exists (SV02f
 * switches it and deletes this flag).
 *
 * On with `?engineGizmos=1` on the page URL: main appends it to both windows when
 * `RENDER_RIFF_ENGINE_GIZMOS=1` is set in an unpackaged app (main/engine-gizmos-flag.ts); an e2e
 * opening its own page may add it. SV02a: the editor sends its Scene view state
 * (`sceneView.state`) and the output computes the part lists; nothing is drawn by the engine yet.
 */
export const ENGINE_GIZMOS_QUERY = 'engineGizmos';

export function engineGizmosRequested(search: string): boolean {
  return new URLSearchParams(search).get(ENGINE_GIZMOS_QUERY) === '1';
}

/** This page's flag (false outside a page, e.g. in unit tests). */
export function engineGizmosOn(): boolean {
  return typeof location !== 'undefined' && engineGizmosRequested(location.search);
}
