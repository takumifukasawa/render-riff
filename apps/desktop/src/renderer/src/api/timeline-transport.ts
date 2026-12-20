/**
 * The timeline transport operations shared by the external API (`timeline.*` methods, answered
 * in the output window) and the palette commands (`timeline.*`, run in either window) (TL10,
 * decision 0028 §6 / §9; TL17: a `director` param, default the main director). Both reach the
 * engine service's directors through a
 * `TimelineTransport` (in-process in the output, the engine client in the editor); the checks and
 * the answers (always the `timeline.state` after the call) live here. Plain data + functions.
 */
import type {
  ApiTimelineState,
  TimelineDirectorParam,
  TimelineDirectorParams,
  TimelinePreviewParams,
  TimelineSeekParams,
} from '../../../shared/api/methods-timeline';
import { createApiError } from '../../../shared/api/protocol';

/** TL17: a director (entity + component); undefined = the main director. */
export type TimelineDirectorRef = { entity: string; component: string };

export type TimelineTransport = {
  /** `timeline.state` of `director` (default the main one; unknown: `director` null). */
  state(director?: TimelineDirectorRef): Promise<ApiTimelineState>;
  /** Start / pause the director's clock. */
  transport(playing: boolean, director?: TimelineDirectorRef): Promise<void>;
  /** Preview on / off (every director). */
  setPreview(on: boolean): Promise<void>;
  /** Answers after the frame that evaluated the seek (its `seq`). */
  seek(to: TimelineSeekParams): Promise<ApiTimelineState>;
};

const SEEK_KEYS = ['tick', 'frame', 'seconds'] as const;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * TL17: why `v` is not a director param (`{entity, component, timeline?}`; `timeline` ignored),
 * else null.
 */
export function directorProblem(v: unknown): string | null {
  if (!isRecord(v)) return 'director must be {entity, component}';
  const extra = Object.keys(v).find((k) => k !== 'entity' && k !== 'component' && k !== 'timeline');
  if (extra !== undefined) return `director: unknown key ${extra} (use entity, component)`;
  for (const k of ['entity', 'component'] as const)
    if (typeof v[k] !== 'string' || v[k] === '') return `director.${k} must be a non-empty string`;
  if (v['timeline'] !== undefined && typeof v['timeline'] !== 'string')
    return 'director.timeline must be a string';
  return null;
}

/** The director's entity + component (the param without `timeline`). */
const directorRef = (d: TimelineDirectorParam | undefined): TimelineDirectorRef | undefined =>
  d ? { entity: d.entity, component: d.component } : undefined;

/** Why `v` is not one of `{tick}` / `{frame}` / `{seconds}` (a finite number >= 0) plus an optional `director`, else null. */
export function seekProblem(v: unknown): string | null {
  if (!isRecord(v)) return 'expected {tick} or {frame} or {seconds}';
  const keys = Object.keys(v).filter((k) => k !== 'director' && k !== 'scrub');
  const unknown = keys.find((k) => !(SEEK_KEYS as readonly string[]).includes(k));
  if (unknown !== undefined)
    return `unknown key ${unknown} (use one of tick, frame, seconds; optional director, scrub)`;
  if (v['scrub'] !== undefined && typeof v['scrub'] !== 'boolean') return 'scrub must be a boolean';
  if (keys.length !== 1) return 'give exactly one of tick, frame, seconds';
  const n = v[keys[0]!];
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0)
    return `${keys[0]} must be a finite number >= 0`;
  if (v['director'] !== undefined) return directorProblem(v['director']);
  return null;
}

/** The checked seek target; throws `invalid` (path = the offending key) otherwise. */
export function parseSeekParams(v: unknown): TimelineSeekParams {
  const problem = seekProblem(v);
  if (problem) {
    const keys = isRecord(v) ? Object.keys(v) : [];
    const path = problem.startsWith('director')
      ? ['director']
      : problem.startsWith('scrub')
        ? ['scrub']
        : keys.filter((k) => k !== 'director' && k !== 'scrub');
    throw createApiError('invalid', problem, { path: path.length === 1 ? path : [] });
  }
  return v as TimelineSeekParams;
}

/** `{director?}` (state / play / pause / stop); throws `invalid` otherwise. */
export function parseDirectorParams(v: unknown): TimelineDirectorParams {
  if (v === undefined || v === null) return {};
  if (!isRecord(v) || Object.keys(v).some((k) => k !== 'director'))
    throw createApiError('invalid', 'expected {director?: {entity, component}}', { path: [] });
  if (v['director'] === undefined) return {};
  const problem = directorProblem(v['director']);
  if (problem) throw createApiError('invalid', problem, { path: ['director'] });
  return v as TimelineDirectorParams;
}

/** `{on?: boolean, director?}`; throws `invalid` otherwise. */
export function parsePreviewParams(v: unknown): TimelinePreviewParams {
  if (v === undefined || v === null) return {};
  if (!isRecord(v) || Object.keys(v).some((k) => k !== 'on' && k !== 'director'))
    throw createApiError('invalid', 'expected {on?: boolean, director?: {entity, component}}', {
      path: [],
    });
  if (v['on'] !== undefined && typeof v['on'] !== 'boolean')
    throw createApiError('invalid', 'on must be a boolean', { path: ['on'] });
  if (v['director'] !== undefined) {
    const problem = directorProblem(v['director']);
    if (problem) throw createApiError('invalid', problem, { path: ['director'] });
  }
  return v as TimelinePreviewParams;
}

/**
 * `s` (an answer about `director`); a named director the answer does not know (not an enabled
 * director of the scene, or one gone by the time an operation ran: RA1) is `invalid`.
 */
function named(director: TimelineDirectorRef | undefined, s: ApiTimelineState): ApiTimelineState {
  if (director && !s.director)
    throw createApiError(
      'invalid',
      `no enabled timeline director ${director.entity}/${director.component} in the scene (timeline.state names the main one)`,
      { path: ['director'] },
    );
  return s;
}

/** TL17: the state of `director`; an unknown one (not an enabled director of the scene) is `invalid`. */
async function stateOf(
  t: TimelineTransport,
  director: TimelineDirectorRef | undefined,
): Promise<ApiTimelineState> {
  return named(director, await t.state(director));
}

/** The scene has no director: there is no clock to run (`disabled`, 0028 §8); an unknown one: `invalid`. */
async function requireDirector(
  t: TimelineTransport,
  director: TimelineDirectorRef | undefined,
): Promise<ApiTimelineState> {
  const s = await stateOf(t, director);
  if (!s.director)
    throw createApiError(
      'disabled',
      'the scene has no timeline director (add a Timeline Director component)',
      {
        reason: 'noDirector',
      },
    );
  return s;
}

/** `timeline.state {director?}`. */
export async function timelineState(
  t: TimelineTransport,
  params: unknown,
): Promise<ApiTimelineState> {
  const { director } = parseDirectorParams(params);
  return stateOf(t, directorRef(director));
}

export async function playTimeline(
  t: TimelineTransport,
  playing: boolean,
  params?: unknown,
): Promise<ApiTimelineState> {
  const director = directorRef(parseDirectorParams(params).director);
  await requireDirector(t, director);
  await t.transport(playing, director);
  return stateOf(t, director);
}

/** Timeline stop = pause and back to tick 0 (not the editor's Play Stop). */
export async function stopTimeline(
  t: TimelineTransport,
  params?: unknown,
): Promise<ApiTimelineState> {
  const director = directorRef(parseDirectorParams(params).director);
  await requireDirector(t, director);
  await t.transport(false, director);
  return named(director, await t.seek(director ? { tick: 0, director } : { tick: 0 }));
}

export async function seekTimeline(
  t: TimelineTransport,
  params: unknown,
): Promise<ApiTimelineState> {
  const to = parseSeekParams(params);
  const director = directorRef(to.director);
  await requireDirector(t, director);
  return named(director, await t.seek(director ? { ...to, director } : to));
}

/**
 * Preview on / off; no `on` toggles. Preview is global (0028 §8 / §9: every director): `director`
 * only selects whose state is the answer (it must exist). Works without a director (the toggle
 * is the transport's).
 */
export async function previewTimeline(
  t: TimelineTransport,
  params: unknown,
): Promise<ApiTimelineState> {
  const { on, director: d } = parsePreviewParams(params);
  const director = directorRef(d);
  const before = await stateOf(t, director);
  const next = on ?? !before.previewing;
  await t.setPreview(next);
  return stateOf(t, director);
}
