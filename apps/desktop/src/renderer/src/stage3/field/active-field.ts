/**
 * The 3D grid field's `fieldUpdate` is editable any time, but its `FieldPass` exists only while the
 * stage-3 view is open. Same seam as `stage3/vfx/active-layer.ts`: `Stage3View` publishes its field
 * pass here; the editable-function registry applies through it. An edit made while no pass is
 * running is kept and handed to the next pass as soon as it is published.
 */
import type { ApplyOutcome } from '../../live/apply-controller';
import { isFailedApplyStatus } from '../../live/apply-metrics';
import type { AppFieldPass } from './field';
import { sourceFieldPass, applyUpdateFieldPass } from '@render-riff/field';

let pass: AppFieldPass | null = null;
/** Latest text applied or queued from the editor / read from disk (null = none yet). */
let source: string | null = null;
/** The last text whose apply went live (R401: a new pass starts from it when `source` failed). */
let good: string | null = null;
/** Did the apply of `source` fail (known only for applies whose outcome came back)? */
let sourceFailed = false;

/** Record the outcome of applying `text` (ignored when a newer text replaced it meanwhile). */
async function track(
  text: string,
  run: Promise<ApplyOutcome | null>,
): Promise<ApplyOutcome | null> {
  const o = await run;
  if (o && o.status === 'applied') good = text;
  if (o && source === text) sourceFailed = isFailedApplyStatus(o.status);
  return o;
}

export function activeFieldPass(): AppFieldPass | null {
  return pass;
}

/**
 * Publish (or retract with null) the running pass; a known source is handed to it. When the
 * newest source is known to have failed, the last good one is handed instead (a new pass, e.g.
 * after a device restore, has no previous pipeline to keep drawing).
 */
export function setActiveFieldPass(next: AppFieldPass | null): void {
  pass = next;
  const text = sourceFailed && good !== null ? good : source;
  if (next && text !== null && sourceFieldPass(next) !== text)
    void track(text, applyUpdateFieldPass(next, text));
}

/** The saved file's text (read when the view opens), unless an editor edit is already newer. */
export function seedFieldSource(text: string): void {
  if (source !== null) return;
  source = text;
  if (pass && sourceFieldPass(pass) !== text) void track(text, applyUpdateFieldPass(pass, text));
}

/**
 * Apply `glsl` as the field's `fieldUpdate`. Resolves null when no pass is running or its GPU is
 * not attached yet (the text is kept and applied on attach).
 */
export async function applyFieldUpdate(glsl: string): Promise<ApplyOutcome | null> {
  source = glsl;
  sourceFailed = false;
  return pass ? track(glsl, applyUpdateFieldPass(pass, glsl)) : null;
}

/** Test seam: forget everything. */
export function resetActiveField(): void {
  pass = null;
  source = null;
  good = null;
  sourceFailed = false;
}
