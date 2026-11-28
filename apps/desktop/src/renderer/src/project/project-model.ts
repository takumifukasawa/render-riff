/**
 * Plain data behind the Project and Assets panels (U05). The Project panel lists the shader files
 * the app already knows (the editable function registry, editor/functions/registry.ts) grouped
 * like the function tabs; the Assets panel lists LUTs (what the grade LUT field loads) and
 * recordings (what recording playback lists). Pure: vitest `project-model.test.ts`.
 */
import type { LutFileInfo } from '../../../shared/preload-api';
import type { RecordingInfo } from '../../../shared/capture';
import { functionPath, type EditableFunction } from '../editor/functions/registry';

export type ProjectItem = {
  id: string;
  label: string;
  /** `sketches/<sketch>/<file>`. */
  path: string;
  active: boolean;
  /** Unsaved edits. */
  dirty: boolean;
  /** The function's current diagnostics are not empty (its last apply failed). */
  error: boolean;
};

export type ProjectGroup = { group: string; items: ProjectItem[] };

type FunctionInfo = Pick<EditableFunction, 'id' | 'label' | 'group' | 'sketch' | 'file'>;

export function projectGroups(
  functions: readonly FunctionInfo[],
  marks: { activeId: string; dirtyIds: readonly string[]; errorIds: readonly string[] },
): ProjectGroup[] {
  const groups: ProjectGroup[] = [];
  for (const f of functions) {
    let g = groups.find((x) => x.group === f.group);
    if (!g) groups.push((g = { group: f.group, items: [] }));
    g.items.push({
      id: f.id,
      label: f.label,
      path: functionPath(f),
      active: f.id === marks.activeId,
      dirty: marks.dirtyIds.includes(f.id),
      error: marks.errorIds.includes(f.id),
    });
  }
  return groups;
}

export type AssetRow = { name: string; kind: string; value: string };

export function assetRows(src: {
  luts: readonly LutFileInfo[];
  recordings: readonly RecordingInfo[];
}): { luts: AssetRow[]; recordings: AssetRow[] } {
  return {
    luts: src.luts.map((l) => ({ name: l.path, kind: 'LUT (.cube)', value: l.path })),
    recordings: src.recordings.map((r) => ({
      name: r.file,
      kind: `Recording, ${(r.durationMs / 1000).toFixed(1)} s`,
      value: r.file,
    })),
  };
}
