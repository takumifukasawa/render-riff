/**
 * G5R: one diagnostic on every file of a watched project folder that is not used because of its name
 * (`FolderWatchHandlers.onMisnamed`). The rule is `shared/folder-files.ts`. Plain functions.
 */
import { fileNameRule } from '../../../shared/folder-files';
import type { WatchedFolder } from '../../../shared/preload-api';
import type { EditorDiagnostic } from '../editor/diagnostics';

/** The `onMisnamed` of `folder`: takes all the misnamed files of now. */
export function reportMisnamed(
  folder: WatchedFolder,
  onDiagnostics: (id: string, list: readonly EditorDiagnostic[]) => void,
): (files: readonly string[]) => void {
  let shown: readonly string[] = [];
  return (files) => {
    for (const f of shown) if (!files.includes(f)) onDiagnostics(`${folder}/${f}`, []);
    for (const f of files) {
      if (shown.includes(f)) continue;
      const path = `${folder}/${f}`;
      onDiagnostics(path, [{ path, stage: 'Host', message: fileNameRule(folder), range: null }]);
    }
    shown = [...files];
  };
}
