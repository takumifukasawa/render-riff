/**
 * TL05 (decision 0028 §8): the Timeline Director component. Data:
 * `{timeline: "<name>", bindings?: {<binding name>: <entity id>}, playOnAwake: true,
 * wrap: "loop" | "hold" | "stop", enabled: true}`. Several may sit in a scene; the first enabled
 * one in scene order is the main director (`ctx.timeline`). `timeline: ""` = none assigned yet.
 * Absent `playOnAwake` / `wrap` read as their defaults (true / "hold").
 */
import { isId, isPlainObject, optionalBool } from './checks';
import type { PropMeta } from './script';
import type { JsonObject } from './types';

export const TIMELINE_DIRECTOR_COMPONENT = 'timelineDirector';
export const TIMELINE_WRAPS = ['loop', 'hold', 'stop'] as const;
export type TimelineWrap = (typeof TIMELINE_WRAPS)[number];
export const DEFAULT_TIMELINE_WRAP: TimelineWrap = 'hold';

export function defaultTimelineDirectorData(): JsonObject {
  return { timeline: '', playOnAwake: true, wrap: DEFAULT_TIMELINE_WRAP };
}

/** The inspector's rows (strings / booleans / enums; `bindings` is data-only). */
export const TIMELINE_DIRECTOR_PROPS: readonly PropMeta[] = [
  { key: 'timeline', kind: 'string', label: 'Timeline', default: '' },
  { key: 'playOnAwake', kind: 'boolean', label: 'Play On Awake', default: true },
  {
    key: 'wrap',
    kind: 'enum',
    label: 'Wrap',
    default: DEFAULT_TIMELINE_WRAP,
    options: TIMELINE_WRAPS,
  },
];

/** null when `d` is valid Timeline Director data, else what is wrong (with the fix). */
export function timelineDirectorProblem(d: JsonObject): string | null {
  if (typeof d['timeline'] !== 'string')
    return 'timeline must be a timeline name (a string; "" = none)';
  if (!optionalBool(d, 'playOnAwake')) return 'playOnAwake must be a boolean';
  const wrap = d['wrap'];
  if (wrap !== undefined && !(TIMELINE_WRAPS as readonly unknown[]).includes(wrap))
    return `wrap must be one of ${TIMELINE_WRAPS.join(', ')}`;
  const bindings = d['bindings'];
  if (bindings !== undefined) {
    if (!isPlainObject(bindings)) return 'bindings must be an object {<binding name>: <entity id>}';
    for (const [name, id] of Object.entries(bindings)) {
      if (!isId(name)) return 'bindings: a binding name must be a non-empty string';
      if (!isId(id)) return `bindings.${name} must be an entity id (a non-empty string)`;
    }
  }
  if (!optionalBool(d, 'enabled')) return 'enabled must be a boolean';
  return null;
}

/** The director's `wrap` (absent = "hold"). */
export function timelineDirectorWrap(d: JsonObject): TimelineWrap {
  const w = d['wrap'];
  return (TIMELINE_WRAPS as readonly unknown[]).includes(w)
    ? (w as TimelineWrap)
    : DEFAULT_TIMELINE_WRAP;
}

/** The director's `playOnAwake` (absent = true). */
export function timelineDirectorPlayOnAwake(d: JsonObject): boolean {
  return d['playOnAwake'] !== false;
}
