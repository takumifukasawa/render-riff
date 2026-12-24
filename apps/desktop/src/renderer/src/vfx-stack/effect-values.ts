/**
 * VR1: the values an effect itself has, for the Inspector's reset of an entity's override. A
 * `vfx.live` answer has only the lane's defaults, and an override replaces those. A stack store of
 * the Inspector's own (not the VFX panel's: that one follows the panel's effect) reads the effect
 * once while the Inspector is shown, and again on its `vfx.changed`.
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { PANEL_IDS } from '../../../shared/panels';
import { getEngineClient } from '../host/engine-client';
import { panelPresence } from '../shell/panel-presence';
import { buildStackModel, type StackDoc, type StackModuleInfo } from './model';
import { pageVfxStackDeps } from './page';
import { connectVfxStack, createVfxStackStore, openVfxEffect, subscribeVfxStack } from './store';

/** `<module>.<param>` -> the file's value, else the module's default. Bound params are not in it. */
export type EffectValues = Readonly<Record<string, number | boolean | string>>;

export function effectValuesOf(
  doc: StackDoc | null,
  modules: readonly StackModuleInfo[],
): EffectValues {
  if (!doc) return {};
  return Object.fromEntries(
    buildStackModel(doc, modules).stages.flatMap((stage) =>
      stage.rows.flatMap((row) =>
        row.params
          .filter((p) => p.mode === 'value')
          .map((p) => [`${row.id}.${p.name}`, p.value] as const),
      ),
    ),
  );
}

/** The values of effect `name` ({}: null, not read yet, or no output). */
export function useEffectValues(name: string | null): EffectValues {
  const [store] = useState(() =>
    createVfxStackStore({
      call: (req) => getEngineClient().request('vfx.call', req),
      send: () => false, // it only reads
    }),
  );
  useEffect(() => openVfxEffect(store, name), [store, name]);
  useEffect(
    () =>
      connectVfxStack(store, {
        ...pageVfxStackDeps(),
        isShown: () => panelPresence(PANEL_IDS.inspector) === 'shown',
      }),
    [store],
  );
  const { doc, modules } = useSyncExternalStore(
    (cb) => subscribeVfxStack(store, cb),
    () => store.state,
  );
  return useMemo(() => effectValuesOf(doc, modules), [doc, modules]);
}
