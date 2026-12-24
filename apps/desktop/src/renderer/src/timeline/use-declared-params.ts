/**
 * TB7b (decision 0029 §6, X1): the params the output declares (`params.declared` through the
 * engine client; the editor imports no render host). Asked when the panel mounts, whenever the
 * stage-3 view opens or closes (its registry joins / leaves), when params of material files or post
 * passes come or go or a material changes (M3R1: its shader may declare another range), and on `refresh()` (the `+ Track` menu opens). Null until the first
 * answer (rows report no param problem meanwhile).
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Scene } from '@render-riff/scene';
import type { TimelineAsset } from '@render-riff/timeline';
import type { DeclaredParam } from '../host/protocol';
import { getEngineClient, useEngineEvent } from '../host/engine-client';
import { appSceneRegistry } from '../scene/app-registry';
import { useMaterialsReport } from '../scene/editor-materials';
import { colourParamIds, meshColourCurves } from './colour-curves';
import { useFileParamIds } from './use-file-param-ids';

export type DeclaredParams = {
  list: DeclaredParam[];
  ids: ReadonlySet<string>;
  /** Ids of the params that are colours (identity kept while the set stays). */
  colorIds: ReadonlySet<string>;
};

/** `ids` as a set that keeps its identity while they stay (the rows are memoised on it). */
function useIdSet(ids: readonly string[]): ReadonlySet<string> {
  const text = ids.join('\n');
  return useMemo(() => new Set(text === '' ? [] : text.split('\n')), [text]);
}

const NONE: ReadonlySet<string> = new Set();

/** The colours of a timeline: `colorIds`, and the curves of meshes on a param marked as one. */
export function useColours(
  colorIds: ReadonlySet<string> | null,
  asset: TimelineAsset,
  scene: Scene | null,
  director: unknown,
): ReadonlySet<string> {
  const report = useMaterialsReport(); // what the registry answers of a material
  const curves = useIdSet(
    useMemo(
      () => (report ? meshColourCurves(asset, scene, director as never, appSceneRegistry) : []),
      [report, asset, scene, director],
    ),
  );
  return useMemo(
    () => (curves.size === 0 ? (colorIds ?? NONE) : new Set([...(colorIds ?? []), ...curves])),
    [colorIds, curves],
  );
}

export function useDeclaredParams(enabled: boolean): {
  params: DeclaredParams | null;
  refresh: () => void;
} {
  const [list, setList] = useState<DeclaredParam[] | null>(null);
  const stage3 = useEngineEvent('stage3.open');
  const fileParams = useFileParamIds();
  const report = useMaterialsReport();
  const refresh = useCallback(() => {
    let client;
    try {
      client = getEngineClient();
    } catch {
      return; // no engine client (design reference)
    }
    client.request('params.declared', {}).then(
      (r) => setList(r.params),
      () => undefined, // the output is not there: keep what is known
    );
  }, []);
  useEffect(() => {
    if (enabled) refresh();
  }, [enabled, refresh, stage3?.open, fileParams, report]);
  const ids = useIdSet(useMemo(() => (list ?? []).map((p) => p.id), [list]));
  const colorIds = useIdSet(useMemo(() => colourParamIds(list ?? [], report), [list, report]));
  const params = useMemo(() => list && { list, ids, colorIds }, [list, ids, colorIds]);
  return { params, refresh };
}
