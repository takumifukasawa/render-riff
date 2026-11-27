/**
 * The 3D grid field's `fieldUpdate` is editable any time, but its `FieldPass` exists only while the
 * stage-3 view is open. Same seam as `stage3/vfx/active-layer.ts`: `Stage3View` publishes its field
 * pass here; the editable-function registry applies through it. An edit made while no pass is
 * running is kept and handed to the next pass as soon as it is published.
 */
import type { ApplyOutcome } from '../../live/apply-controller';
import type { AppFieldPass } from './field';
import { sourceFieldPass, applyUpdateFieldPass } from '@render-riff/field';

let pass: AppFieldPass | null = null;
/** Latest text applied or queued from the editor / read from disk (null = none yet). */
let source: string | null = null;

export function activeFieldPass(): AppFieldPass | null {
  return pass;
}

/** Publish (or retract with null) the running pass; a known source is handed to it. */
export function setActiveFieldPass(next: AppFieldPass | null): void {
  pass = next;
  if (next && source !== null && sourceFieldPass(next) !== source)
    void applyUpdateFieldPass(next, source);
}

/** The saved file's text (read when the view opens), unless an editor edit is already newer. */
export function seedFieldSource(text: string): void {
  if (source !== null) return;
  source = text;
  if (pass && sourceFieldPass(pass) !== text) void applyUpdateFieldPass(pass, text);
}

/**
 * Apply `glsl` as the field's `fieldUpdate`. Resolves null when no pass is running or its GPU is
 * not attached yet (the text is kept and applied on attach).
 */
export async function applyFieldUpdate(glsl: string): Promise<ApplyOutcome | null> {
  source = glsl;
  return pass ? applyUpdateFieldPass(pass, glsl) : null;
}

/** Test seam: forget everything. */
export function resetActiveField(): void {
  pass = null;
  source = null;
}
