/**
 * EDITOR window (G401): the page's Pilot (pilot.ts) bound to the editor scene and the output
 * (`scene.input` `look`). One per editor page.
 */
import { latestEvent } from '../host/engine-client';
import { appSceneRegistry } from '../scene/app-registry';
import { getEditorScene } from '../scene/scene-boot';
import { createPilot, type Pilot } from './pilot';
import { sendSceneInput, sentSceneInputs } from './scene-input';

let pilot: Pilot | null = null;

export function getAppPilot(): Pilot {
  pilot ??= createPilot({
    store: () => getEditorScene()?.store ?? null,
    registry: appSceneRegistry,
    send: sendSceneInput,
    timelineHeld: () => latestEvent('script.overrides')?.timeline,
    sent: sentSceneInputs,
  });
  return pilot;
}
