/**
 * Timeline panel logic that is neither the view model nor drawing (TB7a, decision 0029 §7 / §8):
 * which director and file the panel shows, what a wheel event does, the visible row window and
 * the texts. Plain data + functions, no React / DOM.
 */
import type { Scene } from '@render-riff/scene';
import { TIMELINE_DIRECTOR_COMPONENT, componentEnabled } from '@render-riff/scene';
import {
  formatBarBeat,
  ticksToSeconds,
  type TimelineAsset,
  type TimelineTempo,
} from '@render-riff/timeline';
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

// ---- TB7c: which timeline the panel shows (decision 0029 §7, U2) -------------------------------

const directorOf = (
  e: Scene['entities'][number],
  c: Scene['entities'][number]['components'][number],
): PanelDirector => {
  const t = (c.data as Record<string, unknown> | undefined)?.['timeline'];
  return { entity: e.id, component: c.id, timeline: typeof t === 'string' ? t : '', data: c.data };
};

/** Every Timeline Director of the scene (enabled or not), in scene order. */
export function sceneDirectors(scene: Scene | null): PanelDirector[] {
  const out: PanelDirector[] = [];
  for (const e of scene?.entities ?? [])
    for (const c of e.components)
      if (c.type === TIMELINE_DIRECTOR_COMPONENT) out.push(directorOf(e, c));
  return out;
}

/** The director of entity `id` (its first enabled one, else its first one); null: none. */
export function entityDirector(scene: Scene | null, id: string | null): PanelDirector | null {
  const e = id ? scene?.entities.find((x) => x.id === id) : undefined;
  if (!e) return null;
  const all = e.components.filter((c) => c.type === TIMELINE_DIRECTOR_COMPONENT);
  const c = all.find((x) => componentEnabled(x.data)) ?? all[0];
  return c ? directorOf(e, c) : null;
}

/** What the user / the selection picked (null: nothing yet = the main director). */
export type PanelChoice =
  { kind: 'director'; entity: string; component: string } | { kind: 'file'; name: string } | null;

/** What the panel shows: a director (and its file), or a file no director uses (no Preview). */
export type PanelSource = { director: PanelDirector | null; file: string | null };

/**
 * The choice made concrete: a picked director while it exists; a picked file (with the first
 * director that uses it, once one does); else the main director.
 */
export function resolvePanelChoice(scene: Scene | null, choice: PanelChoice): PanelSource {
  const all = sceneDirectors(scene);
  if (choice?.kind === 'director') {
    const d = all.find((x) => x.entity === choice.entity && x.component === choice.component);
    if (d) return { director: d, file: d.timeline || null };
  } else if (choice?.kind === 'file') {
    const d = all.find((x) => x.timeline === choice.name);
    return { director: d ?? null, file: choice.name };
  }
  const main = mainDirector(scene);
  return { director: main, file: main?.timeline || null };
}

/** Selection follow: the selected entity's director, else the choice stays (the last one shown). */
export function followSelection(
  scene: Scene | null,
  selected: string | null,
  current: PanelChoice,
): PanelChoice {
  const d = entityDirector(scene, selected);
  return d ? { kind: 'director', entity: d.entity, component: d.component } : current;
}

/** The toolbar Select's value of a source. */
export function sourceValue(s: PanelSource): string | null {
  if (s.director) return `director:${s.director.entity}/${s.director.component}`;
  return s.file ? `file:${s.file}` : null;
}

/** The choice of a Select value (null: not one of ours). */
export function choiceOfValue(value: string): PanelChoice {
  if (value.startsWith('file:')) return { kind: 'file', name: value.slice(5) };
  if (!value.startsWith('director:')) return null;
  const [entity, component] = value.slice(9).split('/');
  return entity && component ? { kind: 'director', entity, component } : null;
}

/** The project's timeline files no director of the scene uses (sorted). */
export function unassignedFiles(scene: Scene | null, files: Iterable<string>): string[] {
  const used = new Set(sceneDirectors(scene).map((d) => d.timeline));
  return [...new Set(files)].filter((f) => !used.has(f)).sort();
}

/** The toolbar Select: the scene's directors, then the files no director uses. */
export function timelineOptions(
  scene: Scene | null,
  files: Iterable<string>,
): { value: string; label: string }[] {
  const name = (id: string) => scene?.entities.find((e) => e.id === id)?.name ?? id;
  return [
    ...sceneDirectors(scene).map((d) => ({
      value: sourceValue({ director: d, file: null })!,
      label: `${name(d.entity)} · ${d.timeline || '(no timeline)'}`,
    })),
    ...unassignedFiles(scene, files).map((f) => ({
      value: `file:${f}`,
      label: `${f} (no director)`,
    })),
  ];
}

/** What the panel shows of a file no director uses (`message` says why it cannot). */
export function panelFileTimeline(name: string, files: TimelineSnapshot | null): PanelTimeline {
  if (!files) return { kind: 'empty', message: 'Loading timelines' };
  const f = files.timelines.find((t) => t.name === name);
  if (!f) return { kind: 'empty', message: `No file timelines/${name}.timeline.json` };
  if (f.status === 'ok') return { kind: 'ok', name: f.name, asset: f.timeline };
  const why = f.status === 'bad' ? (f.problems[0] ?? 'invalid') : f.problem;
  return { kind: 'empty', message: `${f.name}: ${why}` };
}

/** The playhead position of a pointer at `x` on the ruler: a whole display frame in [0, duration]. */
export function scrubFrame(
  x: number,
  viewport: { originTick: number; pxPerTick: number },
  tpf: number,
  duration: number,
): { frame: number; tick: number } {
  const raw = viewport.originTick + x / viewport.pxPerTick;
  const last = Math.floor(duration / tpf);
  const frame = Math.max(0, Math.min(last, Math.round(raw / tpf)));
  return { frame, tick: frame * tpf };
}

/** What the panel can show of the director's timeline file (`message` says why not). */
export type PanelTimeline =
  { kind: 'ok'; name: string; asset: TimelineAsset } | { kind: 'empty'; message: string };

export function panelTimeline(
  director: PanelDirector | null,
  files: TimelineSnapshot | null,
  /** RB2 (L8): the editor scene is there (before it loads no director is known yet). */
  sceneLoaded = true,
): PanelTimeline {
  if (!director && !sceneLoaded) return { kind: 'empty', message: 'Loading the scene' };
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
/** A frame number: whole, or up to 2 decimals when the position is off-frame (0037 §4.5). */
export function frameLabel(frame: number): string {
  const r = Math.round(frame);
  return Math.abs(frame - r) < 0.005 ? String(r) : String(Math.round(frame * 100) / 100);
}

/**
 * Tooltip of a position: seconds with 3 decimals, the frame, and with a tempo the bar.beat
 * (`1.000 s (frame 60) · 1.3`, 0037 §4.3).
 */
export function secondsTip(
  tick: number,
  tickResolution: number,
  ticksPerFrame: number,
  tempo?: TimelineTempo,
): string {
  const s = ticksToSeconds(tick, tickResolution);
  const base = `${s.toFixed(3)} s (frame ${frameLabel(tick / ticksPerFrame)})`;
  return tempo ? `${base} · ${formatBarBeat(tempo, tickResolution, tick)}` : base;
}

/** Highest scrollTop of a list `rows` tall inside `viewHeight`. */
export const maxScrollTop = (rows: number, rowHeight: number, viewHeight: number): number =>
  Math.max(0, rows * rowHeight - viewHeight);
