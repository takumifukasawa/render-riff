/**
 * G5P4: the timelines in a Rename / Delete of the Project panel. A track on a live param of a post
 * or material file (`post.<name>.*`, `material.<name>.*`) keeps the param's id. The editor owns the timeline documents (unsaved
 * edits, undo), so the panel edits them here, one undo step a timeline, instead of main.
 */
import { docOfParam, renamedParams, renameTrackOps } from '../../../shared/project-doc-folders';
import type { RenamedItem } from '../../../shared/project-rename-refs';
import {
  editTimelineDoc,
  flushTimelineDocs,
  timelineDoc,
  type TimelineDocs,
} from '../timeline/docs';
import type { FileRef, TimelineRename } from './file-ops-model';

/** The post and material files the timelines' param tracks use. */
export function timelineRefs(docs: TimelineDocs | null): FileRef[] {
  const out: FileRef[] = [];
  for (const name of docs?.files.keys() ?? [])
    for (const t of timelineDoc(docs!, name)?.tracks ?? []) {
      const path = t.kind === 'param' ? docOfParam(t.param) : null;
      if (path !== null) out.push({ path, by: `timeline "${name}"` });
    }
  return out;
}

/** After `item` was renamed: move the tracks to the new param ids and save. */
export async function renameTimelines(
  docs: TimelineDocs | null,
  item: RenamedItem,
): Promise<TimelineRename> {
  const out: TimelineRename = { updated: [], problems: [] };
  const params = renamedParams(item);
  if (!params || !docs) return out;
  for (const name of docs.files.keys()) {
    const doc = timelineDoc(docs, name);
    if (!doc) {
      out.problems.push(
        `Timeline "${name}" could not be read: a track on ${params.from}* keeps the old name.`,
      );
      continue;
    }
    const ops = renameTrackOps(doc, params);
    if (ops.length === 0) continue;
    const r = editTimelineDoc(docs, name, ops, `Rename ${item.from}`);
    if (r.ok) out.updated.push({ name, count: ops.length });
    else
      out.problems.push(
        `Timeline "${name}" could not be changed (${r.error.reason}): its tracks on ${params.from}* keep the old name.`,
      );
  }
  if (out.updated.length > 0 && !(await flushTimelineDocs(docs)))
    out.problems.push('A timeline could not be saved (see the Timeline panel).');
  return out;
}
