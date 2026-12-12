/**
 * Timeline panel logic that is neither the view model nor drawing (TB7a, decision 0029 §7 / §8):
 * which director and file the panel shows, what a wheel event does, the visible row window and
 * the texts. Plain data + functions, no React / DOM.
 */
import type { Scene } from '@render-riff/scene';
import { TIMELINE_DIRECTOR_COMPONENT, componentEnabled } from '@render-riff/scene';
import { ticksToSeconds, type TimelineAsset } from '@render-riff/timeline';
import type { TimelineSnapshot } from '../../../shared/timeline-files';

/** The director the panel follows: the first enabled one in scene order (the main director, 0028 §6). */
export type PanelDirector = {
  entity: string;
  component: string;
  timeline: string;
  /** The component data (its `bindings` table resolves track bindings). */
  data: unknown;
};

export function mainDirector(scene: Scene | null): PanelDirector | null {
  if (!scene) return null;
  for (const e of scene.entities)
    for (const c of e.components)
      if (c.type === TIMELINE_DIRECTOR_COMPONENT && componentEnabled(c.data)) {
        const t = (c.data as Record<string, unknown> | undefined)?.['timeline'];
        return {
          entity: e.id,
          component: c.id,
          timeline: typeof t === 'string' ? t : '',
          data: c.data,
        };
      }
  return null;
}

/** What the panel can show of the director's timeline file (`message` says why not). */
export type PanelTimeline =
  { kind: 'ok'; name: string; asset: TimelineAsset } | { kind: 'empty'; message: string };

export function panelTimeline(
  director: PanelDirector | null,
  files: TimelineSnapshot | null,
): PanelTimeline {
  if (!director) return { kind: 'empty', message: 'No Timeline Director in the scene' };
  if (!director.timeline)
    return { kind: 'empty', message: 'The Timeline Director has no timeline' };
  if (!files) return { kind: 'empty', message: 'Loading timelines' };
  const f = files.timelines.find((t) => t.name === director.timeline);
  if (!f) return { kind: 'empty', message: `No file timelines/${director.timeline}.timeline.json` };
  if (f.status === 'ok') return { kind: 'ok', name: f.name, asset: f.timeline };
  const why = f.status === 'bad' ? (f.problems[0] ?? 'invalid') : f.problem;
  return { kind: 'empty', message: `${f.name}: ${why}` };
}

export type WheelInput = {
  deltaX: number;
  deltaY: number;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
};

export type WheelAction =
  | { kind: 'zoom'; factor: number }
  | { kind: 'scroll-x'; dx: number }
  | { kind: 'scroll-y'; dy: number };

/** Zoom per wheel notch (deltaY 100 px) at most; smooth trackpads send small deltas. */
export const ZOOM_PER_100 = 1.25;

/** Mod+wheel zooms around the pointer, Shift+wheel (or a horizontal wheel) scrolls sideways, else vertical. */
export function wheelAction(e: WheelInput): WheelAction {
  if (e.ctrlKey || e.metaKey) {
    const d = Math.max(-300, Math.min(300, e.deltaY));
    return { kind: 'zoom', factor: Math.pow(ZOOM_PER_100, -d / 100) };
  }
  if (e.shiftKey) return { kind: 'scroll-x', dx: e.deltaX || e.deltaY };
  if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return { kind: 'scroll-x', dx: e.deltaX };
  return { kind: 'scroll-y', dy: e.deltaY };
}

/** Indices `[first, last)` of the rows to render / draw (with `overscan` rows each side). */
export function visibleRowWindow(
  scrollTop: number,
  viewHeight: number,
  rowHeight: number,
  total: number,
  overscan = 2,
): { first: number; last: number } {
  const first = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
  const last = Math.min(total, Math.ceil((scrollTop + viewHeight) / rowHeight) + overscan);
  return { first: Math.min(first, last), last };
}

/** Ruler label of a frame (display frames, decision 0029 D5). */
export const frameLabel = (frame: number): string => String(Math.round(frame));

/** Tooltip of a position: seconds with 3 decimals (the frame shown separately). */
export function secondsTip(tick: number, tickResolution: number, ticksPerFrame: number): string {
  const s = ticksToSeconds(tick, tickResolution);
  return `${s.toFixed(3)} s (frame ${Math.round(tick / ticksPerFrame)})`;
}

/** Highest scrollTop of a list `rows` tall inside `viewHeight`. */
export const maxScrollTop = (rows: number, rowHeight: number, viewHeight: number): number =>
  Math.max(0, rows * rowHeight - viewHeight);
