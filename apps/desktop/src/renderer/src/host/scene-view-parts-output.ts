/**
 * OUTPUT side of the Scene view's editor parts (SV02a, decision 0018 addendum "SV02 look and
 * rollout"): the editor state the editor sends (`sceneView.state`) and, for every Scene view tab
 * frame, the part lists computed from this window's scene mirror + that state + the frame's
 * camera with the same pure function the editor hit-tests with (scene-view/scene-view-parts.ts).
 * Computed inside the Scene view's render (the helper pass's prepare, with the camera about to be
 * used) and drawn there (stage3/view/helper-pass.ts: helpers, icons, outline, gizmo; SV02f: the
 * only drawing of these parts).
 * The latest lists are readable through the tab's stats (`__renderRiffTest.sceneTab`).
 * No state (a new link before the editor sent one) = nothing is computed.
 *
 * Plain data + functions.
 */
import type { Scene, SceneRegistry } from '@render-riff/scene';
import {
  readSceneViewEditorState,
  sceneViewPartsOf,
  type SceneViewEditorState,
  type SceneViewParts,
  type ScriptDrivenFields,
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
  /** SV02R: frames that reused the last lists (nothing they depend on changed). */
  reused: number;
  /** What `parts` was computed from (null: nothing yet). */
  key: PartsKey | null;
};

type PartsKey = {
  state: SceneViewEditorState;
  scene: Scene;
  runtime: Scene;
  revision: number | undefined;
  registry: SceneRegistry;
  playing: boolean;
  scriptDriven: ScriptDrivenFields | undefined;
  timelineDriven: ScriptDrivenFields | undefined;
  camera: SceneFrameCamera | null;
};

export function createSceneViewPartsOutput(): SceneViewPartsOutput {
  return { state: null, parts: null, states: 0, frames: 0, reused: 0, key: null };
}

/** `sceneView.state` off the port (untrusted). Returns false when it was refused. */
export function setStateSceneViewPartsOutput(o: SceneViewPartsOutput, v: unknown): boolean {
  const s = readSceneViewEditorState(v, o.state);
  if (!s) return false;
  o.state = s;
  o.states++;
  return true;
}

/**
 * SV02R: the Gizmos toggle reaches the output only inside `sceneView.state` (one source): the
 * scene setting `gizmos` (grid / axes / helper pass gate) follows the state the moment it
 * arrives, so the two never disagree for a frame. The patch to apply, or null when they agree
 * (or there is no state yet).
 */
export function gizmosSettingSceneViewPartsOutput(
  o: SceneViewPartsOutput,
  current: { gizmos: boolean },
): { gizmos: boolean } | null {
  if (!o.state || o.state.gizmos === current.gizmos) return null;
  return { gizmos: o.state.gizmos };
}

/** A new link: the (new) editor sends its state again; until then nothing is computed. */
export function linkSceneViewPartsOutput(o: SceneViewPartsOutput): void {
  o.state = null;
  o.parts = null;
  o.key = null;
}

export type SceneViewPartsFrame = {
  /** `revision` (scene-mirror.ts): bumped on every change (the memo key with the two layers). */
  doc: { scene: Scene; runtime: Scene; revision?: number };
  registry: SceneRegistry;
  playing: boolean;
  /**
   * SA04b: the fields the scripts' override patch holds (a tool changing one is locked in Play).
   * `doc` is then the effective scene (the script output's view of the mirror).
   */
  scriptDriven?: ScriptDrivenFields;
  timelineDriven?: ScriptDrivenFields;
  camera: SceneFrameCamera | null;
};

/** A Scene view frame is drawn with `f.camera`: compute its parts (null without a state). */
export function frameSceneViewPartsOutput(
  o: SceneViewPartsOutput,
  f: SceneViewPartsFrame,
): SceneViewParts | null {
  if (!o.state) return null;
  // SV02R: a still frame (same state, document, Play state and camera) reuses the last lists
  const k = o.key;
  if (
    o.parts &&
    k &&
    k.state === o.state &&
    k.scene === f.doc.scene &&
    k.runtime === f.doc.runtime &&
    k.revision === f.doc.revision &&
    k.registry === f.registry &&
    k.playing === f.playing &&
    k.scriptDriven === f.scriptDriven &&
    k.timelineDriven === f.timelineDriven &&
    sameFrameCamera(k.camera, f.camera)
  ) {
    o.reused++;
    return o.parts;
  }
  o.key = {
    state: o.state,
    scene: f.doc.scene,
    runtime: f.doc.runtime,
    revision: f.doc.revision,
    registry: f.registry,
    playing: f.playing,
    scriptDriven: f.scriptDriven,
    timelineDriven: f.timelineDriven,
    camera: f.camera,
  };
  o.parts = sceneViewPartsOf({
    scene: f.doc.scene,
    runtime: f.doc.runtime,
    registry: f.registry,
    state: o.state,
    playing: f.playing,
    ...(f.scriptDriven ? { scriptDriven: f.scriptDriven } : {}),
    ...(f.timelineDriven ? { timelineDriven: f.timelineDriven } : {}),
    camera: f.camera,
  });
  o.frames++;
  return o.parts;
}

const sameNums = (a: readonly number[], b: readonly number[]): boolean =>
  a.length === b.length && a.every((x, k) => x === b[k]);

/** Same picture camera and same virtual cameras (the seq counters do not change the parts). */
export function sameFrameCamera(a: SceneFrameCamera | null, b: SceneFrameCamera | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.width !== b.width || a.height !== b.height) return false;
  if (!sameNums(a.view, b.view) || !sameNums(a.proj, b.proj)) return false;
  const ca = a.cameras ?? [];
  const cb = b.cameras ?? [];
  return (
    ca.length === cb.length &&
    ca.every((x, k) => {
      const y = cb[k]!;
      return (
        x.id === y.id &&
        x.live === y.live &&
        x.main === y.main &&
        sameNums(x.c2w, y.c2w) &&
        sameNums(x.proj, y.proj)
      );
    })
  );
}
