/**
 * Trails blocks (T306): the event emitter, the strip allocator and the strip output. They use
 * the GPU-event / strip extension (trails.ts): the kernels declare `evW`, `evR`, `stripState`,
 * `stripPoints` and the `TRAIL_*` constants (trails-codegen.ts) when a lane contains one of
 * them. A lane with any of these needs all three (`trailsErrors`).
 */
import type { BlockDef } from './blocks';
import { EMISSIVE_PARAM } from './emissive';
import type { ResolvedNode } from './schema';
import { MAX_EVENTS_PER_FRAME } from './trails';

const ALLOC_STRIP: BlockDef = {
  id: 'AllocStrip',
  stage: 'initialize',
  doc:
    'Takes a strip from the free stack for the new head (attrib.z = strip id, attrib.w = event ' +
    'sequence 0). No strip left = the head is rejected (no slot is consumed). Must be the last ' +
    'initialize node.',
  inputs: [],
  outputs: [],
  params: [],
  rejects: true,
  ext: 'trails',
  wgsl: /* wgsl */ `
struct Out_AllocStrip { ok: bool };
fn blk_AllocStrip(pt: ptr<function, Particle>, ctx: ptr<function, Ctx>) -> Out_AllocStrip {
  var o: Out_AllocStrip;
  o.ok = false;
  for (var k = 0u; k < 64u; k++) {
    let c = atomicLoad(&stripState.free);
    if (c == 0u) { return o; }
    let r = atomicCompareExchangeWeak(&stripState.free, c, c - 1u);
    if (r.exchanged) {
      let s = stripState.freeList[c - 1u];
      atomicStore(&stripState.strips[s].count, 0u);
      atomicStore(&stripState.strips[s].last, 0u);
      atomicStore(&stripState.strips[s].flags, STRIP_HEAD_ALIVE | STRIP_ALLOCATED);
      (*pt).attrib.z = f32(s);
      (*pt).attrib.w = 0.0;
      o.ok = true;
      return o;
    }
  }
  return o;
}
`,
};

const EMIT_TRAIL_EVENTS: BlockDef = {
  id: 'EmitTrailEvents',
  stage: 'update',
  doc:
    'GPU events: appends `rate` events per second of the head age to the event buffer (position ' +
    'back-extrapolated to the event time, head colour, strip id, sequence). The strip consumes ' +
    'them next frame. Heads without a strip emit nothing.',
  inputs: [],
  outputs: [],
  params: [{ name: 'rate', type: 'float', default: 60, min: 0, max: 1000 }],
  ext: 'trails',
  wgsl: /* wgsl */ `
fn blk_EmitTrailEvents(pt: ptr<function, Particle>, ctx: ptr<function, Ctx>, rate: f32) {
  let strip = (*pt).attrib.z;
  if (strip < 0.0) { return; }
  let r = max(rate, 0.0);
  let a0 = (*pt).position.w;
  let a1 = a0 + lane.dt;
  let b0 = floor(a0 * r);
  let n = u32(clamp(floor(a1 * r) - b0, 0.0, ${MAX_EVENTS_PER_FRAME}.0));
  var seq = u32((*pt).attrib.w);
  for (var j = 0u; j < n; j++) {
    let off = (b0 + 1.0 + f32(j)) / r - a1; // <= 0: seconds before the end of this frame
    var e: Ev;
    e.position = vec4f((*pt).position.xyz + (*pt).velocity.xyz * off, max(lane.time + off, 0.0));
    e.color = (*pt).color;
    e.info = vec4u(u32(strip), 0u, seq + j, 0u);
    let i = atomicAdd(&evW.count, 1u);
    if (i < TRAIL_EV_CAP) { evW.items[i] = e; } else { atomicAdd(&evW.dropped, 1u); }
  }
  (*pt).attrib.w = f32(seq + n);
}
`,
};

const OUTPUT_STRIP: BlockDef = {
  id: 'OutputStrip',
  stage: 'output',
  doc:
    'Camera-facing ribbon per strip: segment between consecutive points, width ' +
    'widthStart -> widthEnd over the point age (pow curve), alpha (1 - t)^alphaCurve, ' +
    'additive (no depth write) or alpha blend; depth-tested against the target.',
  inputs: [],
  outputs: [],
  params: [
    {
      name: 'blend',
      type: 'enum',
      default: 'additive',
      options: ['alpha', 'additive'],
      codegen: true,
    },
    /** Strips (ring buffers) = concurrent trails; heads without a strip are rejected. */
    { name: 'stripCount', type: 'int', default: 512, min: 1, max: 4096, codegen: true },
    /** Points per strip ring. */
    { name: 'points', type: 'int', default: 32, min: 2, max: 256, codegen: true },
    /** Event buffer capacity per frame (two buffers). */
    { name: 'eventCapacity', type: 'int', default: 16384, min: 64, max: 1_048_576, codegen: true },
    /** Seconds a point stays visible. */
    { name: 'pointLife', type: 'float', default: 0.15, min: 0.001, max: 60 },
    { name: 'widthStart', type: 'float', default: 0.025, min: 0, max: 10 },
    { name: 'widthEnd', type: 'float', default: 0.01, min: 0, max: 10 },
    { name: 'widthCurve', type: 'float', default: 1, min: 0.01, max: 16 },
    { name: 'alphaCurve', type: 'float', default: 1, min: 0.01, max: 16 },
    EMISSIVE_PARAM,
  ],
  ext: 'trails',
  wgsl: '',
};

export const TRAIL_BLOCKS: readonly BlockDef[] = [ALLOC_STRIP, EMIT_TRAIL_EVENTS, OUTPUT_STRIP];

export const usesTrails = (nodes: readonly ResolvedNode[]): boolean =>
  nodes.some((n) => n.block.ext === 'trails');

/** Cross-node rules of the extension (AllocStrip + EmitTrailEvents + OutputStrip go together). */
export function trailsErrors(r: {
  initialize: readonly ResolvedNode[];
  update: readonly ResolvedNode[];
  output: ResolvedNode;
}): string[] {
  const all = [...r.initialize, ...r.update, r.output];
  if (!usesTrails(all)) return [];
  const errors: string[] = [];
  const count = (id: string) => all.filter((n) => n.block.id === id).length;
  if (r.output.block.id !== 'OutputStrip')
    errors.push('nodes: AllocStrip / EmitTrailEvents need an OutputStrip output');
  if (count('AllocStrip') !== 1) errors.push('nodes: exactly one AllocStrip node is required');
  if (count('EmitTrailEvents') !== 1)
    errors.push('nodes: exactly one EmitTrailEvents node is required');
  const last = r.initialize[r.initialize.length - 1];
  if (count('AllocStrip') === 1 && last?.block.id !== 'AllocStrip')
    errors.push('nodes: AllocStrip must be the last initialize node (it can reject the head)');
  return errors;
}
