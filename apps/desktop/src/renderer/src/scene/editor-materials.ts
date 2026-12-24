/**
 * M2b-3: the materials as the editor window knows them: what the output last told
 * (`material.files`). `editorMaterials` answers for the scene registry (App.tsx sets it), so the
 * Inspector, Record and `+ Track` read a mesh's unstored values from its material file. A material
 * the output told nothing about is unknown: the built-in values, params not judged.
 */
import {
  resolveMaterialValues,
  type MaterialAnswer,
  type MaterialLookup,
} from '@render-riff/scene';
import { latestEvent, useEngineEvent } from '../host/engine-client';
import type { MaterialsReport } from '../host/protocol/material-report';

const UNKNOWN: MaterialAnswer = { values: null, declaration: null };

/** The answers of the newest report `read` returns (computed once per report). */
export function createMaterialAnswers(read: () => MaterialsReport | null): MaterialLookup {
  let seen: MaterialsReport | null = null;
  let revision = 0;
  let byId = new Map<string, MaterialAnswer>();
  const now = () => {
    const report = read();
    if (report !== seen) {
      seen = report;
      revision++;
      byId = new Map(
        report?.materials.map((m) => [
          m.id,
          {
            values: resolveMaterialValues(m.values, m.declaration),
            declaration: m.declaration,
          },
        ]),
      );
    }
    return byId;
  };
  const count = () => (now(), revision);
  // (every report brings new objects; nothing binds a timeline in this window)
  return { revision: count, declarations: count, of: (id) => now().get(id) ?? UNKNOWN };
}

export const editorMaterials: MaterialLookup = createMaterialAnswers(() =>
  latestEvent('material.files'),
);

/** React: the newest report (null: the output told nothing yet). Re-renders on every new one. */
export const useMaterialsReport = (): MaterialsReport | null => useEngineEvent('material.files');
