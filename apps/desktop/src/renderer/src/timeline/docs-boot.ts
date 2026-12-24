/**
 * EDITOR window: the page's one `TimelineDocs` (decision 0029 §2, TB2). Fed by main's timeline
 * snapshots (`timeline:snapshot` push + a first `timeline:get`), saved through `timeline:save`,
 * refusals / overrides written to the Console, every file flushed on pagehide (window close, quit)
 * and before a project switch (`flushEditorTimelines`).
 */
import { appendConsoleLog, getConsoleLog } from '../console/console-log';
import type { TimelineFilesApi } from '../../../shared/preload-api';
import {
  applyTimelineSnapshot,
  createTimelineDocs,
  flushTimelineDocs,
  type TimelineDocs,
} from './docs';
import { getParamAliases } from './param-aliases';

let current: TimelineDocs | null = null;

/** The page's timeline documents (null before boot, or without the preload API). */
export const getTimelineDocs = (): TimelineDocs | null => current;

export function bootTimelineDocs(
  api: TimelineFilesApi | undefined = window.api?.timelineFiles,
): TimelineDocs | null {
  if (current || !api) return current;
  const docs = createTimelineDocs({
    save: (name, text) => api.save(name, text),
    get: () => api.get(),
    canonicalParam: (id) => getParamAliases().map.get(id) ?? id,
    log: (level, message) => appendConsoleLog(getConsoleLog(), { level, source: 'file', message }),
  });
  current = docs;
  api.onSnapshot((s) => applyTimelineSnapshot(docs, s));
  void api.get().then(
    (s) => applyTimelineSnapshot(docs, s),
    (e: unknown) => console.warn('[timeline] could not read the timeline files', e),
  );
  window.addEventListener('pagehide', () => void flushTimelineDocs(docs));
  return docs;
}

/** Save every unsaved timeline now; false when a write failed (project switch, PF04). */
export async function flushEditorTimelines(): Promise<boolean> {
  return current ? flushTimelineDocs(current) : true;
}
