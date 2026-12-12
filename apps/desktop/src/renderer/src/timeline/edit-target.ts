/**
 * Timeline panel editing, the document it edits (TB7b, decision 0029 §1 / §2). `EditTarget` is
 * what the panel needs of one timeline document: its current version, one-step edits and the
 * replace transaction of a drag. `docsEditTarget` puts it on the editor's `TimelineDocs` (TB2);
 * tests and the design reference use plain objects. Every refusal comes back as one line of text
 * (the panel shows it and writes it to the Console). Plain data + functions.
 *
 * Commit after a drag: the moves were checked incrementally (`checkTimelineEdit`); the commit runs
 * the full check. To keep the store and the output mirror in step, the full check runs here FIRST
 * and a refused result cancels the transaction (the store sends the mirror back to the start);
 * only then `commitTimelineDocTx`, whose own throw is then not expected (caught all the same).
 */
import type { DocEditResult, DocOp, DocProblem, TimelineAsset } from '@render-riff/timeline';
import {
  beginTimelineDocTx,
  cancelTimelineDocTx,
  commitTimelineDocTx,
  editTimelineDoc,
  replaceTimelineDocTx,
  timelineDoc,
  timelineDocFile,
  type TimelineDocs,
} from './docs';

export type EditTarget = {
  /** The current document (null: none to edit). */
  doc(): TimelineAsset | null;
  /** One undo step; null = applied, else why not. */
  apply(ops: readonly DocOp[], label: string): string | null;
  /** Open the drag's replace transaction; false when it cannot (no document, one already open). */
  begin(label: string): boolean;
  /** One drag move (ops from the drag-start document); null = applied, else why not (the last valid state stays). */
  replace(ops: readonly DocOp[]): string | null;
  /** End the drag as one undo step; null = done, else why not (the start document is back). */
  commit(): string | null;
  /** Drop the drag: the start document is back. */
  cancel(): void;
};

const problemText = (p: DocProblem | undefined): string =>
  p ? (p.path ? `${p.path}: ${p.message}` : p.message) : 'invalid timeline';

/** One line for a refused edit. */
export function editProblem(r: DocEditResult): string | null {
  if (r.ok) return null;
  const e = r.error;
  if (e.reason === 'invalid') return problemText(e.problems[0]);
  return e.message;
}

export function docsEditTarget(docs: TimelineDocs, name: string): EditTarget {
  return {
    doc: () => timelineDoc(docs, name),
    apply: (ops, label) =>
      ops.length === 0 ? null : editProblem(editTimelineDoc(docs, name, ops, label)),
    begin: (label) => beginTimelineDocTx(docs, name, 'replace', label),
    replace: (ops) => editProblem(replaceTimelineDocTx(docs, name, ops)),
    commit: () => {
      const h = timelineDocFile(docs, name)?.history;
      if (!h?.tx) return null;
      if (h.tx.mode === 'replace' && h.tx.ops.length > 0 && h.check) {
        const problems = h.check(h.doc);
        if (problems) {
          cancelTimelineDocTx(docs, name);
          return `The drag result is not a valid timeline (${problemText(problems[0])}); it was undone`;
        }
      }
      try {
        commitTimelineDocTx(docs, name);
        return null;
      } catch (e) {
        return e instanceof Error ? e.message : String(e);
      }
    },
    cancel: () => void cancelTimelineDocTx(docs, name),
  };
}
