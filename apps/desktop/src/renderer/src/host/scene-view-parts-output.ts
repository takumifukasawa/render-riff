/**
 * OUTPUT side of the Scene view's editor parts (SV02a, decision 0018 addendum "SV02 look and
 * rollout"): the editor state the editor sends (`sceneView.state`, development flag
 * `RENDER_RIFF_ENGINE_GIZMOS=1`) and, for every Scene view tab frame, the part lists computed from
 * this window's scene mirror + that state + the frame's camera with the same pure function the
 * editor's 2D overlay uses (scene-view/scene-view-parts.ts). SV02b: computed inside the Scene
 * view's render (the helper pass's prepare, with the camera about to be used) and its `lines`
 * drawn there (stage3/view/helper-pass.ts); icons / gizmo / outline follow in later SV02 tasks.
 * The latest lists are readable through the tab's stats (`__renderRiffTest.sceneTab`).
 * No state (flag off, or a new link before the editor sent one) = nothing is computed.
 *
 * Plain data + functions.
 */
import type { Scene, SceneRegistry } from '@render-riff/scene';
import {
  readSceneViewEditorState,
  sceneViewPartsOf,
  type SceneViewEditorState,
  type SceneViewParts,
} from '../scene-view/scene-view-parts';
import type { SceneFrameCamera } from './scene-tab-stream';

export type SceneViewPartsOutput = {
  /** The editor's last state on this link (null: none). */
  state: SceneViewEditorState | null;
  /** The lists of the last frame (null: none since the state arrived). */
  parts: SceneViewParts | null;
  /** States received / frames computed (tests, hooks). */
  states: number;
  frames: number;
};

export function createSceneViewPartsOutput(): SceneViewPartsOutput {
  return { state: null, parts: null, states: 0, frames: 0 };
}

/** `sceneView.state` off the port (untrusted). Returns false when it was refused. */
export function setStateSceneViewPartsOutput(o: SceneViewPartsOutput, v: unknown): boolean {
  const s = readSceneViewEditorState(v);
  if (!s) return false;
  o.state = s;
  o.states++;
  return true;
}

/** A new link: the (new) editor sends its state again; until then nothing is computed. */
export function linkSceneViewPartsOutput(o: SceneViewPartsOutput): void {
  o.state = null;
  o.parts = null;
}

export type SceneViewPartsFrame = {
  doc: { scene: Scene; runtime: Scene };
  registry: SceneRegistry;
  playing: boolean;
  camera: SceneFrameCamera | null;
};

/** A Scene view frame is drawn with `f.camera`: compute its parts (null without a state). */
export function frameSceneViewPartsOutput(
  o: SceneViewPartsOutput,
  f: SceneViewPartsFrame,
): SceneViewParts | null {
  if (!o.state) return null;
  o.parts = sceneViewPartsOf({
    scene: f.doc.scene,
    runtime: f.doc.runtime,
    registry: f.registry,
    state: o.state,
    playing: f.playing,
    camera: f.camera,
  });
  o.frames++;
  return o.parts;
}
