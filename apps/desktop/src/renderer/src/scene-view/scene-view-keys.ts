/**
 * EDITOR window, Scene view tab (SC04): the keys the focused tab reads, as data + one pure
 * predicate (Unity's scene view):
 *
 * - W = Move tool (`sceneView.moveTool`), E = Rotate tool (`sceneView.rotateTool`, G401), R =
 *   Scale tool (`sceneView.scaleTool`, SV02g; Unity / UE's key: plain R is in no keymap row and no
 *   stage-3 key, Mod+Alt+R Restart is a different chord), X = gizmo axes world / local.
 * - While the RIGHT mouse button is held on the picture: W / S = fly forward / back, A / D =
 *   turn left / right, Q / E = down / up (the free-camera keys; key repeat keeps it going): the
 *   fly keys win over the tool keys while the button is held (Unity). Without the right button,
 *   A / S / D / Q do nothing here (reserved, as in Unity) and are swallowed so the window-level
 *   stage-3 pad does not move the GAME camera instead.
 * - F = re-frame on the phone (unchanged), V = command `camera.next` (C401: the Main Camera's next
 *   virtual camera; was the phone / free view), C / B / O = the stage-3 actions (as before SC04).
 * - Escape = cancel a gizmo drag; else leave Pilot (G401; both handled by the input controller).
 *
 * `scene-view-keys.test.ts` checks that none of these chords is an editor keymap row.
 */
import type { Stage3Input } from '../host/protocol';
import {
  freeCameraKey,
  isViewSwitch,
  stage3ActionKey,
  VIEW_SWITCH_COMMAND,
} from '../stage3/view/input';

type KeyLike = Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>;

export type SceneViewKeyAction =
  | { kind: 'toggleSpace' }
  /** A `scene.input` message (camera keys, stage-3 actions). */
  | { kind: 'input'; input: Stage3Input }
  /** A command of the window (V = `camera.next`, C401; W / E / R = the tools, G401 / SV02g). */
  | { kind: 'command'; command: string }
  /** Ours, but nothing to do now (A / S / D / Q without the right button). */
  | { kind: 'swallow' };

export type SceneViewKeyRow = { key: string; when: string; action: string };

/** The tab's keys (docs / hint; the predicate below is the behaviour). */
export const SCENE_VIEW_KEYS: readonly SceneViewKeyRow[] = [
  { key: 'w', when: 'always', action: 'Move tool (sceneView.moveTool)' },
  { key: 'e', when: 'always', action: 'Rotate tool (sceneView.rotateTool)' },
  { key: 'r', when: 'always', action: 'Scale tool (sceneView.scaleTool)' },
  { key: 'x', when: 'always', action: 'gizmo axes: world / local' },
  { key: 'w', when: 'right mouse held', action: 'fly forward' },
  { key: 's', when: 'right mouse held', action: 'fly back' },
  { key: 'a', when: 'right mouse held', action: 'turn left' },
  { key: 'd', when: 'right mouse held', action: 'turn right' },
  { key: 'q', when: 'right mouse held', action: 'down' },
  { key: 'e', when: 'right mouse held', action: 'up' },
  { key: 'f', when: 'always', action: 're-frame the phone' },
  { key: 'v', when: 'always', action: 'next camera (camera.next)' },
  { key: 'c', when: 'always', action: 'place cube' },
  { key: 'b', when: 'always', action: 'background debug view' },
  { key: 'o', when: 'always', action: 'orientation mode' },
  {
    key: 'Escape',
    when: 'gizmo drag / piloting',
    action: 'cancel the drag, else leave Pilot (else scene.deselect, FX1)',
  },
];

export const MOVE_TOOL_COMMAND = 'sceneView.moveTool';
export const ROTATE_TOOL_COMMAND = 'sceneView.rotateTool';
export const SCALE_TOOL_COMMAND = 'sceneView.scaleTool';

const FLY = new Set(['w', 'a', 's', 'd', 'q', 'e']);

/** What a key press in the focused Scene view tab does (null: not ours, let it through). */
export function sceneViewKey(
  e: KeyLike,
  editable: boolean,
  rmbHeld: boolean,
): SceneViewKeyAction | null {
  if (isViewSwitch(e, editable)) return { kind: 'command', command: VIEW_SWITCH_COMMAND };
  const action = stage3ActionKey(e, editable);
  if (action) return { kind: 'input', input: { kind: 'action', action } };
  if (editable || e.metaKey || e.ctrlKey || e.altKey) return null;
  const k = e.key.toLowerCase();
  if (FLY.has(k)) {
    if (rmbHeld) return { kind: 'input', input: { kind: 'cameraKey', ...freeCameraKey(k)! } };
    if (e.shiftKey) return null;
    if (k === 'w') return { kind: 'command', command: MOVE_TOOL_COMMAND };
    if (k === 'e') return { kind: 'command', command: ROTATE_TOOL_COMMAND };
    return { kind: 'swallow' };
  }
  if (e.shiftKey) return null;
  if (k === 'x') return { kind: 'toggleSpace' };
  if (k === 'r') return { kind: 'command', command: SCALE_TOOL_COMMAND };
  if (k === 'f') return { kind: 'input', input: { kind: 'cameraKey', reframe: true } };
  return null;
}
