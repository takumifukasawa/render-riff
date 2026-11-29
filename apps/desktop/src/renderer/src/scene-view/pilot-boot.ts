/**
 * EDITOR window (G401): the page's Pilot (pilot.ts) bound to the editor scene and the output
 * (`scene.input` `look`). One per editor page.
 */
import { appSceneRegistry } from '../scene/app-registry';
import { getEditorScene } from '../scene/scene-boot';
import { sendStage3 } from '../stage3/stage3-shell';
import { createPilot, type Pilot } from './pilot';

let pilot: Pilot | null = null;

export function getAppPilot(): Pilot {
  pilot ??= createPilot({
    store: () => getEditorScene()?.store ?? null,
    registry: appSceneRegistry,
    send: (input) => sendStage3({ type: 'scene.input', input }),
  });
  return pilot;
}
