/**
 * Display orientation from the CAPTURE CAMERA POSE (gravity), stage 3 / T314. Pure; no DOM, no GPU.
 *
 * Source of truth for which way the phone was held. Frame metadata `orientation` is the phone UI's
 * `interfaceOrientation`, which the rotation lock (and a landscape-only app flipped 180 degrees with
 * the lock on) keeps wrong; gravity is not affected. Metadata is only a hint: used while there is no
 * usable pose, and logged (rate-limited) when it disagrees with the pose.
 *
 * Conventions (same as `conventions.ts`, the one place for them): ARKit world +Y is up, so gravity is
 * world -Y; `cameraToWorld` is column-major with the camera's x / y / z axes in columns 0 / 1 / 2;
 * camera space is the SENSOR frame (x = image right, y = image up of the image as sent, which is
 * upright in `landscapeRight`). Gravity in camera space = R^T (0, -1, 0) = -(m[1], m[5], m[9]).
 *
 * Gravity direction in the camera xy plane per orientation (consistent with `DISPLAY_TRANSFORMS` in
 * `shared/orientation.ts`, where e.g. portrait shows sensor -x at the top):
 *   landscapeRight (0, -1)    landscapeLeft (0, +1)    portrait (+1, 0)    portraitUpsideDown (-1, 0)
 *
 * Hysteresis: the first usable pose picks the nearest orientation. Afterwards a different one is
 * taken only when gravity is more than `45 + marginDeg` degrees away from the current orientation's
 * direction (i.e. well inside the new one) for `stableFrames` consecutive frames, so a tilt or
 * noisy roll near the 45 degree boundary never flips the view. A camera pointing nearly straight up
 * or down (gravity mostly along the optical axis) says nothing about roll: the current value is kept.
 */
import type { FrameMeta, InterfaceOrientation } from '@render-riff/frame-format';

/** `pose` / `metadata`: where the value came from; `locked`: frozen by the `lock` mode; `default`: nothing known. */
export type OrientationSource = 'pose' | 'metadata' | 'locked' | 'default';

/**
 * How the displayed orientation follows the phone (T316, param `camera.orientationMode`):
 * - `landscape` (default): only landscapeLeft / landscapeRight; a portrait / upside-down pose keeps
 *   the current landscape value. The first value of a stream is the nearer landscape side (landscape
 *   metadata, then landscapeLeft, while there is no usable pose).
 * - `lock`: freezes the value current at the moment of locking (landscapeLeft if none was ever
 *   resolved); a fresh stream / reset does not change it.
 * - `auto4`: all four orientations from the pose (T314 / T315).
 */
export const ORIENTATION_MODES = ['landscape', 'lock', 'auto4'] as const;
export type OrientationMode = (typeof ORIENTATION_MODES)[number];

export function nextOrientationMode(m: OrientationMode): OrientationMode {
  return ORIENTATION_MODES[(ORIENTATION_MODES.indexOf(m) + 1) % ORIENTATION_MODES.length]!;
}

const isLandscape = (o: InterfaceOrientation | null | undefined): boolean =>
  o === 'landscapeLeft' || o === 'landscapeRight';

export interface ResolvedOrientation {
  /** null = unknown (no usable pose, no metadata): callers treat it as sensor-native landscapeRight. */
  orientation: InterfaceOrientation | null;
  source: OrientationSource | null;
}

/** Gravity direction (unit, camera xy plane) per orientation. */
export const GRAVITY_XY: Record<InterfaceOrientation, readonly [number, number]> = {
  landscapeRight: [0, -1],
  landscapeLeft: [0, 1],
  portrait: [1, 0],
  portraitUpsideDown: [-1, 0],
};

const ORIENTATIONS = Object.keys(GRAVITY_XY) as InterfaceOrientation[];

/**
 * Unit gravity in capture camera space, or null when the pose is unusable: wrong length, not finite,
 * degenerate, or an exact identity rotation (what a not-yet-tracking session / a placeholder sends).
 */
export function gravityInCamera(
  cameraToWorld: readonly number[] | undefined,
): [number, number, number] | null {
  const m = cameraToWorld;
  if (!m || m.length !== 16 || !m.every(Number.isFinite)) return null;
  const identity =
    m[0] === 1 &&
    m[1] === 0 &&
    m[2] === 0 &&
    m[4] === 0 &&
    m[5] === 1 &&
    m[6] === 0 &&
    m[8] === 0 &&
    m[9] === 0 &&
    m[10] === 1;
  if (identity) return null;
  // Dot of each camera axis (unit-normalised) with world -Y.
  const axis = (c: number): number => {
    const x = m[c * 4]!;
    const y = m[c * 4 + 1]!;
    const z = m[c * 4 + 2]!;
    const len = Math.hypot(x, y, z);
    return len > 1e-6 ? -y / len : NaN;
  };
  const g: [number, number, number] = [axis(0), axis(1), axis(2)];
  if (!g.every(Number.isFinite)) return null;
  const len = Math.hypot(...g);
  if (len < 1e-6) return null;
  return [g[0] / len, g[1] / len, g[2] / len];
}

/** Angle in degrees (0..180) between gravity (camera xy) and an orientation's gravity direction. */
export function angleFromOrientationDeg(gx: number, gy: number, o: InterfaceOrientation): number {
  const [ox, oy] = GRAVITY_XY[o];
  const len = Math.hypot(gx, gy);
  if (len < 1e-9) return 180;
  const c = Math.max(-1, Math.min(1, (gx * ox + gy * oy) / len));
  return (Math.acos(c) * 180) / Math.PI;
}

/** Orientation whose gravity direction is nearest (no hysteresis). */
export function nearestOrientation(gx: number, gy: number): InterfaceOrientation {
  let best: InterfaceOrientation = 'landscapeRight';
  let bestAngle = Infinity;
  for (const o of ORIENTATIONS) {
    const a = angleFromOrientationDeg(gx, gy, o);
    if (a < bestAngle) {
      bestAngle = a;
      best = o;
    }
  }
  return best;
}

export interface PoseOrientationOptions {
  /** Degrees past the 45 degree boundary before a switch is considered (default 30). */
  marginDeg?: number;
  /** Consecutive frames the new orientation must hold (default 8, ~0.27 s at 30 fps). */
  stableFrames?: number;
  /**
   * Minimum length of gravity's projection on the image plane (default 0.35, i.e. the optical axis
   * within ~70 degrees of vertical); below it the roll is not trusted and the current value is kept.
   */
  minImagePlaneGravity?: number;
  /** Only landscapeLeft / landscapeRight are ever returned (T316 `landscape` mode). */
  landscapeOnly?: boolean;
}

/** Pose -> orientation with hysteresis (see the module comment). */
export class PoseOrientationTracker {
  private readonly marginDeg: number;
  private readonly stableFrames: number;
  private readonly minPlane: number;
  private current: InterfaceOrientation | null = null;
  private pending: InterfaceOrientation | null = null;
  private pendingCount = 0;
  /** Only the two landscape orientations are produced (a portrait pose keeps the current value). */
  landscapeOnly: boolean;

  constructor(o: PoseOrientationOptions = {}) {
    this.landscapeOnly = o.landscapeOnly ?? false;
    this.marginDeg = o.marginDeg ?? 30;
    this.stableFrames = Math.max(1, Math.round(o.stableFrames ?? 8));
    this.minPlane = o.minImagePlaneGravity ?? 0.35;
  }

  /** Current pose-derived orientation (null until a usable pose was seen). */
  get value(): InterfaceOrientation | null {
    return this.current;
  }

  /**
   * Feeds one frame's pose. Returns the pose-derived orientation, or null when this pose is unusable
   * (`gravityInCamera` null) or no orientation was established yet (first poses all flat).
   */
  update(cameraToWorld: readonly number[] | undefined): InterfaceOrientation | null {
    const g = gravityInCamera(cameraToWorld);
    if (!g) return null;
    const [gx, gy] = g;
    if (Math.hypot(gx, gy) < this.minPlane) {
      this.pending = null;
      this.pendingCount = 0;
      return this.current;
    }
    if (this.landscapeOnly && !isLandscape(this.current)) this.current = null;
    const nearest = nearestOrientation(gx, gy);
    if (this.landscapeOnly && !isLandscape(nearest)) {
      // A portrait-ish pose: the first value is the nearer landscape side (gravity's y sign; a tie
      // is landscapeLeft), later it changes nothing.
      this.pending = null;
      this.pendingCount = 0;
      if (this.current === null) this.current = gy < 0 ? 'landscapeRight' : 'landscapeLeft';
      return this.current;
    }
    if (this.current === null) {
      this.current = nearest;
      return nearest;
    }
    const far = angleFromOrientationDeg(gx, gy, this.current) > 45 + this.marginDeg;
    if (nearest === this.current || !far) {
      this.pending = null;
      this.pendingCount = 0;
      return this.current;
    }
    if (this.pending === nearest) this.pendingCount++;
    else {
      this.pending = nearest;
      this.pendingCount = 1;
    }
    if (this.pendingCount >= this.stableFrames) {
      this.current = nearest;
      this.pending = null;
      this.pendingCount = 0;
    }
    return this.current;
  }

  reset(): void {
    this.current = null;
    this.pending = null;
    this.pendingCount = 0;
  }
}

export interface OrientationResolverOptions extends PoseOrientationOptions {
  /** Disagreement log sink (default console.warn). */
  log?: (message: string) => void;
  /** Clock in ms (default performance.now / Date.now). */
  now?: () => number;
  /** Minimum time between two disagreement logs (default 10 s). */
  logIntervalMs?: number;
  /** Silence (ms, by `receivedAt`) that counts as a new stream (default 500). */
  gapMs?: number;
  /** Initial mode (default `landscape`). */
  mode?: OrientationMode;
}

/**
 * Per-frame display orientation: the pose wins, metadata is the fallback when there is no usable
 * pose. A metadata / pose disagreement is logged once per distinct pair, at most once per
 * `logIntervalMs`.
 */
export class OrientationResolver {
  readonly tracker: PoseOrientationTracker;
  private readonly log: (message: string) => void;
  private readonly now: () => number;
  private readonly logIntervalMs: number;
  private readonly gapMs: number;
  private lastLogAt = -Infinity;
  private lastLoggedPair: string | null = null;
  private modeValue: OrientationMode;
  private locked: InterfaceOrientation = 'landscapeLeft';
  /** Last non-null value handed out (what `lock` freezes). */
  private lastValue: InterfaceOrientation | null = null;

  constructor(o: OrientationResolverOptions = {}) {
    this.modeValue = o.mode ?? 'landscape';
    this.tracker = new PoseOrientationTracker({
      ...o,
      landscapeOnly: this.modeValue === 'landscape',
    });
    if (this.modeValue === 'lock') this.locked = 'landscapeLeft';
    this.log = o.log ?? ((m) => console.warn(m));
    this.now = o.now ?? (() => globalThis.performance?.now() ?? Date.now());
    this.logIntervalMs = o.logIntervalMs ?? 10_000;
    this.gapMs = o.gapMs ?? 500;
  }

  get mode(): OrientationMode {
    return this.modeValue;
  }

  /**
   * Changing the mode makes the new one decide afresh (the tracker is reset), except that `lock`
   * freezes the value last shown (landscapeLeft if none ever was).
   */
  set mode(m: OrientationMode) {
    if (m === this.modeValue) return;
    this.modeValue = m;
    if (m === 'lock') this.locked = this.lastValue ?? 'landscapeLeft';
    this.tracker.landscapeOnly = m === 'landscape';
    this.tracker.reset();
  }

  /**
   * `ctx` identifies the frame's stream. A discontinuity (different input kind, new capture
   * sessionId, frameId going backwards = restart / seek / loop wrap, or a silence longer than
   * `gapMs` = stop -> play, reconnect) resets the tracker, so the FIRST usable pose of the new stream
   * decides at once (no hysteresis against the previous stream's last value).
   */
  resolve(
    meta: Pick<FrameMeta, 'cameraToWorld' | 'orientation'> &
      Partial<Pick<FrameMeta, 'frameId' | 'sessionId'>>,
    ctx: { source?: string; receivedAt?: number } = {},
  ): ResolvedOrientation {
    const r = this.resolveMode(meta, ctx);
    if (r.orientation !== null) this.lastValue = r.orientation;
    return r;
  }

  private resolveMode(
    meta: Pick<FrameMeta, 'cameraToWorld' | 'orientation'> &
      Partial<Pick<FrameMeta, 'frameId' | 'sessionId'>>,
    ctx: { source?: string; receivedAt?: number },
  ): ResolvedOrientation {
    this.detectDiscontinuity(meta, ctx);
    if (this.modeValue === 'lock') return { orientation: this.locked, source: 'locked' };
    const fromPose = this.tracker.update(meta.cameraToWorld);
    const hint = meta.orientation ?? null;
    if (this.modeValue === 'landscape' && fromPose === null) {
      if (isLandscape(hint)) return { orientation: hint, source: 'metadata' };
      const held = this.tracker.value;
      return held
        ? { orientation: held, source: 'pose' }
        : { orientation: 'landscapeLeft', source: 'default' };
    }
    if (fromPose === null) {
      return hint ? { orientation: hint, source: 'metadata' } : { orientation: null, source: null };
    }
    if (hint !== null && hint !== fromPose) {
      const pair = `${hint}->${fromPose}`;
      const t = this.now();
      if (pair !== this.lastLoggedPair && t - this.lastLogAt >= this.logIntervalMs) {
        this.lastLoggedPair = pair;
        this.lastLogAt = t;
        this.log(
          `[stage3] orientation: frame metadata says ${hint}, the camera pose says ${fromPose}; using the pose`,
        );
      }
    }
    return { orientation: fromPose, source: 'pose' };
  }

  private last: { key: string; frameId: number | null; at: number | null } | null = null;

  private detectDiscontinuity(
    meta: Partial<Pick<FrameMeta, 'frameId' | 'sessionId'>>,
    ctx: { source?: string; receivedAt?: number },
  ): void {
    const key = `${ctx.source ?? ''}|${meta.sessionId ?? ''}`;
    const frameId = typeof meta.frameId === 'number' ? meta.frameId : null;
    const at = typeof ctx.receivedAt === 'number' ? ctx.receivedAt : null;
    const l = this.last;
    if (
      l &&
      (l.key !== key ||
        (frameId !== null && l.frameId !== null && frameId < l.frameId) ||
        (at !== null && l.at !== null && at - l.at > this.gapMs))
    ) {
      this.tracker.reset();
    }
    this.last = { key, frameId, at };
  }

  reset(): void {
    this.tracker.reset();
    this.last = null;
  }
}

/**
 * The frame metadata the orientation seam (`uvTransformFor`, e.g. `orientationUvTransform`) should
 * see: `orientation` replaced by the resolved one. `orientationUvTransform` prefers `orientation`
 * over `displayTransform`, so a disagreeing phone `displayTransform` is overridden too.
 */
export function withResolvedOrientation<M extends Pick<FrameMeta, 'orientation'>>(
  meta: M,
  r: ResolvedOrientation,
): M {
  return r.orientation === null ? meta : { ...meta, orientation: r.orientation };
}
