/**
 * Trails blocks (T306): the event emitter, the strip allocator and the strip output. They use
 * the GPU-event / strip extension (trails.ts): the kernels declare `evW`, `evR`, `stripState`,
 * `stripPoints` and the `TRAIL_*` constants (trails-codegen.ts) when a lane contains one of
 * them. A lane with any of these needs all three (`trailsErrors`).
 */
import type { BlockDef } from './blocks';
import { EMISSIVE_PARAM } from './emissive';
import type { ResolvedModule } from './schema';
import { MAX_EVENTS_PER_FRAME } from './trails';

const ALLOC_STRIP: BlockDef = {
  id: 'AllocStrip',
  stage: 'initialize',
  doc:
    'Takes a strip from the free stack for the new head (attrib.z = strip id, attrib.w = event ' +
    'sequence 0). No strip left = the head is rejected (no slot is consumed). Must be the last ' +
    'initialize module.',
  reads: [],
  writes: ['particle.attrib'],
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
  reads: ['particle.position', 'particle.velocity', 'particle.color', 'particle.attrib'],
  writes: ['particle.attrib'],
  inputs: [],
  outputs: [],
  params: [
    {
      name: 'rate',
      doc: 'Events per second of head age.',
      unit: '1/s',
      type: 'float',
      default: 60,
      min: 0,
      max: 1000,
    },
  ],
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
  stage: 'render',
  doc:
    'Camera-facing ribbon per strip: segment between consecutive points, width ' +
    'widthStart -> widthEnd over the point age (pow curve), alpha (1 - t)^alphaCurve, ' +
    'additive (no depth write) or alpha blend; depth-tested against the target. Draws the ' +
    'strips (fed by EmitTrailEvents), not the head particles.',
  reads: [],
  writes: [],
  inputs: [],
  outputs: [],
  params: [
    {
      name: 'blend',
      doc: 'alpha = premultiplied alpha blend; additive = add (no depth write).',
      type: 'enum',
      default: 'additive',
      options: ['alpha', 'additive'],
      codegen: true,
    },
    {
      name: 'stripCount',
      doc: 'Strips (ring buffers) = concurrent trails; heads without a strip are rejected.',
      type: 'int',
      default: 512,
      min: 1,
      max: 4096,
      codegen: true,
    },
    {
      name: 'points',
      doc: 'Points per strip ring.',
      type: 'int',
      default: 32,
      min: 2,
      max: 256,
      codegen: true,
    },
    {
      name: 'eventCapacity',
      doc: 'Event buffer capacity per frame (two buffers).',
      type: 'int',
      default: 16384,
      min: 64,
      max: 1_048_576,
      codegen: true,
    },
    {
      name: 'pointLife',
      doc: 'Seconds a point stays visible.',
      unit: 's',
      type: 'float',
      default: 0.15,
      min: 0.001,
      max: 60,
    },
    {
      name: 'widthStart',
      doc: 'Ribbon width at a new point.',
      unit: 'm',
      type: 'float',
      default: 0.025,
      min: 0,
      max: 10,
    },
    {
      name: 'widthEnd',
      doc: 'Ribbon width at the end of pointLife.',
      unit: 'm',
      type: 'float',
      default: 0.01,
      min: 0,
      max: 10,
    },
    {
      name: 'widthCurve',
      doc: 'Width easing exponent over the point age.',
      type: 'float',
      default: 1,
      min: 0.01,
      max: 16,
    },
    {
      name: 'alphaCurve',
      doc: 'Alpha = (1 - t)^alphaCurve over the point age.',
      type: 'float',
      default: 1,
      min: 0.01,
      max: 16,
    },
    EMISSIVE_PARAM,
  ],
  ext: 'trails',
  wgsl: '',
};

export const TRAIL_BLOCKS: readonly BlockDef[] = [ALLOC_STRIP, EMIT_TRAIL_EVENTS, OUTPUT_STRIP];

export const usesTrails = (modules: readonly ResolvedModule[]): boolean =>
  modules.some((n) => n.block.ext === 'trails');

/** G3-0: `; disabled: <stage>.<id>, ...` for the disabled ones of `ms` (empty when none). */
export function disabledNote(ms: readonly ResolvedModule[]): string {
  const off = ms.filter((m) => !m.enabled).map((m) => `${m.stage}.${m.id}`);
  return off.length > 0 ? `; disabled: ${off.join(', ')}` : '';
}

/**
 * Cross-module rules of the extension (AllocStrip + EmitTrailEvents + OutputStrip go together).
 * G3-0: AllocStrip / EmitTrailEvents count enabled modules only (a disabled one emits no call);
 * the extension is in use when any module, enabled or not, is a trails module (its declarations
 * stay in the kernels).
 */
export function trailsErrors(r: {
  initialize: readonly ResolvedModule[];
  update: readonly ResolvedModule[];
  render: ResolvedModule;
}): string[] {
  const all = [...r.initialize, ...r.update, r.render];
  if (!usesTrails(all)) return [];
  const errors: string[] = [];
  const of = (id: string) => all.filter((n) => n.block.id === id);
  const named = (ms: readonly ResolvedModule[]) =>
    ms.filter((n) => n.enabled).map((n) => `${n.stage}.${n.id}`);
  if (r.render.block.id !== 'OutputStrip')
    errors.push(
      `render.${r.render.id}: AllocStrip / EmitTrailEvents need an OutputStrip render module (got ${r.render.block.id})`,
    );
  const alloc = named(of('AllocStrip'));
  const emit = named(of('EmitTrailEvents'));
  if (alloc.length !== 1)
    errors.push(
      `initialize: exactly one AllocStrip module is required (got ${alloc.join(', ') || 'none'}${disabledNote(of('AllocStrip'))})`,
    );
  if (emit.length !== 1)
    errors.push(
      `update: exactly one EmitTrailEvents module is required (got ${emit.join(', ') || 'none'}${disabledNote(of('EmitTrailEvents'))})`,
    );
  const run = r.initialize.filter((n) => n.enabled);
  const last = run[run.length - 1];
  if (alloc.length === 1 && last?.block.id !== 'AllocStrip')
    errors.push(
      `${alloc[0]}: AllocStrip must be the last initialize module (it can reject the head)`,
    );
  return errors;
}
