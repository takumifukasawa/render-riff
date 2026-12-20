/**
 * EDITOR window (decision 0031 D25, task TBR3a): the field-edit router. Only the FIELD call sites
 * (inspector field rows, post-process rows, the Scene view gizmo) write through here; structural
 * and other callers (add / remove component, actor kind, enabled, camera live, Align to View,
 * project drops, `commands.run`, `scene.apply`) keep calling scene-edits.ts, which never records
 * (scene-edits.ts imports nothing from timeline/).
 *
 * - Source `ui` and Record active on a recordable field of an authored entity: the record session
 *   (timeline/record-session.ts) keys it at the playhead; the scene is not written (D5).
 * - Anything else (Record off / suspended, a field that cannot record, source `api`: D24): the
 *   scene write of today (`setEntityValue` / `beginValueDrag`).
 *
 * `useFieldDrag` holds a row's drag and cancels it when the row unmounts (a drag left open would
 * keep the scene / the timeline transaction busy).
 */
import { useEffect, useMemo, useRef } from 'react';
import type { Entity, ScenePath } from '@render-riff/scene';
import { beginValueDrag, setEntityValue } from '../scene/scene-edits';
import type { EditorScene } from '../scene/scene-store';
import {
  beginRecordDrag,
  getAppRecorder,
  recordFieldEdit,
  recordRoutes,
  type Recorder,
} from '../timeline/record-session';

/** Who asks: the editor UI, or the external API (never records, D24). */
export type FieldEditSource = 'ui' | 'api';

export type FieldEditOptions = {
  source?: FieldEditSource;
  /** The field's display step (the record's change tolerance is half of it). */
  step?: number;
  /** The entity as the row shows it (the record's start values). */
  shown?: Entity;
  /** The recorder (default the page's). */
  recorder?: Recorder | null;
};

/** A field drag: the scene's coalescing drag, or a record drag. */
export type FieldDrag = {
  update: (value: unknown) => boolean;
  end: () => void;
  cancel: () => void;
  /**
   * The pointer capture was lost (window blur, ...): a record drag cancels (0031 D6); absent (the
   * scene's drag): the owner ends it, keeping what was done (R412).
   */
  lost?: () => void;
};

function recorderFor(
  s: EditorScene,
  id: string,
  path: ScenePath,
  opts: FieldEditOptions,
): Recorder | null {
  if (opts.source === 'api') return null;
  const rec = opts.recorder === undefined ? getAppRecorder() : opts.recorder;
  return rec && recordRoutes(rec, s, id, path) ? rec : null;
}

/** Whether an edit of `path` on `id` would record now (no side effect). */
export function fieldEditRecords(
  s: EditorScene,
  id: string,
  path: ScenePath,
  opts: FieldEditOptions = {},
): boolean {
  return recorderFor(s, id, path, opts) !== null;
}

/** A typed field value: one key step while recording, else one scene step. */
export function setFieldValue(
  s: EditorScene,
  id: string,
  path: ScenePath,
  value: unknown,
  label: string,
  opts: FieldEditOptions = {},
): boolean {
  const rec = recorderFor(s, id, path, opts);
  if (!rec) return setEntityValue(s, id, path, value, label);
  return recordFieldEdit(
    rec,
    {
      store: s,
      entity: id,
      path,
      label,
      step: opts.step ?? 0,
      ...(opts.shown ? { shown: opts.shown } : {}),
    },
    value,
  );
}

/** A field drag (scrub / gizmo): a record drag while recording, else the scene's drag. */
export function beginFieldDrag(
  s: EditorScene,
  id: string,
  path: ScenePath,
  label: string,
  opts: FieldEditOptions = {},
): FieldDrag | null {
  const rec = recorderFor(s, id, path, opts);
  if (!rec) return beginValueDrag(s, id, path, label);
  return beginRecordDrag(rec, {
    store: s,
    entity: id,
    path,
    label,
    step: opts.step ?? 0,
    ...(opts.shown ? { shown: opts.shown } : {}),
  });
}

/**
 * React: a row's field drag. `begin` replaces any drag still held; the drag is cancelled when the
 * row unmounts (B1 review: no transaction is left open behind a removed row). This cleanup is the
 * parent's and runs before the kit field's own unmount `lost` (React runs passive cleanups
 * parent-first), so an unmounted row reverts the value; R412 "a lost drag keeps what was done"
 * applies only to a capture lost while the row stays mounted.
 */
export function useFieldDrag(): {
  begin: (d: FieldDrag | null) => void;
  update: (value: unknown) => void;
  end: () => void;
  cancel: () => void;
  /** The pointer capture was lost: `FieldDrag.lost`, else `end` (NumberField's `onDragLost`). */
  lost: () => void;
} {
  const ref = useRef<FieldDrag | null>(null);
  useEffect(
    () => () => {
      ref.current?.cancel();
      ref.current = null;
    },
    [],
  );
  return useMemo(
    () => ({
      begin: (d: FieldDrag | null) => {
        ref.current?.cancel();
        ref.current = d;
      },
      update: (value: unknown) => void ref.current?.update(value),
      end: () => {
        ref.current?.end();
        ref.current = null;
      },
      cancel: () => {
        ref.current?.cancel();
        ref.current = null;
      },
      lost: () => {
        const d = ref.current;
        ref.current = null;
        if (d?.lost) d.lost();
        else d?.end();
      },
    }),
    [],
  );
}
