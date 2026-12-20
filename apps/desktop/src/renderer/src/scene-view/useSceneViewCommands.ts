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
import { useEffect, useSyncExternalStore } from 'react';
import { liveLockNote } from '@render-riff/scene';
import { latestEvent, useEngineEvent } from '../host/engine-client';
import { useCommand } from '../commands/window-commands';
import { selectedEntityIds } from '../hierarchy/hierarchy-state';
import { appSceneRegistry } from '../scene/app-registry';
import { getEditorScene, onEditorSceneReady } from '../scene/scene-boot';
import { roleTypeDef } from '../scene/role-def';
import { isAuthored } from '../scene/scene-edits';
import { editorSceneBusy } from '../scene/scene-store';
import { subscribeEditorSceneView } from '../scene/use-editor-scene';
import { getAppRecorder, subscribeRecorder } from '../timeline/record-session';
import { useRecordState } from '../timeline/record-state';
import { getAppSelection, getSelection, subscribeSelection } from '../selection/selection';
import { getGizmoSettingsStore, setGizmoSettings } from './gizmo-settings';
import {
  alignHeldNote,
  alignToView,
  PILOT_REASON_NONE,
  pilotTargetOf,
  scenePilot,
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
/** RR2: Align to View's view of the timeline (the held fields, the page's recorder). */
const alignOpts = () => ({ timelineHeld: timelineHeld(), recorder: getAppRecorder() });
const selectedId = () => selectedEntityIds(getSelection(getAppSelection()))[0] ?? null;

export type PilotUi = {
  /** The piloted actor, or null. */
  piloting: string | null;
  /** Can the selection be piloted (reason when not). */
  check: PilotCheck;
  canAlign: boolean;
  /** RR2 (0031 B2-2): why Align to View is refused by the timeline (null: not by it). */
  alignNote: string | null;
  /** RR2 (L1): why the Pilot last stopped by itself (the timeline took the camera), else null. */
  stopReason: string | null;
  stopSeq: number;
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
  const alignNote = s && e ? alignHeldNote(s, e.id, alignOpts()) : null;
  const canAlign =
    !!s &&
    !!e &&
    isAuthored(s.doc.scene, e.id) &&
    roleTypeDef(appSceneRegistry, e)?.driven === undefined &&
    lock === null &&
    alignNote === null;
  const pilot = getAppPilot();
  return {
    piloting: pilot.id,
    check,
    canAlign,
    alignNote,
    stopReason: pilot.stopReason,
    stopSeq: pilot.stopSeq,
    lock,
  };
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
  // RR2 (L1 / M3): the timeline's holds (script.overrides), Record and the recorder change what
  // the Pilot / Align buttons may do; reading them below re-renders on each
  useEngineEvent('script.overrides');
  useEngineEvent('timeline.state');
  useRecordState();
  const rec = getAppRecorder();
  useSyncExternalStore(
    (cb) => (rec ? subscribeRecorder(rec, cb) : () => {}),
    () => rec?.rev ?? 0,
  );
  return useSyncExternalStore(subscribe, snapshot);
}

export function useSceneViewCommands(client: SceneTabClient): void {
  // RR2 (L1): the timeline took the piloted camera (Preview on / a Play frame): the Pilot stops
  // with the reason (`pilot.stopReason`) instead of going dead
  const held = useEngineEvent('script.overrides')?.timeline;
  useEffect(() => scenePilot(getAppPilot()), [held]);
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
    {
      // the toolbar tip carries the live reason (`PilotUi.check`); this one is the palette's
      disabledReason:
        'Select a camera or a light that nothing drives (the iPhone Camera follows the capture; a Live shot or the timeline may hold it)',
    },
  );
  useCommand(
    ALIGN_TO_VIEW_COMMAND,
    'Scene view: Align selected actor to view',
    () => {
      const s = store();
      if (s) alignToView(s, appSceneRegistry, selectedId(), client.camera, alignOpts());
    },
    () => {
      const s = store();
      return !!s && !editorSceneBusy(s) && client.camera !== null && pilotUiNow().canAlign;
    },
    { disabledReason: 'Select an actor and show the Scene view (the timeline may hold it)' },
  );
}
