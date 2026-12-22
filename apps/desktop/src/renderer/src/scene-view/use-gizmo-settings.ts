// SC04: the Scene view tab's React binding of the gizmo settings store (`gizmo-settings.ts`). Kept
// apart so the settings' data and functions (read by the output side's scene-view parts) do not
// pull React into the output bundle (F6-4).
import { useSyncExternalStore } from 'react';
import {
  getGizmoSettingsStore,
  subscribeGizmoSettings,
  type GizmoSettings,
  type GizmoSettingsStore,
} from './gizmo-settings';

export function useGizmoSettings(
  store: GizmoSettingsStore = getGizmoSettingsStore(),
): GizmoSettings {
  return useSyncExternalStore(
    (cb) => subscribeGizmoSettings(store, cb),
    () => store.state,
  );
}
