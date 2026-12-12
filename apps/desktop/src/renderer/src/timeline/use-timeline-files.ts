/** The project's timeline files from main's snapshot (null until it arrives; a stale one is dropped). */
import { useEffect, useState } from 'react';
import type { TimelineSnapshot } from '../../../shared/timeline-files';

export function useTimelineFiles(): TimelineSnapshot | null {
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
