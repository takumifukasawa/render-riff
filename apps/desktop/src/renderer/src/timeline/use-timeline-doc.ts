/**
 * TB7b: the editor's timeline document `name` (TimelineDocs, TB2) for the Timeline panel: its
 * current version (re-rendered on every change: documents are immutable, the reference is the
 * snapshot), the bad-file banner and an `EditTarget` on it. Null without the store (design
 * reference, tests) or before the file was ever valid.
 */
import { useMemo, useSyncExternalStore } from 'react';
import type { TimelineAsset } from '@render-riff/timeline';
import { getTimelineDocs } from './docs-boot';
import {
  subscribeTimelineDocs,
  timelineDoc,
  timelineDocBanner,
  type TimelineDocBanner,
  type TimelineDocs,
} from './docs';
import { docsEditTarget, type EditTarget } from './edit-target';

export type TimelineDocView = {
  asset: TimelineAsset;
  banner: TimelineDocBanner | null;
  target: EditTarget;
};

const noop = () => () => {};

export function useTimelineDoc(
  name: string | null,
  docs: TimelineDocs | null = getTimelineDocs(),
): TimelineDocView | null {
  const asset = useSyncExternalStore(docs ? (cb) => subscribeTimelineDocs(docs, cb) : noop, () =>
    docs && name ? timelineDoc(docs, name) : null,
  );
  // the banner changes with a `status` change, which re-renders through the store above only
  // when the document changes too; read it on every render (cheap)
  const banner = docs && name ? timelineDocBanner(docs, name) : null;
  const target = useMemo(() => (docs && name ? docsEditTarget(docs, name) : null), [docs, name]);
  return useMemo(
    () => (asset && target ? { asset, banner, target } : null),
    [asset, banner, target],
  );
}
