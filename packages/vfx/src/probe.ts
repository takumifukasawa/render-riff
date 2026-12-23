/**
 * VX3 value table: which particles a lane's probe kernels write out, and how the rows are read
 * back (pure, no GPU). While the table is open the lane runs its kernels with one more storage
 * buffer (layout.ts PROBE_*): `post` and `spawn` write a particle and the `Value` results of
 * their stack into the row of its slot. Rows are fixed slots (`slot = row * stride`), so a row
 * stays on one line whatever the order of the alive list; a particle that dies leaves its last
 * values, the next one in the slot takes the row over (`born` changes).
 */
import { VALUE_MODULE } from './blocks-value';
import {
  PROBE_AT,
  PROBE_HEADER_BYTES,
  PROBE_ROWS,
  probeRowBytes,
  VFX_PARTICLE_BYTES,
} from './layout';
import { localWgsl } from './locals';
import type { ResolvedEffect, ResolvedModule } from './schema';

/** One `Value` module whose result the rows hold (`local.<id>` of its stage). */
export type ProbeColumn = { stage: 'initialize' | 'update'; id: string };

const valueModules = (nodes: readonly ResolvedModule[]): ResolvedModule[] =>
  nodes.filter((n) => n.enabled && n.block.id === VALUE_MODULE);

/** The value columns of `eff`, in the order the row stores them (disabled modules have none). */
export function probeColumns(eff: ResolvedEffect): ProbeColumn[] {
  return (['update', 'initialize'] as const).flatMap((stage) =>
    valueModules(eff[stage]).map((n) => ({ stage, id: n.id })),
  );
}

/** Rows spread over the slots in use: low slots are reused first, so `alive` bounds them roughly. */
export function probeStride(alive: number | null, capacity: number): number {
  return Math.max(1, Math.floor(Math.min(alive ?? 0, capacity) / PROBE_ROWS));
}

/** `struct` + binding of the probe buffer (group 0). */
export function probeDecl(eff: ResolvedEffect, binding: number): string {
  const n = Math.ceil(probeColumns(eff).length / 4) * 4;
  const values = n > 0 ? `, v: array<f32, ${n}>` : '';
  return `
struct VfxProbeRow { pt: Particle, updated: u32, spawned: u32, r0: u32, r1: u32${values} };
struct VfxProbe { stride: u32, r0: u32, r1: u32, r2: u32, rows: array<VfxProbeRow, ${PROBE_ROWS}> };
@group(0) @binding(${binding}) var<storage, read_write> vfxProbe: VfxProbe;
`;
}

/**
 * The write at the end of `stage`'s kernel (`pt` final, `slot` known, the modules' `n_<id>` in
 * scope). A spawn clears `updated`: the update values of the slot's last particle are not its own.
 */
export function probeWrite(eff: ResolvedEffect, stage: 'initialize' | 'update'): string {
  const first = stage === 'update' ? 0 : valueModules(eff.update).length;
  const values = valueModules(eff[stage])
    .map(
      (n, i) =>
        `    vfxProbe.rows[vfxRow].v[${first + i}] = ${localWgsl(n.id, n.block.outputs[0]!)};\n`,
    )
    .join('');
  const marks =
    stage === 'update'
      ? '    vfxProbe.rows[vfxRow].updated = lane.frame + 1u;\n'
      : '    vfxProbe.rows[vfxRow].spawned = lane.frame + 1u;\n' +
        '    vfxProbe.rows[vfxRow].updated = 0u;\n';
  return (
    '  let vfxRow = slot / vfxProbe.stride;\n' +
    `  if (vfxRow < ${PROBE_ROWS}u && vfxRow * vfxProbe.stride == slot) {\n` +
    `    vfxProbe.rows[vfxRow].pt = pt;\n${marks}${values}  }\n`
  );
}

export type ProbeRow = {
  slot: number;
  /** `dead`: the last values of a particle that is gone. `empty`: nothing written since opening. */
  state: 'alive' | 'dead' | 'empty';
  /** Lane frame the particle spawned on (another value = another particle); null = before opening. */
  born: number | null;
  position: [number, number, number];
  velocity: [number, number, number];
  age: number;
  lifetime: number;
  color: [number, number, number, number];
  size: number;
  /** The per-particle random number (`attrib.y`, 0..1). */
  random: number;
  user: [number, number, number, number];
  /**
   * Per column. null = this particle has not run that stage since the table opened (its spawn was
   * earlier, or it was spawned by the last step). A computed NaN / Infinity comes as it is.
   */
  values: (number | null)[];
};

/**
 * The rows of a probe buffer copied after lane frame `frame` (slots beyond `capacity` left out).
 * A living particle runs `post` or `spawn` every step, so a row not written by `frame` is dead.
 */
export function readProbeRows(
  bytes: ArrayBuffer,
  columns: readonly ProbeColumn[],
  frame: number,
  capacity: number,
): { stride: number; rows: ProbeRow[] } {
  const f = new Float32Array(bytes);
  const u = new Uint32Array(bytes);
  const stride = u[0]!;
  const rows: ProbeRow[] = [];
  for (let r = 0; r < PROBE_ROWS && r * stride < capacity; r++) {
    const o = (PROBE_HEADER_BYTES + r * probeRowBytes(columns.length)) / 4;
    const at = (k: number) => f[o + k]!;
    const vec3 = (k: number): [number, number, number] => [at(k), at(k + 1), at(k + 2)];
    const vec4 = (k: number): [number, number, number, number] => [...vec3(k), at(k + 3)];
    const updated = u[o + PROBE_AT.updated / 4]!;
    const spawned = u[o + PROBE_AT.spawned / 4]!;
    const last = Math.max(updated, spawned);
    rows.push({
      slot: r * stride,
      state: last === 0 ? 'empty' : last > frame ? 'alive' : 'dead',
      born: spawned > 0 ? spawned - 1 : null,
      position: vec3(0),
      age: at(3),
      velocity: vec3(4),
      lifetime: at(7),
      color: vec4(8),
      size: at(12),
      random: at(13),
      user: vec4(VFX_PARTICLE_BYTES / 4 - 4),
      values: columns.map((c, i) =>
        (c.stage === 'update' ? updated : spawned) > 0 ? at(PROBE_AT.values / 4 + i) : null,
      ),
    });
  }
  return { stride, rows };
}
