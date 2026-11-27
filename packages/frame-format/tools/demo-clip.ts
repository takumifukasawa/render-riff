// Deterministic synthetic DEMO CLIP (T311): a stand-in for the M1-M3 demo recordings until real
// iPhone clips exist. A .rrclip of wire `frame` messages (same bytes a phone would send) showing
//
//   - a "desk" (static geometry: tabletop at y = 0.75 m with a magenta marker, a floor, a back wall),
//   - a standing "person" (static cylinder, personMask = 255),
//   - a camera that pans left / right around the desk (yaw +-0.4 rad, small sideways drift, looking
//     down 20 degrees), period = the clip length so the loop is seamless,
//   - a "hand" (sphere, personMask = 255) that moves toward the camera along the optical axis once
//     per loop (t = 3.8 .. 6.2 s, closest at t = 5 s) and so passes in front of an M2 cube placed
//     one metre ahead of the camera at t = 0 / 5 / 10 s,
//   - frame metadata `orientation` (default landscapeLeft = the phone held 180 degrees rotated:
//     the sensor image is upside down and the camera pose is rolled to match, as ARKit reports it).
//
// Everything is ray-cast analytically from the same ground truth that the exported helpers
// (`demoCameraPose`, `demoHand`, `distanceToHuman`, `DEMO_MARKER`) expose, so tests compare the app
// against geometry, not against another copy of the app. World = ARKit world (right-handed, +Y up,
// metres); depth = z-depth along the camera forward axis. No clocks, no Math.random: the same
// options give the same bytes.
import jpeg from 'jpeg-js';
import {
  ARKIT_CONVENTIONS,
  CLOCK_BASE,
  createClipWriter,
  appendClipFrame,
  finishClipWriter,
  encodeFramePayload,
  type FrameMetaInput,
  type InterfaceOrientation,
  type SectionInput,
} from '../src/index';

export type Vec3 = [number, number, number];

export interface DemoClipOptions {
  /** Clip length in seconds; the pan period is 10 s, so a multiple of 10 loops seamlessly. */
  seconds?: number;
  fps?: number;
  rgbWidth?: number;
  rgbHeight?: number;
  depthWidth?: number;
  depthHeight?: number;
  /** JPEG quality 0..1. */
  quality?: number;
  orientation?: InterfaceOrientation;
  /**
   * Test variant (T314): the metadata `orientation` / `displayTransform` to write instead of
   * `orientation`, while the pose and pixels still follow `orientation`. Models a phone whose UI
   * orientation disagrees with how it is held (rotation lock); the Mac must trust the pose.
   */
  metaOrientation?: InterfaceOrientation;
}

export const DEMO_DEFAULTS = {
  seconds: 10,
  fps: 30,
  rgbWidth: 320,
  rgbHeight: 240,
  depthWidth: 128,
  depthHeight: 96,
  quality: 0.7,
  orientation: 'landscapeLeft' as InterfaceOrientation,
};

/** Pan period (s): the clip loops seamlessly when its length is a multiple of this. */
export const DEMO_PERIOD = 10;
/** Focal length in RGB pixels per RGB width (0.83 = the fake sender's). */
export const DEMO_FOCAL = 0.83;

const DESK_Y = 0.75;
const DESK_X = 0.9;
const DESK_Z0 = -1.9;
const DESK_Z1 = -0.5;
const WALL_Z = -3.2;
/** Magenta marker on the tabletop (world centre, half edge). */
export const DEMO_MARKER = { center: [0.3, DESK_Y, -1.0] as Vec3, half: 0.06 };
/** Standing person: vertical cylinder. */
export const DEMO_PERSON = { x: 0.6, z: -1.8, radius: 0.25, height: 1.7 };
const HAND_RADIUS = 0.1;
const HAND_FROM = 3.8;
const HAND_SPAN = 2.4;

const PITCH = -0.35;

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const add = (a: Vec3, b: Vec3, k = 1): Vec3 => [a[0] + k * b[0], a[1] + k * b[1], a[2] + k * b[2]];
const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const neg = (a: Vec3): Vec3 => [-a[0], -a[1], -a[2]];

export interface DemoPose {
  position: Vec3;
  /** Upright camera basis (landscapeRight-style, independent of the phone orientation). */
  right: Vec3;
  up: Vec3;
  back: Vec3;
  /** Sensor basis: image +x / image up direction (rolled by the orientation). */
  sx: Vec3;
  sy: Vec3;
  /** 4x4 column-major ARKit camera.transform (sensor basis, as the phone reports it). */
  cameraToWorld: number[];
  yaw: number;
}

/** Sensor axes per UIInterfaceOrientation (image as sent is rotated by the display transform). */
function sensorBasis(o: InterfaceOrientation, right: Vec3, up: Vec3): [Vec3, Vec3] {
  switch (o) {
    case 'landscapeRight':
      return [right, up];
    case 'landscapeLeft':
      return [neg(right), neg(up)];
    case 'portrait':
      return [neg(up), right];
    case 'portraitUpsideDown':
      return [up, neg(right)];
  }
}

/** ARKit displayTransform (sensor -> upright viewport) per orientation: [a, b, c, d, tx, ty]. */
const DISPLAY_TRANSFORM: Record<InterfaceOrientation, number[]> = {
  landscapeRight: [1, 0, 0, 1, 0, 0],
  landscapeLeft: [-1, 0, 0, -1, 1, 1],
  portrait: [0, 1, -1, 0, 1, 0],
  portraitUpsideDown: [0, -1, 1, 0, 0, 1],
};

/** Camera pose at clip time t (seconds). */
export function demoCameraPose(
  t: number,
  orientation: InterfaceOrientation = DEMO_DEFAULTS.orientation,
): DemoPose {
  const phase = (2 * Math.PI * t) / DEMO_PERIOD;
  const yaw = 0.4 * Math.sin(phase);
  const position: Vec3 = [0.2 * Math.sin(phase), 1.3, 0.2];
  // yaw about +Y (forward -Z turns toward -X for positive yaw), then pitch about camera right
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const right: Vec3 = [cy, 0, -sy];
  const back0: Vec3 = [sy, 0, cy];
  const fwd0 = neg(back0);
  const cp = Math.cos(PITCH);
  const sp = Math.sin(PITCH);
  const fwd = add(scale(fwd0, cp), [0, sp, 0]);
  const up = add([0, cp, 0], fwd0, -sp);
  const back = neg(fwd);
  const [sx, sY] = sensorBasis(orientation, right, up);
  // prettier-ignore
  const cameraToWorld = [
    sx[0], sx[1], sx[2], 0,
    sY[0], sY[1], sY[2], 0,
    back[0], back[1], back[2], 0,
    position[0], position[1], position[2], 1,
  ];
  return { position, right, up, back, sx, sy: sY, cameraToWorld, yaw };
}

/** The hand at clip time t (t may be any real; the clip loops): centre in world, null when absent. */
export function demoHand(
  t: number,
  orientation: InterfaceOrientation = DEMO_DEFAULTS.orientation,
): { center: Vec3; radius: number; distance: number } | null {
  const tt = ((t % DEMO_PERIOD) + DEMO_PERIOD) % DEMO_PERIOD;
  const k = tt - HAND_FROM;
  if (k < 0 || k > HAND_SPAN) return null;
  const distance = 1.8 - 1.35 * Math.sin((Math.PI * k) / HAND_SPAN);
  const pose = demoCameraPose(tt, orientation);
  return { center: add(pose.position, pose.back, -distance), radius: HAND_RADIUS, distance };
}

/** World position of the camera-forward point `distance` metres ahead of the pose at time t. */
export function demoPointAhead(t: number, distance: number): Vec3 {
  const p = demoCameraPose(t);
  return add(p.position, p.back, -distance);
}

/** Distance from a world point to the nearest person / hand surface at clip time t (m, >= 0). */
export function distanceToHuman(p: Vec3, t: number): number {
  const c = DEMO_PERSON;
  const r = Math.hypot(p[0] - c.x, p[2] - c.z);
  const dy = p[1] < 0 ? -p[1] : p[1] > c.height ? p[1] - c.height : 0;
  const dr = Math.max(0, r - c.radius);
  // (outside the radius: distance to the side surface; inside: to the nearest of side / caps)
  let best =
    r > c.radius || dy > 0
      ? Math.hypot(dr, dy)
      : Math.min(c.radius - r, Math.abs(p[1]), Math.abs(c.height - p[1]));
  const hand = demoHand(t);
  if (hand) {
    const d = Math.abs(
      Math.hypot(p[0] - hand.center[0], p[1] - hand.center[1], p[2] - hand.center[2]) - hand.radius,
    );
    best = Math.min(best, d);
  }
  return best;
}

interface Hit {
  t: number;
  kind: 'desk' | 'marker' | 'floor' | 'wall' | 'person' | 'hand';
  point: Vec3;
  normal: Vec3;
}

function rayHit(o: Vec3, d: Vec3, hand: ReturnType<typeof demoHand>): Hit | null {
  let best: Hit | null = null;
  const take = (t: number, kind: Hit['kind'], normal: Vec3) => {
    if (t > 0.05 && (!best || t < best.t)) best = { t, kind, point: add(o, d, t), normal };
  };
  // horizontal planes: tabletop (within the rectangle), floor
  if (d[1] !== 0) {
    const tt = (DESK_Y - o[1]) / d[1];
    const p = add(o, d, tt);
    if (tt > 0 && Math.abs(p[0]) <= DESK_X && p[2] >= DESK_Z0 && p[2] <= DESK_Z1) {
      const m = DEMO_MARKER;
      const onMarker =
        Math.abs(p[0] - m.center[0]) <= m.half && Math.abs(p[2] - m.center[2]) <= m.half;
      take(tt, onMarker ? 'marker' : 'desk', [0, 1, 0]);
    }
    take((0 - o[1]) / d[1], 'floor', [0, 1, 0]);
  }
  if (d[2] !== 0) {
    const tt = (WALL_Z - o[2]) / d[2];
    if (tt > 0 && add(o, d, tt)[1] >= 0) take(tt, 'wall', [0, 0, 1]);
  }
  // person: cylinder side + top cap
  {
    const c = DEMO_PERSON;
    const ox = o[0] - c.x;
    const oz = o[2] - c.z;
    const a = d[0] * d[0] + d[2] * d[2];
    if (a > 1e-12) {
      const b = ox * d[0] + oz * d[2];
      const disc = b * b - a * (ox * ox + oz * oz - c.radius * c.radius);
      if (disc >= 0) {
        const tt = (-b - Math.sqrt(disc)) / a;
        const y = o[1] + d[1] * tt;
        if (tt > 0 && y >= 0 && y <= c.height) {
          const p = add(o, d, tt);
          take(tt, 'person', [(p[0] - c.x) / c.radius, 0, (p[2] - c.z) / c.radius]);
        }
      }
    }
    if (d[1] !== 0) {
      const tt = (c.height - o[1]) / d[1];
      const p = add(o, d, tt);
      if (tt > 0 && Math.hypot(p[0] - c.x, p[2] - c.z) <= c.radius) take(tt, 'person', [0, 1, 0]);
    }
  }
  if (hand) {
    const oc = add(o, hand.center, -1);
    const b = dot(oc, d);
    const a = dot(d, d);
    const disc = b * b - a * (dot(oc, oc) - hand.radius * hand.radius);
    if (disc >= 0) {
      const tt = (-b - Math.sqrt(disc)) / a;
      if (tt > 0) {
        const p = add(o, d, tt);
        take(tt, 'hand', scale(add(p, hand.center, -1), 1 / hand.radius));
      }
    }
  }
  return best;
}

const checker = (a: number, b: number, size: number): boolean =>
  (Math.floor(a / size) + Math.floor(b / size)) % 2 === 0;

function color(h: Hit, d: Vec3): [number, number, number] {
  switch (h.kind) {
    case 'marker':
      return [220, 40, 200];
    case 'desk':
      return checker(h.point[0], h.point[2], 0.1) ? [125, 90, 58] : [110, 78, 50];
    case 'floor':
      return checker(h.point[0], h.point[2], 0.5) ? [70, 70, 75] : [58, 58, 64];
    case 'wall':
      return [40, 70 + Math.min(60, Math.round(h.point[1] * 30)), 120];
    case 'person': {
      const k = 0.65 + 0.35 * Math.abs(dot(h.normal, d));
      return [Math.round(60 * k), Math.round(150 * k), Math.round(90 * k)];
    }
    case 'hand': {
      const k = 0.6 + 0.4 * Math.abs(dot(h.normal, d));
      return [Math.round(235 * k), Math.round(185 * k), Math.round(165 * k)];
    }
  }
}

/** Frame metadata + sections of the clip at time `t` (frame id = index + 1). */
export function makeDemoFrame(
  frameId: number,
  t: number,
  opts: DemoClipOptions = {},
): { meta: FrameMetaInput; sections: SectionInput[] } {
  const o = { ...DEMO_DEFAULTS, ...opts };
  const pose = demoCameraPose(t, o.orientation);
  const hand = demoHand(t, o.orientation);
  const fx = o.rgbWidth * DEMO_FOCAL;
  const cx = o.rgbWidth / 2;
  const cy = o.rgbHeight / 2;
  // pixel (u, v) in 0..1 of the SENSOR image -> world ray (z component = -1: t is the z-depth)
  const ray = (u: number, v: number): Vec3 => {
    const x = (u * o.rgbWidth - cx) / fx;
    const y = -(v * o.rgbHeight - cy) / fx;
    return [
      pose.sx[0] * x + pose.sy[0] * y + pose.back[0] * -1,
      pose.sx[1] * x + pose.sy[1] * y + pose.back[1] * -1,
      pose.sx[2] * x + pose.sy[2] * y + pose.back[2] * -1,
    ];
  };

  const rw = o.rgbWidth;
  const rh = o.rgbHeight;
  const rgba = Buffer.alloc(rw * rh * 4);
  for (let y = 0; y < rh; y++) {
    for (let x = 0; x < rw; x++) {
      const d = ray((x + 0.5) / rw, (y + 0.5) / rh);
      const h = rayHit(pose.position, d, hand);
      const c = h ? color(h, d) : [0, 0, 0];
      const i = (y * rw + x) * 4;
      rgba[i] = c[0]!;
      rgba[i + 1] = c[1]!;
      rgba[i + 2] = c[2]!;
      rgba[i + 3] = 255;
    }
  }
  const enc = jpeg.encode({ data: rgba, width: rw, height: rh }, Math.round(o.quality * 100));

  const dw = o.depthWidth;
  const dh = o.depthHeight;
  const depth = new Float32Array(dw * dh);
  const confidence = new Uint8Array(dw * dh);
  const mask = new Uint8Array(dw * dh);
  for (let y = 0; y < dh; y++) {
    for (let x = 0; x < dw; x++) {
      const d = ray((x + 0.5) / dw, (y + 0.5) / dh);
      const h = rayHit(pose.position, d, hand);
      const i = y * dw + x;
      if (!h) continue; // depth 0 = missing
      depth[i] = h.t;
      const human = h.kind === 'person' || h.kind === 'hand';
      confidence[i] = h.t > 4 ? 0 : h.kind === 'floor' || h.kind === 'wall' ? 1 : 2;
      mask[i] = human ? 255 : 0;
    }
  }
  const sections: SectionInput[] = [
    {
      name: 'rgb',
      format: 'jpeg',
      width: rw,
      height: rh,
      data: new Uint8Array(enc.data.buffer, enc.data.byteOffset, enc.data.byteLength),
    },
    { name: 'depth', format: 'f32', width: dw, height: dh, data: depth },
    { name: 'confidence', format: 'u8', width: dw, height: dh, data: confidence },
    { name: 'personMask', format: 'u8', width: dw, height: dh, data: mask },
  ];
  return {
    meta: {
      frameId,
      timestamps: { arkit: t, sentAt: t * 1000, clockBase: { ...CLOCK_BASE } },
      intrinsics: { fx, fy: fx, cx, cy, referenceWidth: rw, referenceHeight: rh },
      cameraToWorld: pose.cameraToWorld,
      conventions: { ...ARKIT_CONVENTIONS },
      trackingState: 'normal',
      orientation: o.metaOrientation ?? o.orientation,
      displayTransform: DISPLAY_TRANSFORM[o.metaOrientation ?? o.orientation],
    },
    sections,
  };
}

/** The whole clip as .rrclip bytes (header + frame messages + footer index). */
export async function generateDemoClip(opts: DemoClipOptions = {}): Promise<Uint8Array> {
  const o = { ...DEMO_DEFAULTS, ...opts };
  const chunks: Uint8Array[] = [];
  const writer = createClipWriter({
    write: (b) => {
      chunks.push(b);
      return Promise.resolve();
    },
  });
  const n = Math.round(o.seconds * o.fps);
  for (let k = 0; k < n; k++) {
    const t = k / o.fps;
    const f = makeDemoFrame(k + 1, t, o);
    await appendClipFrame(writer, encodeFramePayload(f.meta, f.sections), {
      frameId: k + 1,
      arkit: t,
      receivedAt: t * 1000,
    });
  }
  await finishClipWriter(writer);
  const total = chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}
