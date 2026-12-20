/**
 * TL21 (decision 0028 §8 / §9): the Timeline Director's inspector rows, as plain data. The
 * `timeline` dropdown lists the project's timeline files (`timeline.list`'s source, the TL07
 * snapshot); a name with no file stays selectable and is marked missing. The Edit Preview toggle
 * drives `timeline.preview` for this director and shows `previewing` of `timeline.state`.
 */
import type { TimelineSnapshot } from '../../../shared/timeline-files';

export type DirectorTimelineOption = { value: string; label: string; disabled?: boolean };

/** No file is assigned (`timeline: ""`). */
export const NO_TIMELINE_LABEL = 'None';
export const MISSING_SUFFIX = ' (missing)';
export const INVALID_SUFFIX = ' (invalid)';

/** The snapshot is known (main has scanned the folder at least once). */
const known = (files: TimelineSnapshot | null): files is TimelineSnapshot =>
  files !== null && files.seq > 0;

/**
 * The dropdown's options for director timeline `current`: None, then every file (a `bad` /
 * `unreadable` one is listed but cannot be chosen), and `current` itself marked missing when no
 * file has that name (the snapshot must be known, else nothing is claimed missing).
 */
export function directorTimelineOptions(
  current: string,
  files: TimelineSnapshot | null,
): { options: DirectorTimelineOption[]; missing: boolean } {
  const options: DirectorTimelineOption[] = [{ value: '', label: NO_TIMELINE_LABEL }];
  const entries = known(files) ? files.timelines : [];
  for (const e of entries)
    options.push(
      e.status === 'ok'
        ? { value: e.name, label: e.name }
        : { value: e.name, label: `${e.name}${INVALID_SUFFIX}`, disabled: e.name !== current },
    );
  const missing = known(files) && current !== '' && !entries.some((e) => e.name === current);
  if (missing) options.push({ value: current, label: `${current}${MISSING_SUFFIX}` });
  else if (!known(files) && current !== '') options.push({ value: current, label: current });
  return { options, missing };
}

/** Whether `current` names a file that parsed (the director has a usable timeline). */
export function timelineUsable(current: string, files: TimelineSnapshot | null): boolean {
  if (current === '' || !known(files)) return false;
  return files.timelines.some((e) => e.name === current && e.status === 'ok');
}

export type PreviewToggle = { on: boolean; disabled: boolean; reason: string | null };

/**
 * The Edit Preview toggle: `previewing` from `timeline.state` (false while unknown); disabled with
 * a reason when the director has no usable timeline, is not an enabled director of the scene, or
 * Play is running (Preview shows only in Edit, 0028 §9).
 */
export function previewToggleState(o: {
  timeline: string;
  files: TimelineSnapshot | null;
  playing: boolean;
  /** The scene has this director as an enabled one (`timeline.state.director` is not null). */
  active: boolean;
  previewing: boolean;
}): PreviewToggle {
  const on = o.previewing;
  if (o.playing)
    return { on, disabled: true, reason: 'Edit Preview applies in Edit only (Play is running)' };
  if (o.timeline === '') return { on, disabled: true, reason: 'Choose a timeline to preview' };
  if (!timelineUsable(o.timeline, o.files))
    return {
      on,
      disabled: true,
      reason: known(o.files)
        ? `Timeline "${o.timeline}" is missing or invalid`
        : 'Timeline files are not loaded yet',
    };
  if (!o.active)
    return { on, disabled: true, reason: 'This director is disabled (enable the component)' };
  return { on, disabled: false, reason: null };
}
