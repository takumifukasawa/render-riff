/**
 * WGSL for the GPU-event / strip extension (trails.ts documents the model). Per frame, inside
 * the lane's compute pass (see codegen.ts for the base kernels):
 *
 *   prepare -> evPrepare (consumer dispatch from last frame's count, clear the write buffer)
 *   -> update -> post (EmitTrailEvents appends to evW; a dying head marks its strip)
 *   -> consume (last frame's events -> strip rings) -> spawn (AllocStrip pops the free stack)
 *   -> sweep (finished strips back to the free stack) -> finalize
 *
 * Bind groups: post / spawn get the extension as group 1; evPrepare, consume, sweep use their own
 * layouts at group 0 (so no buffer is ever bound both as storage and as indirect args).
 */
import type { BlendKind } from './codegen';
import {
  EVENT_BYTES,
  MAX_EVENTS_PER_FRAME,
  STRIP_FLAG,
  TRAIL_WORKGROUP,
  type TrailsConfig,
} from './trails';
import { LANE_MODEL_WGSL } from './lane-model';
import type { ResolvedEffect } from './schema';

/** Extension bind group (post / spawn at 1; consume / sweep at 0): entries by binding. */
export const TB = { evW: 0, evR: 1, stripState: 2, stripPoints: 3, lane: 4 } as const;
/** evPrepare layout: write / read event buffers + the lane's indirect args. */
export const TB_PREP = { evW: 0, evR: 1, args: 2 } as const;
/** Strip render layout. */
export const TB_RENDER = { cam: 0, lane: 1, stripState: 2, stripPoints: 3, model: 4 } as const;

export interface TrailShaders {
  config: TrailsConfig;
  evPrepare: string;
  consume: string;
  sweep: string;
  /** Vertex + fragment of the strip ribbon. */
  render: string;
  blend: BlendKind;
  /** Vertices per strip instance (points - 1 segments x 6). */
  vertsPerStrip: number;
}

export function trailsNode(eff: ResolvedEffect) {
  const out = eff.render;
  return out.block.id === 'OutputStrip' ? out : null;
}

export function trailsConfig(eff: ResolvedEffect): TrailsConfig | null {
  const out = trailsNode(eff);
  if (!out) return null;
  return {
    stripCount: Number(out.raw['stripCount']),
    points: Number(out.raw['points']),
    eventCapacity: Number(out.raw['eventCapacity']),
  };
}

export const hasTrails = (eff: ResolvedEffect): boolean => trailsNode(eff) !== null;

const types = (c: TrailsConfig) => /* wgsl */ `
const TRAIL_STRIPS: u32 = ${c.stripCount}u;
const TRAIL_POINTS: u32 = ${c.points}u;
const TRAIL_EV_CAP: u32 = ${c.eventCapacity}u;
const STRIP_HEAD_ALIVE: u32 = ${STRIP_FLAG.headAlive}u;
const STRIP_ALLOCATED: u32 = ${STRIP_FLAG.allocated}u;
const STRIP_JUST_DIED: u32 = ${STRIP_FLAG.justDied}u;
// ${EVENT_BYTES} bytes. info: x = strip id, y = parent slot, z = sequence, w = payload.
struct Ev { position: vec4f, color: vec4f, info: vec4u };
struct EvBuf { count: atomic<u32>, dropped: atomic<u32>, p0: u32, p1: u32, items: array<Ev> };
struct Strip { count: atomic<u32>, flags: atomic<u32>, last: atomic<u32>, p0: u32 };
struct StripState {
  free: atomic<u32>, p0: u32, p1: u32, p2: u32,
  freeList: array<u32, ${c.stripCount}>,
  strips: array<Strip, ${c.stripCount}>,
};
`;

const decl = (group: number, binding: number, d: string) =>
  `@group(${group}) @binding(${binding}) ${d};`;

/** Declarations the post kernel adds (extension group 1): event write buffer + strip state. */
export function postExtDecls(eff: ResolvedEffect): string {
  const c = trailsConfig(eff);
  if (!c) return '';
  return `${types(c)}
${decl(1, TB.evW, 'var<storage, read_write> evW: EvBuf')}
${decl(1, TB.stripState, 'var<storage, read_write> stripState: StripState')}
`;
}

/** Declarations the spawn kernel adds (extension group 1): strip state for AllocStrip. */
export function spawnExtDecls(eff: ResolvedEffect): string {
  const c = trailsConfig(eff);
  if (!c) return '';
  return `${types(c)}
${decl(1, TB.stripState, 'var<storage, read_write> stripState: StripState')}
`;
}

/** Statements run when a head dies (post kernel kill path): its strip stops growing. */
export function killExt(eff: ResolvedEffect): string {
  if (!hasTrails(eff)) return '';
  return `    if (pt.attrib.z >= 0.0) {
      let st = u32(pt.attrib.z);
      atomicAnd(&stripState.strips[st].flags, ~STRIP_HEAD_ALIVE);
      atomicOr(&stripState.strips[st].flags, STRIP_JUST_DIED);
    }
`;
}

export function trailsShaders(
  eff: ResolvedEffect,
  common: string,
  cameraWgsl: string,
): TrailShaders | null {
  const out = trailsNode(eff);
  const c = trailsConfig(eff);
  if (!out || !c) return null;
  const P = (n: string) => `P(${out.slots[n]}u)`;
  const pLife = P('pointLife');

  const evPrepare = /* wgsl */ `
${types(c)}
struct ArgsX { skip: array<u32, 12>, cX: u32, cY: u32, cZ: u32, r0: u32 };
${decl(0, TB_PREP.evW, 'var<storage, read_write> evW: EvBuf')}
${decl(0, TB_PREP.evR, 'var<storage, read_write> evR: EvBuf')}
${decl(0, TB_PREP.args, 'var<storage, read_write> args: ArgsX')}
@compute @workgroup_size(1) fn main() {
  let n = min(atomicLoad(&evR.count), TRAIL_EV_CAP);
  args.cX = (n + ${TRAIL_WORKGROUP - 1}u) / ${TRAIL_WORKGROUP}u; args.cY = 1u; args.cZ = 1u;
  atomicStore(&evW.count, 0u);
  atomicStore(&evW.dropped, 0u);
}
`;

  const extBindings = `
${decl(0, TB.evW, 'var<storage, read_write> evW: EvBuf')}
${decl(0, TB.evR, 'var<storage, read_write> evR: EvBuf')}
${decl(0, TB.stripState, 'var<storage, read_write> stripState: StripState')}
${decl(0, TB.stripPoints, 'var<storage, read_write> stripPoints: array<Ev>')}
${decl(0, TB.lane, 'var<uniform> lane: Lane')}
`;

  const consume = /* wgsl */ `
${common}
${types(c)}
${extBindings}
@compute @workgroup_size(${TRAIL_WORKGROUP}) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= min(atomicLoad(&evR.count), TRAIL_EV_CAP)) { return; }
  let e = evR.items[i];
  let s = e.info.x;
  if (s >= TRAIL_STRIPS) { return; }
  let seq = e.info.z;
  stripPoints[s * TRAIL_POINTS + seq % TRAIL_POINTS] = e;
  atomicMax(&stripState.strips[s].count, seq + 1u);
  atomicMax(&stripState.strips[s].last, bitcast<u32>(max(e.position.w, 0.0)));
}
`;

  const sweep = /* wgsl */ `
${common}
${types(c)}
${extBindings}
fn P(k: u32) -> f32 { return lane.vp[k / 4u][k % 4u]; }
@compute @workgroup_size(${TRAIL_WORKGROUP}) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let s = gid.x;
  if (s >= TRAIL_STRIPS) { return; }
  let f = atomicLoad(&stripState.strips[s].flags);
  if ((f & STRIP_ALLOCATED) == 0u || (f & STRIP_HEAD_ALIVE) != 0u) { return; }
  if ((f & STRIP_JUST_DIED) != 0u) {
    // One frame of grace: the head's last events are still in the write buffer.
    atomicAnd(&stripState.strips[s].flags, ~STRIP_JUST_DIED);
    return;
  }
  let cnt = atomicLoad(&stripState.strips[s].count);
  let last = bitcast<f32>(atomicLoad(&stripState.strips[s].last));
  if (cnt > 0u && lane.time - last <= ${pLife}) { return; }
  atomicStore(&stripState.strips[s].count, 0u);
  atomicStore(&stripState.strips[s].last, 0u);
  atomicStore(&stripState.strips[s].flags, 0u);
  let k = atomicAdd(&stripState.free, 1u);
  stripState.freeList[k] = s;
}
`;

  const blend: BlendKind = out.raw['blend'] === 'additive' ? 'additive' : 'alpha';
  const render = /* wgsl */ `
${common}
${cameraWgsl}
const TRAIL_STRIPS: u32 = ${c.stripCount}u;
const TRAIL_POINTS: u32 = ${c.points}u;
const STRIP_ALLOCATED: u32 = ${STRIP_FLAG.allocated}u;
struct Ev { position: vec4f, color: vec4f, info: vec4u };
struct StripR { count: u32, flags: u32, last: u32, p0: u32 };
struct StripStateR {
  free: u32, p0: u32, p1: u32, p2: u32,
  freeList: array<u32, ${c.stripCount}>,
  strips: array<StripR, ${c.stripCount}>,
};
${decl(0, TB_RENDER.cam, 'var<uniform> cam: Camera')}
${decl(0, TB_RENDER.lane, 'var<uniform> lane: Lane')}
${decl(0, TB_RENDER.stripState, 'var<storage, read> stripState: StripStateR')}
${decl(0, TB_RENDER.stripPoints, 'var<storage, read> stripPoints: array<Ev>')}
${decl(0, TB_RENDER.model, 'var<uniform> xf: LaneModel')}
${LANE_MODEL_WGSL}fn P(k: u32) -> f32 { return lane.vp[k / 4u][k % 4u]; }
struct VOut { @builtin(position) pos: vec4f, @location(0) color: vec4f };
@fragment fn fs(i: VOut) -> @location(0) vec4f {
  return vec4f(i.color.rgb * i.color.a, i.color.a);
}
// Mirrors trails.ts stripWidth / stripAlpha / segmentSeqs / ringSlot.
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) s: u32) -> VOut {
  var o: VOut;
  o.pos = vec4f(2.0, 2.0, 2.0, 1.0); // outside the clip volume: the segment is culled
  o.color = vec4f(0.0);
  let st = stripState.strips[s];
  if ((st.flags & STRIP_ALLOCATED) == 0u) { return o; }
  let j = vi / 6u;
  if (j + 1u >= min(st.count, TRAIL_POINTS)) { return o; }
  let seqB = st.count - 1u - j;
  let seqA = seqB - 1u;
  let pa = stripPoints[s * TRAIL_POINTS + seqA % TRAIL_POINTS];
  let pb = stripPoints[s * TRAIL_POINTS + seqB % TRAIL_POINTS];
  if (pa.info.z != seqA || pb.info.z != seqB) { return o; }
  let life = ${pLife};
  let ta = (lane.time - pa.position.w) / life;
  let tb = (lane.time - pb.position.w) / life;
  if (ta >= 1.0) { return o; }
  let corner = vi % 6u;
  // A,-  B,-  B,+  A,-  B,+  A,+
  let atB = corner == 1u || corner == 2u || corner == 4u;
  let side = select(-1.0, 1.0, corner == 2u || corner == 4u || corner == 5u);
  let t = clamp(select(ta, tb, atB), 0.0, 1.0);
  var p = pa;
  if (atB) { p = pb; }
  let width = mix(${P('widthStart')}, ${P('widthEnd')}, pow(t, ${P('widthCurve')})) * xf.sizeScale;
  let va = (cam.view * vfxWorld(pa.position.xyz)).xyz;
  let vb = (cam.view * vfxWorld(pb.position.xyz)).xyz;
  var dir = vb.xy - va.xy;
  if (dot(dir, dir) < 1e-12) { dir = vec2f(1.0, 0.0); }
  let perp = normalize(vec2f(-dir.y, dir.x));
  let v = select(va, vb, atB);
  o.pos = cam.proj * vec4f(v.xy + perp * side * 0.5 * width, v.z, 1.0);
  o.color = vec4f(p.color.rgb * ${P('emissive')}, p.color.a * pow(1.0 - t, ${P('alphaCurve')}));
  return o;
}
`;

  return {
    config: c,
    evPrepare,
    consume,
    sweep,
    render,
    blend,
    vertsPerStrip: (c.points - 1) * 6,
  };
}

export { MAX_EVENTS_PER_FRAME };
