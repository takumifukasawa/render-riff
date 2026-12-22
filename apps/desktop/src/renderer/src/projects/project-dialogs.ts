/**
 * The editor's in-app project dialogs (UI04, decision 0017): the folder browser and the "import
 * the current work?" question, as a small store the flow (switch-flow.ts) requests from and
 * `ProjectDialogs.tsx` draws. Replaces the OS folder dialog and message box. Plain data +
 * functions; one open request per kind (a second replaces the first, which resolves as cancelled).
 */
import { useSyncExternalStore } from 'react';
import type { BrowseResult, FolderPlace } from '../../../shared/folder-browse';
import type {
  FolderPickKind,
  ImportSummary,
  ProjectImportAnswer,
} from '../../../shared/project-switch';
import type { ProjectFlowUi } from './switch-flow';

export type FolderRequest = {
  kind: FolderPickKind;
  start: string;
  places: readonly FolderPlace[];
  confirm: (path: string) => Promise<BrowseResult<{ path: string }>>;
  resolve: (path: string | null) => void;
};

export type ImportRequest = {
  summary: ImportSummary;
  resolve: (answer: ProjectImportAnswer) => void;
};

export type ProjectDialogsStore = {
  folder: FolderRequest | null;
  importAsk: ImportRequest | null;
  listeners: Set<() => void>;
};

export function createProjectDialogs(): ProjectDialogsStore {
  return { folder: null, importAsk: null, listeners: new Set() };
}

const notify = (s: ProjectDialogsStore) => {
  for (const cb of [...s.listeners]) cb();
};

/** Open the folder browser; resolves the confirmed folder, or null when cancelled. */
export function requestFolder(
  s: ProjectDialogsStore,
  r: Omit<FolderRequest, 'resolve'>,
): Promise<string | null> {
  s.folder?.resolve(null);
  return new Promise((resolve) => {
    s.folder = {
      ...r,
      resolve: (path) => {
        if (s.folder?.resolve === resolveOnce) s.folder = null;
        resolve(path);
        notify(s);
      },
    };
    const resolveOnce = s.folder.resolve;
    notify(s);
  });
}

/** Ask the import question; resolves the answer (`cancel` = back out of New Project). */
export function requestImport(
  s: ProjectDialogsStore,
  summary: ImportSummary,
): Promise<ProjectImportAnswer> {
  s.importAsk?.resolve('cancel');
  return new Promise((resolve) => {
    s.importAsk = {
      summary,
      resolve: (answer) => {
        if (s.importAsk?.resolve === resolveOnce) s.importAsk = null;
        resolve(answer);
        notify(s);
      },
    };
    const resolveOnce = s.importAsk.resolve;
    notify(s);
  });
}

/** What the flow asks through, backed by `s`. */
export function projectFlowUi(s: ProjectDialogsStore): ProjectFlowUi {
  return {
    pickFolder: (kind, start, places, confirm) =>
      requestFolder(s, { kind, start, places, confirm }),
    askImport: (summary) => requestImport(s, summary),
  };
}

/** This page's store (module level: one page = one window). */
export const pageProjectDialogs = createProjectDialogs();

export function useProjectDialogs(s: ProjectDialogsStore = pageProjectDialogs): {
  folder: FolderRequest | null;
  importAsk: ImportRequest | null;
} {
  // two stable snapshots: the object is rebuilt only when one of them changes
  const folder = useSyncExternalStore(
    (cb) => (s.listeners.add(cb), () => void s.listeners.delete(cb)),
    () => s.folder,
  );
  const importAsk = useSyncExternalStore(
    (cb) => (s.listeners.add(cb), () => void s.listeners.delete(cb)),
    () => s.importAsk,
  );
  return { folder, importAsk };
}
