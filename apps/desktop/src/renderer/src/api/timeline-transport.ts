/**
 * The timeline transport operations shared by the external API (`timeline.*` methods, answered
 * in the output window) and the palette commands (`timeline.*`, run in either window) (TL10,
 * decision 0028 §6 / §9). Both reach the engine service's main director through a
 * `TimelineTransport` (in-process in the output, the engine client in the editor); the checks and
 * the answers (always the `timeline.state` after the call) live here. Plain data + functions.
 */
import type {
  ApiTimelineState,
  TimelinePreviewParams,
  TimelineSeekParams,
} from '../../../shared/api/methods-timeline';
import { createApiError } from '../../../shared/api/protocol';

export type TimelineTransport = {
  state(): Promise<ApiTimelineState>;
  /** Start / pause the director's clock. */
  transport(playing: boolean): Promise<void>;
  setPreview(on: boolean): Promise<void>;
  /** Answers after the frame that evaluated the seek (its `seq`). */
  seek(to: TimelineSeekParams): Promise<ApiTimelineState>;
};

const SEEK_KEYS = ['tick', 'frame', 'seconds'] as const;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Why `v` is not one of `{tick}` / `{frame}` / `{seconds}` (a finite number >= 0), else null. */
export function seekProblem(v: unknown): string | null {
  if (!isRecord(v)) return 'expected {tick} or {frame} or {seconds}';
  const keys = Object.keys(v);
  const unknown = keys.find((k) => !(SEEK_KEYS as readonly string[]).includes(k));
  if (unknown !== undefined) return `unknown key ${unknown} (use one of tick, frame, seconds)`;
  if (keys.length !== 1) return 'give exactly one of tick, frame, seconds';
  const n = v[keys[0]!];
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0)
    return `${keys[0]} must be a finite number >= 0`;
  return null;
}

/** The checked seek target; throws `invalid` (path = the offending key) otherwise. */
export function parseSeekParams(v: unknown): TimelineSeekParams {
  const problem = seekProblem(v);
  if (problem) {
    const keys = isRecord(v) ? Object.keys(v) : [];
    throw createApiError('invalid', problem, { path: keys.length === 1 ? keys : [] });
  }
  return v as TimelineSeekParams;
}

/** `{on?: boolean}`; throws `invalid` otherwise. */
export function parsePreviewParams(v: unknown): TimelinePreviewParams {
  if (v === undefined || v === null) return {};
  if (!isRecord(v) || Object.keys(v).some((k) => k !== 'on'))
    throw createApiError('invalid', 'expected {on?: boolean}', { path: [] });
  if (v['on'] !== undefined && typeof v['on'] !== 'boolean')
    throw createApiError('invalid', 'on must be a boolean', { path: ['on'] });
  return v as TimelinePreviewParams;
}

/** The scene has no director: there is no clock to run (`disabled`, 0028 §8). */
async function requireDirector(t: TimelineTransport): Promise<ApiTimelineState> {
  const s = await t.state();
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

export async function playTimeline(
  t: TimelineTransport,
  playing: boolean,
): Promise<ApiTimelineState> {
  await requireDirector(t);
  await t.transport(playing);
  return t.state();
}

/** Timeline stop = pause and back to tick 0 (not the editor's Play Stop). */
export async function stopTimeline(t: TimelineTransport): Promise<ApiTimelineState> {
  await requireDirector(t);
  await t.transport(false);
  return t.seek({ tick: 0 });
}

export async function seekTimeline(
  t: TimelineTransport,
  params: unknown,
): Promise<ApiTimelineState> {
  const to = parseSeekParams(params);
  await requireDirector(t);
  return t.seek(to);
}

/** Preview on / off; no `on` toggles. Works without a director (the toggle is the transport's). */
export async function previewTimeline(
  t: TimelineTransport,
  params: unknown,
): Promise<ApiTimelineState> {
  const { on } = parsePreviewParams(params);
  const next = on ?? !(await t.state()).previewing;
  await t.setPreview(next);
  return t.state();
}
