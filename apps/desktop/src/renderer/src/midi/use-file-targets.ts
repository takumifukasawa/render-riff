/** M3R1: what the output has of the project's files, for the targets of the MIDI slots. */
import { useMemo } from 'react';
import { useMaterialsReport } from '../scene/editor-materials';
import { useFileParamIds } from '../timeline/use-file-param-ids';
import type { FileTargets } from './target-view';

/** Null: the output has not told yet. */
export function useFileTargets(): FileTargets | null {
  const ids = useFileParamIds();
  const report = useMaterialsReport();
  return useMemo(
    () =>
      ids === null
        ? null
        : {
            params: new Set(ids.split('\n')),
            materials: report && new Set(report.materials.map((m) => m.id)),
          },
    [ids, report],
  );
}
