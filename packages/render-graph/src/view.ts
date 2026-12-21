/**
 * A view = camera data + render resolution (base x scale) + which queues / passes it runs
 * (decision 0011 #4, #13). The graph keeps no list of views: the caller hands it the views to run
 * this frame (the scene view may run at half rate: the caller just leaves it out on odd frames).
 */
import { activeRectOf, type ActiveRect } from './dyn-res';
import { scaleSize } from './resources';

export interface View<V = unknown> {
  /** Unique per frame; also the key of the view's resources. */
  name: string;
  /** Camera data for the passes (the graph never reads it). */
  camera: V;
  /** Base render resolution (preset: 720p / 1080p / 4K / native). */
  resolution: { width: number; height: number };
  /** Per-view resolution scale (default 1). */
  scale?: number;
  /**
   * Dynamic resolution (T419, decision 0011 #12): the fraction of the render size the passes
   * draw into, 0.5..1 (default 1 = the full target). Set only for the Game view and the output
   * window (never the Scene view). The targets keep their size; see `activeRectOf`.
   */
  activeScale?: number;
  /** Queues this view runs (default: all). */
  queues?: readonly string[];
  /** Pass names to skip in this view (e.g. post off in the scene view). */
  exclude?: readonly string[];
  /** Textures of `external` declarations for this view (e.g. the canvas texture). */
  external?: Readonly<Record<string, GPUTexture>>;
}

export function renderSize(v: Pick<View, 'resolution' | 'scale'>): {
  width: number;
  height: number;
} {
  return scaleSize(v.resolution, v.scale ?? 1);
}

/** Does view `v` run pass `p`? (Enabled state is the graph's, checked separately.) */
export function viewRuns(
  v: Pick<View, 'name' | 'queues' | 'exclude'>,
  p: { name: string; queue: string; views?: readonly string[] },
): boolean {
  if (v.queues && !v.queues.includes(p.queue)) return false;
  if (v.exclude?.includes(p.name)) return false;
  if (p.views && !p.views.includes(v.name)) return false;
  return true;
}

/** The rect of the view's render targets the passes draw into (the full target at scale 1). */
export function viewActiveRect(v: Pick<View, 'resolution' | 'scale' | 'activeScale'>): ActiveRect {
  return activeRectOf(renderSize(v), v.activeScale);
}
