/**
 * TB7b (decision 0029 §6, X1): the params the output declares (`params.declared` through the
 * engine client; the editor imports no render host). Asked when the panel mounts, whenever the
 * stage-3 view opens or closes (its registry joins / leaves) and on `refresh()` (the `+ Track`
 * menu opens). Null until the first answer (rows report no param problem meanwhile).
 */
import { useCallback, useEffect, useState } from 'react';
import type { DeclaredParam } from '../host/protocol';
import { getEngineClient, useEngineEvent } from '../host/engine-client';

export type DeclaredParams = {
  list: DeclaredParam[];
  ids: ReadonlySet<string>;
  /** Ids of the params declared as `color` (identity kept while the set stays). */
  colorIds: ReadonlySet<string>;
};

export function useDeclaredParams(enabled: boolean): {
  params: DeclaredParams | null;
  refresh: () => void;
} {
  const [params, setParams] = useState<DeclaredParams | null>(null);
  const stage3 = useEngineEvent('stage3.open');
  const refresh = useCallback(() => {
    let client;
    try {
      client = getEngineClient();
    } catch {
      return; // no engine client (design reference)
    }
    client.request('params.declared', {}).then(
      (r) =>
        setParams((cur) => {
          // the id set keeps its identity while the ids stay (the rows are memoised on it)
          const sameIds =
            cur !== null &&
            cur.ids.size === r.params.length &&
            r.params.every((p) => cur.ids.has(p.id));
          const colors = r.params.filter((p) => p.type === 'color').map((p) => p.id);
          const sameColors =
            cur !== null &&
            cur.colorIds.size === colors.length &&
            colors.every((c) => cur.colorIds.has(c));
          return {
            list: r.params,
            ids: sameIds ? cur.ids : new Set(r.params.map((p) => p.id)),
            colorIds: sameColors ? cur.colorIds : new Set(colors),
          };
        }),
      () => undefined, // the output is not there: keep what is known
    );
  }, []);
  useEffect(() => {
    if (enabled) refresh();
  }, [enabled, refresh, stage3?.open]);
  return { params, refresh };
}
