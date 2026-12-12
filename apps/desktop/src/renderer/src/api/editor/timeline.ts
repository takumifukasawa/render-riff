/**
 * TB3 (decision 0029 §3): `timeline.list` / `timeline.get` answer from the editor's timeline
 * documents (the editor target, as `scene.get {layer: 'authored'}`), so a read after an edit in
 * the editor (panel, `timeline.apply`) sees it without a race with the output's copy.
 *
 * - A file with a valid version is the editor's document (`status: 'ok'`, also while the file on
 *   disk became bad: the app keeps the last valid one); `unsaved` says it differs from the file.
 * - A file never valid in this session shows its problems (bad / unreadable).
 * - `snapshot` is the newest main snapshot the editor applied (0: the files are not known yet).
 */
import type {
  TimelineGetResult,
  TimelineListEntry,
  TimelineListResult,
} from '../../../../shared/api/methods-timeline';
import { createApiError } from '../../../../shared/api/protocol';
import type { TimelineAsset } from '@render-riff/timeline';
import { getTimelineDocs } from '../../timeline/docs-boot';
import { timelineDocStatus, type TimelineDocFile, type TimelineDocs } from '../../timeline/docs';
import { registerApiHandler, type ApiHandlerRegistry } from '../registry';

export type EditorTimelineSources = () => TimelineDocs | null;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const byName = (docs: TimelineDocs | null): TimelineDocFile[] =>
  docs ? [...docs.files.values()].sort((a, b) => a.name.localeCompare(b.name)) : [];

/** A file listed by the API: a valid version, or the disk's problem (null: nothing to show). */
function entryOf(
  docs: TimelineDocs,
  f: TimelineDocFile,
): TimelineGetResult & { unsaved?: boolean } {
  if (f.history)
    return {
      name: f.name,
      status: 'ok',
      timeline: f.history.doc,
      unsaved: timelineDocStatus(docs, f.name) !== 'saved',
    };
  if (f.disk?.status === 'bad')
    return { name: f.name, status: 'bad', problems: [...f.disk.problems] };
  return { name: f.name, status: 'unreadable', problem: f.disk?.problems[0] ?? 'unknown' };
}

export function timelineList(docs: TimelineDocs | null): TimelineListResult {
  return {
    snapshot: docs?.seq ?? 0,
    timelines: byName(docs).map((f): TimelineListEntry => {
      const e = entryOf(docs!, f);
      if (e.status !== 'ok') return e;
      const a = e.timeline as TimelineAsset;
      return {
        name: e.name,
        status: 'ok',
        tickResolution: a.tickResolution,
        duration: a.duration,
        tracks: a.tracks.length,
        unsaved: e.unsaved === true,
      };
    }),
  };
}

export function timelineGet(docs: TimelineDocs | null, params: unknown): TimelineGetResult {
  if (!isRecord(params) || typeof params['name'] !== 'string' || params['name'] === '')
    throw createApiError('invalid', 'expected {name}', { path: ['name'] });
  const name = params['name'];
  const f = docs?.files.get(name);
  if (!docs || !f) {
    const names = byName(docs).map((x) => x.name);
    throw createApiError(
      'invalid',
      `no timeline "${name}" (timelines/${name}.timeline.json); timeline.list shows ${names.length === 0 ? 'none' : names.join(', ')}`,
      { path: ['name'], names },
    );
  }
  return entryOf(docs, f);
}

/** Registers `timeline.list` / `timeline.get` on the editor's registry. Returns unregister. */
export function registerEditorTimelineHandlers(
  api: ApiHandlerRegistry,
  src: EditorTimelineSources = getTimelineDocs,
): () => void {
  const offs = [
    registerApiHandler(api, 'timeline.list', () => timelineList(src())),
    registerApiHandler(api, 'timeline.get', (p) => timelineGet(src(), p)),
  ];
  return () => {
    for (const off of offs) off();
  };
}
