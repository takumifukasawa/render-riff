/**
 * EDITOR window, Scene view tab (G401, decision 0015 addendum Q69): Pilot and Align to View.
 *
 * - **Pilot** (`sceneView.pilot`): with a camera or a light selected, the Scene view looks through
 *   it: the scene camera's eye goes to the actor's world position looking along its local -Z, fov =
 *   the camera's lens (`fov`, vertical degrees; Camera / Virtual Camera) or `PILOT_LIGHT_FOV` for a
 *   light (sent as `scene.input` `look`). While piloting, Scene view navigation writes the actor's
 *   transform: one coalescing transaction per navigation GESTURE (a left / right / Shift drag from
 *   press to release, a run of wheel steps ended by `WHEEL_QUIET_MS` without one; the fly keys
 *   only work while the right button is held, so they are inside that press), updated from the
 *   camera of each frame that arrives during the gesture and committed with the first frame after
 *   it ended (or `END_TIMEOUT_MS` later). An unchanged pose records nothing. Navigation is an
 *   in-place look (RMB / left drag = yaw / pitch about the actor's own axes, WASD QE = move along
 *   them, wheel = dolly): the roll is kept, a straight-down light stays straight down (G402).
 *   The piloted actor's own gizmo / icon are hidden. An edit from elsewhere (undo, the inspector)
 *   moves the view with it. Leaving (Escape in the tab, the button / command again, the actor
 *   deleted or a new scene) restores the Scene view's fov; the camera stays where it is.
 * - A runtime-driven actor (the iPhone Camera: its transform follows the capture) cannot be
 *   piloted (`pilotTargetOf` gives the reason). C402: nor the Main Camera while its Live names a
 *   shot (reason "Live: <name> drives the camera"; Align to View refuses it too); with Live empty
 *   piloting the Main Camera moves the Game view.
 * - **Align to View** (`sceneView.alignToView`): the selected authored actor's transform becomes the
 *   current Scene view camera's pose (position + rotation, scale kept): one undo step.
 *
 * Plain data + functions.
 */
import {
  DEFAULT_CAMERA_FOV,
  drivenBy,
  liveLockNote,
  primaryData,
  primaryType,
  rotationFromQuat,
  type Entity,
  type Mat4,
  type Scene,
  type SceneRegistry,
  type Transform,
} from '@render-riff/scene';
import type { Stage3Input } from '../host/protocol';
import type { SceneFrameCamera } from '../host/scene-tab-stream';
import { fieldEditRecords, setFieldValue } from '../edit/field-edit';
import type { Recorder } from '../timeline/record-session';
import { beginValueDrag, isAuthored, type ValueDrag } from '../scene/scene-edits';
import { roleTypeDef } from '../scene/role-def';
import type { EditorScene } from '../scene/scene-store';
import { inv4, mul4, translationOf, type V3 } from './gizmo-math';
import { sceneWorlds } from './gizmo-scene';
import { timelineLockNote, timelinePilotNote, type ScriptDrivenFields } from './scene-view-parts';
import { GIZMO_STEP } from './gizmo-record';
import { isMirrored, negateColumns, quatFromMatrix } from './rotate-math';

/** A piloted light's fov (vertical degrees). */
export const PILOT_LIGHT_FOV = 60;
/** The Scene view's own fov (restored when leaving; = the free camera's FREE_FOV_DEG). */
export const SCENE_VIEW_FOV = 40;
/** A wheel gesture ends after this quiet time (ms). */
export const WHEEL_QUIET_MS = 300;
/** A gesture that ended commits with the next frame, at the latest after this (ms). */
export const END_TIMEOUT_MS = 500;

export type PilotCheck = { ok: true; fov: number } | { ok: false; reason: string };

export const PILOT_REASON_NONE = 'Select a camera or a light to pilot';
export const PILOT_REASON_DRIVEN =
  'The iPhone Camera follows the capture (runtime-driven): it cannot be piloted';

/** Can `id` be piloted, and with which fov. */
export function pilotTargetOf(
  scene: Scene,
  registry: SceneRegistry,
  id: string | null,
  timelineHeld?: ScriptDrivenFields,
): PilotCheck {
  const e = id === null ? undefined : scene.entities.find((x) => x.id === id);
  if (!e) return { ok: false, reason: PILOT_REASON_NONE };
  const type = primaryType(e);
  const isCamera = roleTypeDef(registry, e)?.camera !== undefined || type === 'camera';
  if (!isCamera && type !== 'light') return { ok: false, reason: PILOT_REASON_NONE };
  if (drivenBy(registry, e) !== undefined) return { ok: false, reason: PILOT_REASON_DRIVEN };
  // C402: while a Live shot drives the Main Camera, piloting it would move nothing on screen
  const lock = liveLockNote(scene, registry, e.id);
  if (lock !== null) return { ok: false, reason: lock };
  // TBR3b (0031 U9 a): a camera / light whose transform the timeline holds cannot be piloted (the
  // Pilot writes the scene transform, which the timeline would override every frame)
  const held = timelinePilotNote(timelineHeld, e.id);
  if (held !== null) return { ok: false, reason: held };
  if (type === 'light') return { ok: true, fov: PILOT_LIGHT_FOV };
  const fov = primaryData(e)?.['fov'];
  return {
    ok: true,
    fov: typeof fov === 'number' && Number.isFinite(fov) ? fov : DEFAULT_CAMERA_FOV,
  };
}

/** The world pose of an actor: eye + forward (local -Z, unit) + up (local +Y, unit: carries the roll). */
export function actorLook(world: ArrayLike<number>): { eye: V3; forward: V3; up: V3 } | null {
  const f: V3 = [-world[8]!, -world[9]!, -world[10]!];
  const l = Math.hypot(f[0], f[1], f[2]);
  const u: V3 = [world[4]!, world[5]!, world[6]!];
  const ul = Math.hypot(u[0], u[1], u[2]);
  if (!(l > 1e-12) || !(ul > 1e-12)) return null;
  return {
    eye: translationOf(world),
    forward: [f[0] / l, f[1] / l, f[2] / l],
    up: [u[0] / ul, u[1] / ul, u[2] / ul],
  };
}

/** The frame camera's camera-to-world (null: singular). */
export function frameCameraToWorld(cam: SceneFrameCamera): Float64Array | null {
  return inv4(cam.view);
}

/**
 * The local transform that puts entity `e` at the world pose `c2w` (rigid; `e`'s scale kept):
 * a root = c2w's translation + rotation; a child = inverse parent world x c2w. SC1: under a mirrored
 * parent no rotation gives all three axes; forward and up are the view's, right is the mirrored one.
 */
export function transformForPose(
  e: Entity,
  parentWorld: ArrayLike<number> | null,
  c2w: ArrayLike<number>,
): { t: [number, number, number]; r: Transform['r']; s: [number, number, number] } | null {
  let m: ArrayLike<number> = c2w;
  if (parentWorld) {
    const inv = inv4(parentWorld);
    if (!inv) return null;
    m = mul4(inv, c2w);
  }
  const t = translationOf(m);
  const q = quatFromMatrix(isMirrored(m) ? negateColumns(m, 1) : m);
  if (![...t, ...q].every(Number.isFinite)) return null;
  // the stored value as `near`: a pilot drag continues past +-180 (V605)
  return {
    t,
    r: rotationFromQuat(q, e.transform.r),
    s: [...e.transform.s] as [number, number, number],
  };
}

export type PilotDeps = {
  store: () => EditorScene | null;
  registry: SceneRegistry;
  send: (i: Stage3Input) => void;
  /** TBR3b (U9 a): the fields the timeline layer holds now (default: none). */
  timelineHeld?: () => ScriptDrivenFields | undefined;
  /**
   * RF02: `scene.input` messages sent so far (scene-input.ts). A gesture that ended commits with
   * the first frame whose `inputSeq` has caught up with this count (a frame rendered before the
   * last drag step reached the output would commit a stale pose). Default: no wait.
   */
  sent?: () => number;
  setTimer?: (cb: () => void, ms: number) => unknown;
  clearTimer?: (h: unknown) => void;
};

type Gesture = {
  vd: ValueDrag;
  /** Pointer presses in progress + 1 while a wheel run is open. */
  presses: number;
  wheel: boolean;
  wheelTimer: unknown;
  /** Ended: commit with the next frame that shows the last input (or at the timeout). */
  ending: boolean;
  /** `sent()` when it ended: the frame's `inputSeq` must reach it. */
  endSeq: number;
  endTimer: unknown;
  moved: boolean;
};

export type Pilot = {
  readonly deps: Required<PilotDeps>;
  /** The piloted actor (null: not piloting). */
  id: string | null;
  gesture: Gesture | null;
  /**
   * RR2 (L1, U9 a): why the Pilot last stopped by itself (the timeline took the piloted actor
   * mid-Pilot); the Scene view shows it. Cleared by the next `startPilot`.
   */
  stopReason: string | null;
  /** Counts those stops (a repeated reason is a new event for the Scene view). */
  stopSeq: number;
  /** The actor's world pose we last sent or wrote (to tell an edit from elsewhere). */
  last: { eye: V3; forward: V3; up: V3 } | null;
  /** SC1: the fov we last sent (an edit of the lens moves the view too). */
  lastFov: number | null;
  readonly listeners: Set<() => void>;
};

export function createPilot(d: PilotDeps): Pilot {
  return {
    deps: {
      ...d,
      timelineHeld: d.timelineHeld ?? (() => undefined),
      sent: d.sent ?? (() => 0),
      setTimer: d.setTimer ?? ((cb, ms) => setTimeout(cb, ms)),
      clearTimer: d.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>)),
    },
    id: null,
    gesture: null,
    stopReason: null,
    stopSeq: 0,
    last: null,
    lastFov: null,
    listeners: new Set(),
  };
}

const notify = (p: Pilot) => {
  for (const l of [...p.listeners]) l();
};

export function subscribePilot(p: Pilot, cb: () => void): () => void {
  p.listeners.add(cb);
  return () => void p.listeners.delete(cb);
}

function worldOf(s: EditorScene, id: string): Mat4 | null {
  return sceneWorlds(s.doc.scene, s.doc.runtime).get(id) ?? null;
}

const near = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 1e-5;
const samePose = (a: { eye: V3; forward: V3; up: V3 }, b: { eye: V3; forward: V3; up: V3 }) =>
  near(a.eye, b.eye) && near(a.forward, b.forward) && near(a.up, b.up);

function sendLook(p: Pilot, look: NonNullable<Pilot['last']>, fov: number): void {
  p.last = look;
  p.lastFov = fov;
  p.deps.send({ kind: 'look', ...look, fovYDeg: fov });
}

/** Look through `id` (true: piloting it now). */
export function startPilot(p: Pilot, id: string): boolean {
  const s = p.deps.store();
  if (!s) return false;
  const check = pilotTargetOf(s.doc.scene, p.deps.registry, id, p.deps.timelineHeld());
  const world = check.ok ? worldOf(s, id) : null;
  const look = world && actorLook(world);
  if (!check.ok || !look) return false;
  if (p.id !== null && p.id !== id) finishGesture(p, true);
  p.id = id;
  p.stopReason = null;
  sendLook(p, look, check.fov);
  notify(p);
  return true;
}

/** The Pilot stops by itself: leave and keep the reason for the Scene view (RR2 L1). */
function stopPilotFor(p: Pilot, reason: string): void {
  stopPilot(p);
  p.stopReason = reason;
  p.stopSeq++;
  notify(p);
}

/** Leave pilot mode (an open gesture commits what it did). */
export function stopPilot(p: Pilot): void {
  if (p.id === null) return;
  finishGesture(p, true);
  p.id = null;
  p.last = null;
  p.deps.send({ kind: 'look', fovYDeg: SCENE_VIEW_FOV, leave: true });
  notify(p);
}

function finishGesture(p: Pilot, commit: boolean): void {
  const g = p.gesture;
  if (!g) return;
  p.gesture = null;
  p.deps.clearTimer(g.wheelTimer);
  p.deps.clearTimer(g.endTimer);
  if (commit && g.moved) g.vd.end();
  else g.vd.cancel();
}

function openGesture(p: Pilot): Gesture | null {
  if (p.gesture) {
    // a new input before the last one committed: same gesture
    p.deps.clearTimer(p.gesture.endTimer);
    p.gesture.ending = false;
    return p.gesture;
  }
  const s = p.deps.store();
  if (!s || p.id === null || !isAuthored(s.doc.scene, p.id)) return null;
  // TBR3b (U9 a): the timeline took the camera since the Pilot started (Preview on): no write
  const held = timelinePilotNote(p.deps.timelineHeld(), p.id);
  if (held !== null) {
    stopPilotFor(p, held);
    return null;
  }
  const vd = beginValueDrag(s, p.id, ['transform'], 'Pilot');
  if (!vd) return null;
  p.gesture = {
    vd,
    presses: 0,
    wheel: false,
    wheelTimer: null,
    ending: false,
    endSeq: 0,
    endTimer: null,
    moved: false,
  };
  return p.gesture;
}

function maybeEnd(p: Pilot): void {
  const g = p.gesture;
  if (!g || g.presses > 0 || g.wheel) return;
  g.ending = true;
  g.endSeq = p.deps.sent();
  p.deps.clearTimer(g.endTimer);
  g.endTimer = p.deps.setTimer(() => {
    if (p.gesture === g) finishGesture(p, true);
  }, END_TIMEOUT_MS);
}

/**
 * Scene view navigation while piloting: `press` / `release` = a camera drag (left, right or Shift)
 * begins / ends; `wheel` = one wheel step (the run ends after WHEEL_QUIET_MS).
 */
export function navPilot(p: Pilot, what: 'press' | 'release' | 'wheel'): void {
  if (p.id === null) return;
  if (what === 'release') {
    const g = p.gesture;
    if (!g) return;
    g.presses = Math.max(0, g.presses - 1);
    maybeEnd(p);
    return;
  }
  const g = openGesture(p);
  if (!g) return;
  if (what === 'press') g.presses++;
  else {
    g.wheel = true;
    p.deps.clearTimer(g.wheelTimer);
    g.wheelTimer = p.deps.setTimer(() => {
      if (p.gesture !== g) return;
      g.wheel = false;
      maybeEnd(p);
    }, WHEEL_QUIET_MS);
  }
}

/** A frame arrived (its camera): during a gesture the actor takes that pose. */
export function framePilot(p: Pilot, cam: SceneFrameCamera | null): void {
  const g = p.gesture;
  const s = p.deps.store();
  if (!g || !cam || !s || p.id === null) return;
  const e = s.doc.scene.entities.find((x) => x.id === p.id);
  const c2w = frameCameraToWorld(cam);
  if (e && c2w) {
    const look = actorLook(c2w);
    const parent = e.parent === null ? null : worldOf(s, e.parent);
    const tr = transformForPose(e, parent, c2w);
    if (look && tr && !(p.last && samePose(look, p.last))) {
      g.moved = true;
      p.last = look;
      g.vd.update(tr);
    }
  }
  // RF02: not on a frame rendered before the last input reached the output (absent = old sender)
  if (g.ending && (cam.inputSeq === undefined || cam.inputSeq >= g.endSeq)) finishGesture(p, true);
}

/**
 * The scene changed (not by our gesture): the piloted actor gone = leave; moved from elsewhere
 * (undo, the inspector) or another lens fov (SC1) = the view follows.
 */
export function scenePilot(p: Pilot): void {
  if (p.id === null) return;
  // RR2 (L1, U9 a): the timeline took the piloted actor (Preview on, a Play frame), even mid-gesture:
  // the Pilot stops (an open gesture commits what it did) and the reason is kept for the Scene view
  const held = timelinePilotNote(p.deps.timelineHeld(), p.id);
  if (held !== null) {
    stopPilotFor(p, held);
    return;
  }
  if (p.gesture) return;
  const s = p.deps.store();
  if (!s) return;
  const check = pilotTargetOf(s.doc.scene, p.deps.registry, p.id, p.deps.timelineHeld());
  const world = check.ok ? worldOf(s, p.id) : null;
  const look = world && actorLook(world);
  if (!check.ok || !look) {
    stopPilot(p);
    return;
  }
  if (p.last && samePose(look, p.last) && p.lastFov === check.fov) return;
  sendLook(p, look, check.fov);
}

/** What Align to View needs of the timeline (RR2, decision 0031 B2-2 / D5). */
export type AlignOpts = {
  /** The fields the timeline layer holds now (default: none). */
  timelineHeld?: ScriptDrivenFields | undefined;
  /** The recorder (default the page's); tests pass their own. */
  recorder?: Recorder | null;
};

/** The transform fields Align to View writes (scale is kept) and the tool that holds each. */
const ALIGN_FIELDS = [
  ['t', 'move'],
  ['r', 'rotate'],
] as const;

/**
 * RR2 (0031 B2-2): why Align to View cannot write `id` now, from the timeline: it holds position /
 * rotation and the edit would not record (Record off / suspended, or the field cannot record).
 * Null: nothing held, or every held field records.
 */
export function alignHeldNote(s: EditorScene, id: string, o: AlignOpts = {}): string | null {
  for (const [key, tool] of ALIGN_FIELDS) {
    const note = timelineLockNote(o.timelineHeld, id, tool);
    if (note === null) continue;
    const records = fieldEditRecords(s, id, ['transform', key], {
      ...(o.recorder !== undefined ? { recorder: o.recorder } : {}),
    });
    if (!records) return note;
  }
  return null;
}

/**
 * Align to View: the actor's transform = the Scene view camera's pose (position + rotation, scale
 * kept): one undo step. RR2: a field the timeline holds is keyed at the playhead while Record is
 * active (edit/field-edit.ts) and the authored scene is not written for it; without Record it is
 * refused (`alignHeldNote`).
 */
export function alignToView(
  s: EditorScene,
  registry: SceneRegistry,
  id: string | null,
  cam: SceneFrameCamera | null,
  o: AlignOpts = {},
): boolean {
  if (id === null || !cam || !isAuthored(s.doc.scene, id)) return false;
  const e = s.doc.scene.entities.find((x) => x.id === id)!;
  if (drivenBy(registry, e) !== undefined) return false;
  if (liveLockNote(s.doc.scene, registry, id) !== null) return false; // C402
  if (alignHeldNote(s, id, o) !== null) return false;
  const c2w = frameCameraToWorld(cam);
  const parent = e.parent === null ? null : worldOf(s, e.parent);
  const tr = c2w && transformForPose(e, parent, c2w);
  if (!tr) return false;
  const heldAny = ALIGN_FIELDS.some(([, tool]) => timelineLockNote(o.timelineHeld, id, tool));
  const opts = {
    shown: e,
    ...(o.recorder !== undefined ? { recorder: o.recorder } : {}),
  };
  // nothing held: the one scene step it always was
  if (!heldAny) return setFieldValue(s, id, ['transform'], tr, 'Align to View', opts);
  let ok = true;
  for (const [key] of ALIGN_FIELDS)
    ok =
      setFieldValue(s, id, ['transform', key], tr[key], 'Align to View', {
        ...opts,
        step: GIZMO_STEP[key] * 2,
      }) && ok;
  return ok;
}
