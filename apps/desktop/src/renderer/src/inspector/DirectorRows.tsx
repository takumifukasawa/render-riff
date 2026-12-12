/**
 * TL21 (decision 0028 §8 / §9): the Timeline Director's `timeline` dropdown (the project's timeline
 * files) and its Edit Preview toggle. The files come from main's TL07 snapshot (the source of
 * `timeline.list`); `previewing` comes from `timeline.state` of THIS director, asked on mount, on
 * every `script.overrides` (the timeline layer changed) and after a toggle.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ScenePath } from '@render-riff/scene';
import type { ApiTimelineState } from '../../../shared/api/methods-timeline';
import type { TimelineSnapshot } from '../../../shared/timeline-files';
import { previewTimeline } from '../api/timeline-transport';
import { clientTransport } from '../commands/timeline-commands';
import { getEngineClient, useEngineEvent } from '../host/engine-client';
import { Select } from '../kit';
import { setEntityValue } from '../scene/scene-edits';
import type { EntityRowCtx } from './EntityRows';
import { Toggle } from './controls';
import { directorTimelineOptions, previewToggleState } from './director-timeline-model';

/** The project's timeline files (null until main's snapshot arrives; a stale one is dropped). */
function useTimelineFiles(): TimelineSnapshot | null {
  const [files, setFiles] = useState<TimelineSnapshot | null>(null);
  useEffect(() => {
    const api = window.api?.timelineFiles;
    if (!api) return;
    let alive = true;
    const take = (s: TimelineSnapshot) =>
      setFiles((cur) => (alive && (cur === null || s.seq >= cur.seq) ? s : cur));
    void api.get().then(take, () => undefined);
    const off = api.onSnapshot(take);
    return () => {
      alive = false;
      off();
    };
  }, []);
  return files;
}

/**
 * `timeline.state` of one director (null: not asked yet / the output is not answering). RA1: only
 * the answer to the latest request is taken (the mount / `script.overrides` effect and a toggle's
 * refresh ask independently; an older answer arriving late is dropped).
 */
function useDirectorState(
  entity: string,
  component: string,
): [ApiTimelineState | null, () => Promise<void>] {
  const [state, setState] = useState<ApiTimelineState | null>(null);
  const overrides = useEngineEvent('script.overrides');
  const latest = useRef(0);
  const fetchState = useCallback(async (): Promise<void> => {
    const id = ++latest.current;
    const s = await getEngineClient()
      .request('timeline.state', { director: { entity, component } })
      .catch(() => null);
    if (id === latest.current) setState(s);
  }, [entity, component]);
  useEffect(() => {
    void fetchState();
    // unmount / a newer ask: an answer still on its way is not taken
    return () => void ++latest.current;
  }, [fetchState, overrides]);
  return [state, fetchState];
}

/** The director item's `timeline` name ("" = none assigned). */
function timelineNameOf(ctx: EntityRowCtx, type: string): string {
  const item = ctx.entity.components.find((c) => c.id === ctx.componentId && c.type === type);
  const v = item?.data['timeline'];
  return typeof v === 'string' ? v : '';
}

/** The `timeline` row: a dropdown of the timeline files; choosing one is a scene edit (undoable). */
export function DirectorTimelineRow(p: { ctx: EntityRowCtx; type: string }) {
  const { ctx, type } = p;
  const files = useTimelineFiles();
  const path: ScenePath = ['components', ctx.componentId ?? '', 'data', 'timeline'];
  const name = timelineNameOf(ctx, type);
  const { options, missing } = directorTimelineOptions(name, files);
  return (
    <Select
      aria-label={`${type} Timeline`}
      testId={`inspector-prop-${type}-timeline`}
      className="rr-grow-line"
      options={options}
      value={name}
      disabled={ctx.readOnly || ctx.componentId === undefined}
      tip={missing ? `No file timelines/${name}.timeline.json in the project` : undefined}
      onChange={(next) =>
        void setEntityValue(ctx.store, ctx.entity.id, path, next, `Set ${type} Timeline`)
      }
    />
  );
}

/** The Edit Preview row: drives `timeline.preview` for this director and mirrors `previewing`. */
export function DirectorPreviewRow(p: { ctx: EntityRowCtx; type: string }) {
  const { ctx, type } = p;
  const files = useTimelineFiles();
  const [state, refresh] = useDirectorState(ctx.entity.id, ctx.componentId ?? '');
  const toggle = previewToggleState({
    timeline: timelineNameOf(ctx, type),
    files,
    playing: ctx.store.play !== null,
    active: state?.director != null,
    previewing: state?.previewing ?? false,
  });
  const disabled = toggle.disabled || ctx.componentId === undefined;
  const click = () => {
    const director = { entity: ctx.entity.id, component: ctx.componentId ?? '' };
    void previewTimeline(clientTransport(getEngineClient()), { on: !toggle.on, director })
      .catch(() => undefined)
      .then(refresh);
  };
  return (
    <Toggle
      on={toggle.on}
      testId={`inspector-director-preview-${type}`}
      disabled={disabled}
      title={toggle.reason ?? (toggle.on ? 'On: click to turn off' : 'Off: click to turn on')}
      onClick={click}
    >
      {toggle.on ? 'On' : 'Off'}
    </Toggle>
  );
}
