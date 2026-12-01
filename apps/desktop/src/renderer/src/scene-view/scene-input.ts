/**
 * EDITOR window, Scene view tab (RF02): the one place `scene.input` messages are sent from, with a
 * count. The output counts the ones it handled and puts the count on each frame it streams
 * (`SceneFrameCamera.inputSeq`), so a frame with `inputSeq >= sentSceneInputs()` shows the camera
 * after the last input sent: the Pilot commits a gesture on such a frame, never on a frame that
 * was rendered before the gesture's last drag step reached the output.
 */
import type { Stage3Input } from '../host/protocol';
import { sendStage3 } from '../stage3/stage3-shell';

let sent = 0;

/** `scene.input` messages sent to the output so far (this page). */
export const sentSceneInputs = (): number => sent;

export function sendSceneInput(input: Stage3Input): void {
  sent++;
  sendStage3({ type: 'scene.input', input });
}
