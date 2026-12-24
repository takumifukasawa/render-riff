/**
 * M2b-3: the materials as the editor window knows them: what the output last told
 * (`material.files`). `editorMaterials` answers for the scene registry (App.tsx sets it), so the
 * Inspector, Record and `+ Track` read a mesh's unstored values from its material file. A material
 * the output told nothing about is unknown: the built-in values, params not judged.
 *
 * M3c: the values are those the meshes are drawn with: the live ones (`material.<id>.<param>`, MIDI
 * and timelines included) over the file's. A row, `+ Track` and Record's first key start from them.
 */
import {
  BUILTIN_MATERIAL_VALUES,
  resolveMaterialValues,
  type MaterialAnswer,
  type MaterialLookup,
  type MaterialParamValue,
} from '@render-riff/scene';
import { latestEvent, useEngineEvent } from '../host/engine-client';
import type { MaterialsReport } from '../host/protocol/material-report';
import { liveMaterialValue, pageMaterialLive, type MaterialLive } from '../material-editor/live';

const UNKNOWN: MaterialAnswer = { values: null, declaration: null };

/** `answer` for material `id` with the live values on top. */
function withLive(live: MaterialLive, id: string, answer: MaterialAnswer): MaterialAnswer {
  const own: Record<string, unknown> = {};
  for (const name of BUILTIN_MATERIAL_VALUES) {
    const v = liveMaterialValue(live, id, { name, vec4: false });
    if (v !== null) own[name] = v;
  }
  const user = new Map<string, MaterialParamValue>();
  for (const { name, type } of answer.declaration?.params ?? []) {
    const v = liveMaterialValue(live, id, { name, vec4: type === 'vec4' });
    if (v !== null) user.set(name, v);
  }
  if (Object.keys(own).length === 0 && user.size === 0) return answer;
  return {
    ...answer,
    values: {
      ...answer.values,
      ...own,
      ...(user.size > 0 ? { user: new Map([...(answer.values?.user ?? []), ...user]) } : {}),
    },
  };
}

/** The answers of the newest report `read` returns (computed once per report and live change). */
export function createMaterialAnswers(
  read: () => MaterialsReport | null,
  live: MaterialLive | null = null,
): MaterialLookup {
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
  let drawn = new Map<string, MaterialAnswer>();
  let drawnAt = '';
  const of = (id: string): MaterialAnswer => {
    const file = now().get(id) ?? UNKNOWN;
    if (!live) return file;
    const at = `${revision}/${live.revision}`;
    if (at !== drawnAt) {
      drawnAt = at;
      drawn = new Map();
    }
    let a = drawn.get(id);
    if (!a) drawn.set(id, (a = withLive(live, id, file)));
    return a;
  };
  return {
    revision: () => count() + (live?.revision ?? 0),
    // (every report brings new objects; nothing binds a timeline in this window)
    declarations: count,
    of,
  };
}

export const editorMaterials: MaterialLookup = createMaterialAnswers(
  () => latestEvent('material.files'),
  pageMaterialLive(),
);

/** React: the newest report (null: the output told nothing yet). Re-renders on every new one. */
export const useMaterialsReport = (): MaterialsReport | null => useEngineEvent('material.files');
