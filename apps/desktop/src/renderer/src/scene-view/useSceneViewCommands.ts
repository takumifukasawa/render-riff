/**
 * EDITOR window, Scene view tab (G401): the tab's commands (decision 0013: every action is a
 * command; keys and buttons only invoke them) and the toolbar's Pilot state.
 *
 * - `sceneView.moveTool` (W in the tab) / `sceneView.rotateTool` (E in the tab) /
 *   `sceneView.scaleTool` (R in the tab, SV02g): the transform tool.
 * - `sceneView.pilot` (toolbar Pilot): look through the selected camera / light, or leave
 *   (Escape in the tab leaves too). Disabled without a pilotable selection (the iPhone Camera is
 *   runtime-driven: disabled with that reason; C402: so is the Main Camera while a Live shot
 *   drives it, reason "Live: <name> drives the camera").
 * - `sceneView.alignToView` (toolbar Align to View): the selected actor takes the Scene view
 *   camera's pose (one undo step).
 */
import { useSyncExternalStore } from 'react';
import { liveLockNote } from '@render-riff/scene';
import { latestEvent } from '../host/engine-client';
import { useCommand } from '../commands/window-commands';
import { selectedEntityIds } from '../hierarchy/hierarchy-state';
import { appSceneRegistry } from '../scene/app-registry';
import { getEditorScene, onEditorSceneReady } from '../scene/scene-boot';
import { roleTypeDef } from '../scene/role-def';
import { isAuthored } from '../scene/scene-edits';
import { editorSceneBusy } from '../scene/scene-store';
import { subscribeEditorSceneView } from '../scene/use-editor-scene';
import { getAppSelection, getSelection, subscribeSelection } from '../selection/selection';
import { getGizmoSettingsStore, setGizmoSettings } from './gizmo-settings';
import {
  alignToView,
  PILOT_REASON_NONE,
  pilotTargetOf,
  startPilot,
  stopPilot,
  subscribePilot,
  type PilotCheck,
} from './pilot';
import { getAppPilot } from './pilot-boot';
import type { SceneTabClient } from './scene-tab-client';
import { MOVE_TOOL_COMMAND, ROTATE_TOOL_COMMAND, SCALE_TOOL_COMMAND } from './scene-view-keys';

export const PILOT_COMMAND = 'sceneView.pilot';
export const ALIGN_TO_VIEW_COMMAND = 'sceneView.alignToView';

const store = () => getEditorScene()?.store ?? null;
const timelineHeld = () => latestEvent('script.overrides')?.timeline;
const selectedId = () => selectedEntityIds(getSelection(getAppSelection()))[0] ?? null;

export type PilotUi = {
  /** The piloted actor, or null. */
  piloting: string | null;
  /** Can the selection be piloted (reason when not). */
  check: PilotCheck;
  canAlign: boolean;
  /** C402: the selection is the Main Camera driven by a Live shot ("Live: <name> drives ..."). */
  lock: string | null;
};

function pilotUiNow(): PilotUi {
  const s = store();
  const id = selectedId();
  const check: PilotCheck = s
    ? pilotTargetOf(s.doc.scene, appSceneRegistry, id, timelineHeld())
    : { ok: false, reason: PILOT_REASON_NONE };
  const e = s && id !== null ? s.doc.scene.entities.find((x) => x.id === id) : undefined;
  const lock = s && e ? liveLockNote(s.doc.scene, appSceneRegistry, e.id) : null;
  const canAlign =
    !!s &&
    !!e &&
    isAuthored(s.doc.scene, e.id) &&
    roleTypeDef(appSceneRegistry, e)?.driven === undefined &&
    lock === null;
  return { piloting: getAppPilot().id, check, canAlign, lock };
}

let cached: PilotUi | null = null;
let cachedKey = '';
function snapshot(): PilotUi {
  const now = pilotUiNow();
  const key = JSON.stringify(now);
  if (!cached || key !== cachedKey) {
    cached = now;
    cachedKey = key;
  }
  return cached;
}

function subscribe(cb: () => void): () => void {
  const offs = [
    subscribeSelection(getAppSelection(), cb),
    subscribePilot(getAppPilot(), cb),
    subscribeEditorSceneView(store, onEditorSceneReady, cb),
  ];
  return () => {
    for (const off of offs) off();
  };
}

export function usePilotUi(): PilotUi {
  return useSyncExternalStore(subscribe, snapshot);
}

export function useSceneViewCommands(client: SceneTabClient): void {
  const settings = getGizmoSettingsStore();
  useCommand(MOVE_TOOL_COMMAND, 'Scene view: Move tool', () =>
    setGizmoSettings(settings, { tool: 'move' }),
  );
  useCommand(ROTATE_TOOL_COMMAND, 'Scene view: Rotate tool', () =>
    setGizmoSettings(settings, { tool: 'rotate' }),
  );
  useCommand(SCALE_TOOL_COMMAND, 'Scene view: Scale tool', () =>
    setGizmoSettings(settings, { tool: 'scale' }),
  );
  useCommand(
    PILOT_COMMAND,
    'Scene view: Pilot selected camera / light',
    () => {
      const p = getAppPilot();
      if (p.id !== null) stopPilot(p);
      else {
        const id = selectedId();
        if (id !== null) startPilot(p, id);
      }
    },
    () => {
      const s = store();
      if (getAppPilot().id !== null) return true;
      return (
        !!s &&
        !editorSceneBusy(s) &&
        pilotTargetOf(s.doc.scene, appSceneRegistry, selectedId(), timelineHeld()).ok
      );
    },
    { disabledReason: 'Select a camera or a light (the iPhone Camera follows the capture)' },
  );
  useCommand(
    ALIGN_TO_VIEW_COMMAND,
    'Scene view: Align selected actor to view',
    () => {
      const s = store();
      if (s) alignToView(s, appSceneRegistry, selectedId(), client.camera);
    },
    () => {
      const s = store();
      return !!s && !editorSceneBusy(s) && client.camera !== null && pilotUiNow().canAlign;
    },
    { disabledReason: 'Select an actor and show the Scene view' },
  );
}
