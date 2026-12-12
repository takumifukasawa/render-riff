/**
 * TB7b: the editor's timeline document `name` (TimelineDocs, TB2) for the Timeline panel: its
 * current version (re-rendered on every change: documents are immutable, the reference is the
 * snapshot), the bad-file banner and an `EditTarget` on it. Null without the store (design
 * reference, tests) or before the file was ever valid.
 */
import { useCallback, useMemo, useRef, useSyncExternalStore } from 'react';
import type { TimelineAsset } from '@render-riff/timeline';
import { getTimelineDocs } from './docs-boot';
import {
  subscribeTimelineDocs,
  timelineDoc,
  timelineDocBanner,
  timelineDocStatus,
  type TimelineDocBanner,
  type TimelineDocStatus,
  type TimelineDocs,
} from './docs';
import { docsEditTarget, type EditTarget } from './edit-target';

export type TimelineDocView = {
  asset: TimelineAsset;
  banner: TimelineDocBanner | null;
  target: EditTarget;
  /** RB2: the file's save state (status changes re-render through the `status` change). */
  status: TimelineDocStatus | null;
};

const noop = () => () => {};

export function useTimelineDoc(
  name: string | null,
  docs: TimelineDocs | null = getTimelineDocs(),
): TimelineDocView | null {
  // a counter of this file's changes (document, status, banner) is the external snapshot
  const version = useRef(0);
  const subscribe = useCallback(
    (cb: () => void) =>
      docs && name
        ? subscribeTimelineDocs(docs, (c) => {
            // `loaded` carries no file: every file present then was announced by its own `added`
            if (c.kind === 'loaded' || c.name !== name) return;
            version.current++;
            cb();
          })
        : noop(),
    [docs, name],
  );
  const v = useSyncExternalStore(subscribe, () => version.current);
  const asset = docs && name ? timelineDoc(docs, name) : null;
  const banner = docs && name ? timelineDocBanner(docs, name) : null;
  const status = docs && name ? timelineDocStatus(docs, name) : null;
  const bannerKey = banner ? `${banner.message}\n${banner.problems.join('\n')}` : '';
  const target = useMemo(() => (docs && name ? docsEditTarget(docs, name) : null), [docs, name]);
  return useMemo(
    () => (asset && target ? { asset, banner, target, status } : null),
    // `banner` is a new object per read: its text is the identity
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [asset, bannerKey, target, status, v],
  );
}
