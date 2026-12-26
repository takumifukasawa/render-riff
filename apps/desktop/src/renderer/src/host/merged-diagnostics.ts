/**
 * M4S (plan f4-m4-materials.md V8): one diagnostics list per function id out of several sources. A
 * GLSL file is compiled by itself and, on SDF objects, together with others (sdf-material-pairs.ts):
 * each compile replaces its own list only, so one that succeeds never hides the error of another.
 * Plain data + functions.
 */
import type { EditorDiagnostic } from '../editor/diagnostics';

type List = readonly EditorDiagnostic[];

export type MergedDiagnostics = {
  readonly emit: (id: string, list: List) => void;
  /** Function id -> source -> its list (never empty). `''` = the file by itself, shown first. */
  readonly lists: Map<string, Map<string, List>>;
};

export const createMergedDiagnostics = (emit: MergedDiagnostics['emit']): MergedDiagnostics => ({
  emit,
  lists: new Map(),
});

/** What `source` says about function `id` now (empty: nothing). */
export function setDiagnosticsOf(
  self: MergedDiagnostics,
  source: string,
  id: string,
  list: List,
): void {
  let by = self.lists.get(id);
  if (list.length > 0) {
    if (!by) self.lists.set(id, (by = new Map()));
    by.set(source, list);
  } else {
    // (a file's own success is told on also when there was nothing to clear)
    if (!by?.delete(source) && source !== '') return;
    if (by?.size === 0) self.lists.delete(id);
  }
  emitMerged(self, id);
}

function emitMerged(self: MergedDiagnostics, id: string): void {
  const by = [...(self.lists.get(id) ?? [])];
  const own = by.filter(([source]) => source === '');
  const others = by.filter(([source]) => source !== '');
  self.emit(
    id,
    [...own, ...others].flatMap(([, list]) => list),
  );
}

/**
 * Say again what others than the file itself say about `id`: the editor takes the answer to its
 * apply, which is about the file alone, for the whole list.
 */
export function repeatDiagnosticsOf(self: MergedDiagnostics, id: string): void {
  if ([...(self.lists.get(id)?.keys() ?? [])].some((source) => source !== '')) emitMerged(self, id);
}
