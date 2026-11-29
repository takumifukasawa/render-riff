import { useCallback, useEffect, useState } from 'react';
import type { ProjectInfo, RecentProject } from '../../../shared/project-switch';

/** EDITOR window: the open project (name for the header, first-start picker flag) and the recent list. */
export function useProject(): {
  info: ProjectInfo | null;
  recent: readonly RecentProject[];
  removeRecent: (path: string) => void;
} {
  const [info, setInfo] = useState<ProjectInfo | null>(null);
  const [recent, setRecent] = useState<readonly RecentProject[]>([]);
  useEffect(() => {
    const api = window.api?.project;
    if (!api) return;
    let live = true;
    void api.info().then(
      (i) => live && setInfo(i),
      () => {},
    );
    void api.recent().then(
      (r) => live && setRecent(r),
      () => {},
    );
    return () => {
      live = false;
    };
  }, []);
  const removeRecent = useCallback((path: string) => {
    void window.api?.project?.removeRecent(path).then(setRecent, () => {});
  }, []);
  return { info, recent, removeRecent };
}
