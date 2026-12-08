/**
 * SA06 (decision 0022 A, Q32): Orbit and Follow as `defineComponent` definitions of the core
 * module (`render-riff`), run by the script runner like any script. They replace the hand-written
 * per-frame code of the output's `scene-cameras.ts`: each frame, in `lateUpdate` (after the
 * entity's `update` scripts), they write the camera entity's local `transform.t` / `transform.r`
 * (its scale is kept) through the entity view, so the override patch carries the pose and the
 * renderers see the effective scene (0023: read-only in Play, no ghost).
 *
 * - **Orbit**: orbits the target's world position (none = the world origin, C403 / Q90) at
 *   `distance` / `yaw` / `pitch` (degrees; numbers or params, clamped to 0.2..50 m and -85..85),
 *   smoothed by `lag` seconds (exponential). The entity's authored transform is not used while it
 *   runs. A target that (through Orbit / Follow targets) leads back to the entity counts as none.
 * - **Follow**: the target's world pose x the entity's own local transform as it was when the
 *   instance started (the offset), with `positionLag` / `rotationLag` seconds of smoothing.
 *   Without a target, with a target cycle, or while an enabled Orbit is on the entity, it writes
 *   nothing. Several Orbit / Follow on one entity: the last writer wins (Orbit first, as before).
 * - Both skip an iPhone Camera (its pose is the capture pose: `cameraWarnings` says "ignored").
 * - Evaluation order: scene order, then component list order; a mover whose target is moved by
 *   another mover later in scene order sees that one a frame late.
 * - A disabled instance stops writing and keeps its last pose (0022 B, disabled-keeps-writes).
 *
 * State (the lag's previous values) lives in the component's `state` (SB00): Stop / Restart start fresh.
 */
import { DEFAULT_ORBIT, FOLLOW_COMPONENT, IPHONE_CAMERA_ACTOR, ORBIT_COMPONENT } from './cameras';
import { componentEnabled } from './hierarchy';
import { localMatrix, rotationFromQuat } from './math';
import {
  composeRigid,
  decomposeRigid,
  invertAffine,
  lookAtPose,
  mat4dOf,
  multiplyPose,
  slerpQuat,
} from './pose';
import { defineComponent, prop, type EntityView, type ScriptContext } from './script';
import { Entity, type Quat, type Vec3 } from './types';

const ORBIT_MIN_PITCH = -85;
const ORBIT_MAX_PITCH = 85;
const ORBIT_MIN_DISTANCE = 0.2;
const ORBIT_MAX_DISTANCE = 50;
const DEG = Math.PI / 180;

const smoothing = (lag: number, dt: number): number =>
  lag > 0 && dt >= 0 ? 1 - Math.exp(-dt / lag) : 1;

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/**
 * `startId`'s Orbit / Follow targets lead back to `selfId` (or `startId` is it): such a target
 * would feed the mover its own output.
 */
function leadsBack(ctx: ScriptContext, startId: string, selfId: string): boolean {
  const byId = new Map(ctx.scene.entities.map((e) => [e.id, e]));
  const seen = new Set<string>();
  let id: string | null = startId;
  while (id !== null && !seen.has(id)) {
    if (id === selfId) return true;
    seen.add(id);
    const e = byId.get(id);
    if (!e) return false;
    let next: string | null = null;
    for (const c of e.components) {
      if (c.type !== ORBIT_COMPONENT && c.type !== FOLLOW_COMPONENT) continue;
      const t = c.data['target'];
      if (componentEnabled(c.data) && typeof t === 'string') {
        next = t;
        break;
      }
    }
    id = next;
  }
  return false;
}

/** Writes the world pose `world` as the entity's local `t` / `r` (parent folded out). */
function writeWorldPose(ctx: ScriptContext, entity: EntityView, world: Float64Array): void {
  let m: Float64Array = world;
  if (entity.parent !== null) {
    const parent = ctx.worldMatrix(entity.parent);
    if (parent) m = multiplyPose(invertAffine(parent), world);
  }
  const d = decomposeRigid(m);
  entity.transform.t = [d.position[0], d.position[1], d.position[2]];
  // V605 (decision 0024 B): the principal triple each frame (no `near`): a Play-time value going
  // from 179 to -179 is accepted (it is not saved)
  entity.transform.r = rotationFromQuat(d.rotation);
}

/** The iPhone Camera (its pose is the capture's): an entity with that primary component. */
const drivenElsewhere = (e: EntityView): boolean =>
  e.components.some((c) => c.type === IPHONE_CAMERA_ACTOR);

type OrbitState = { yaw: number; pitch: number; distance: number; pivot: Vec3 };

export const Orbit = defineComponent({
  id: ORBIT_COMPONENT,
  state: (): { smoothed: OrbitState | null } => ({ smoothed: null }),
  props: {
    target: prop.ref(Entity, { hint: 'What to orbit around (none: the world origin)' }),
    distance: prop.number({
      default: DEFAULT_ORBIT.distance,
      min: ORBIT_MIN_DISTANCE,
      max: ORBIT_MAX_DISTANCE,
    }),
    yaw: prop.number({ default: DEFAULT_ORBIT.yaw }),
    pitch: prop.number({
      default: DEFAULT_ORBIT.pitch,
      min: ORBIT_MIN_PITCH,
      max: ORBIT_MAX_PITCH,
    }),
    lag: prop.number({ default: 0, min: 0, hint: 'Smoothing seconds' }),
  },
  lateUpdate(self, ctx) {
    const e = self.entity;
    if (drivenElsewhere(e)) return;
    const p = self.props;
    const target = p.target && !leadsBack(ctx, p.target.id, e.id) ? p.target : null;
    const tw = target ? ctx.worldMatrix(target) : null;
    const pivot: Vec3 = tw ? [tw[12]!, tw[13]!, tw[14]!] : [0, 0, 0];
    const want = {
      yaw: p.yaw,
      pitch: clamp(p.pitch, ORBIT_MIN_PITCH, ORBIT_MAX_PITCH),
      distance: clamp(p.distance, ORBIT_MIN_DISTANCE, ORBIT_MAX_DISTANCE),
    };
    const prev = self.state.smoothed;
    const a = prev ? smoothing(p.lag, ctx.dt) : 1;
    const st: OrbitState = prev
      ? {
          // the shortest way round for the yaw
          yaw: prev.yaw + (((((want.yaw - prev.yaw) % 360) + 540) % 360) - 180) * a,
          pitch: prev.pitch + (want.pitch - prev.pitch) * a,
          distance: prev.distance + (want.distance - prev.distance) * a,
          pivot: [
            prev.pivot[0] + (pivot[0] - prev.pivot[0]) * a,
            prev.pivot[1] + (pivot[1] - prev.pivot[1]) * a,
            prev.pivot[2] + (pivot[2] - prev.pivot[2]) * a,
          ],
        }
      : { ...want, pivot };
    self.state.smoothed = st;
    const y = st.yaw * DEG;
    const pi = st.pitch * DEG;
    const eye: Vec3 = [
      st.pivot[0] + st.distance * Math.cos(pi) * Math.sin(y),
      st.pivot[1] + st.distance * Math.sin(pi),
      st.pivot[2] + st.distance * Math.cos(pi) * Math.cos(y),
    ];
    writeWorldPose(ctx, e, lookAtPose(eye, st.pivot));
  },
});

type FollowState = {
  /** The entity's own local matrix when the instance started. */
  offset: Float64Array;
  position?: Vec3;
  rotation?: Quat;
};

const ownOffset = (self: { readonly entity: EntityView }): Float64Array =>
  mat4dOf(localMatrix(self.entity.transform));

export const Follow = defineComponent({
  id: FOLLOW_COMPONENT,
  state: (): { follow: FollowState | null } => ({ follow: null }),
  props: {
    target: prop.ref(Entity, { hint: 'What to follow' }),
    positionLag: prop.number({ default: 0, min: 0, hint: 'Smoothing seconds' }),
    rotationLag: prop.number({ default: 0, min: 0, hint: 'Smoothing seconds' }),
  },
  start(self) {
    self.state.follow = { offset: ownOffset(self) };
  },
  lateUpdate(self, ctx) {
    const e = self.entity;
    if (drivenElsewhere(e)) return;
    // an enabled Orbit on the entity wins
    if (e.components.some((c) => c.type === ORBIT_COMPONENT && componentEnabled(c.data))) return;
    const target = self.props.target;
    if (!target || leadsBack(ctx, target.id, e.id)) return;
    const tw = ctx.worldMatrix(target);
    if (!tw) return;
    const st = (self.state.follow ??= { offset: ownOffset(self) });
    const want = decomposeRigid(multiplyPose(tw, st.offset));
    const first = st.position === undefined || st.rotation === undefined;
    const ap = first ? 1 : smoothing(self.props.positionLag, ctx.dt);
    const ar = first ? 1 : smoothing(self.props.rotationLag, ctx.dt);
    const prevP = st.position ?? want.position;
    const position: Vec3 = [
      prevP[0] + (want.position[0] - prevP[0]) * ap,
      prevP[1] + (want.position[1] - prevP[1]) * ap,
      prevP[2] + (want.position[2] - prevP[2]) * ap,
    ];
    const rotation = slerpQuat(st.rotation ?? want.rotation, want.rotation, ar);
    st.position = position;
    st.rotation = rotation;
    writeWorldPose(ctx, e, composeRigid(rotation, position));
  },
});
