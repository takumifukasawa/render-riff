// 0043 #3: every built-in module declares the attributes it reads / writes; this test keeps the
// declarations in sync with the WGSL (`(*pt).<member>` in a module function, `pt.<member>` in the
// render shader codegen emits for a render module) and with the local.* ports.
import { describe, expect, it } from 'vitest';
import { BLOCKS, PARTICLE_MEMBERS, type BlockDef } from './blocks';
import { generateLaneShaders } from './codegen';
import { POINT_CLOUD } from './effects/point-cloud';
import { TRAILS } from './effects/trails';
import { VOXELS } from './effects/voxels';
import { resolveEffect, type EffectDef } from './schema';

type Access = { reads: Set<string>; writes: Set<string> };

/**
 * Particle member accesses in WGSL: `<ptr>.<member>` followed by `=` (not `==`) is a write, a
 * compound assignment (`+=`, ...) is a read and a write, anything else is a read.
 */
function particleAccess(wgsl: string, ptr: RegExp): Access {
  const reads = new Set<string>();
  const writes = new Set<string>();
  const re = new RegExp(`${ptr.source}\\.(\\w+)(?:\\.\\w+)?\\s*(\\+=|-=|\\*=|/=|=(?!=))?`, 'g');
  for (const m of wgsl.matchAll(re)) {
    const attr = `particle.${m[1]}`;
    if (m[2] === '=') writes.add(attr);
    else if (m[2]) {
      reads.add(attr);
      writes.add(attr);
    } else reads.add(attr);
  }
  return { reads, writes };
}

const MODULE_PTR = /\(\*pt\)/;
const RENDER_PTR = /\bpt/;

/** The render shaders codegen emits for a render module (inside a minimal valid effect). */
function renderShaderOf(block: BlockDef): string {
  const host: Record<string, EffectDef> = { OutputMesh: VOXELS, OutputStrip: TRAILS };
  const base = host[block.id] ?? POINT_CLOUD;
  const def: EffectDef = { ...base, render: [{ id: 'out', module: block.id }] };
  const s = generateLaneShaders(resolveEffect(def));
  return [s.render, s.renderLit ?? '', s.trails?.render ?? ''].join('\n');
}

/** Differences between a module's declaration and what its code does (empty = in sync). */
function declarationErrors(block: BlockDef): string[] {
  const errors: string[] = [];
  let found: Access;
  if (block.stage === 'render') {
    found = particleAccess(renderShaderOf(block), RENDER_PTR);
    found.writes.clear(); // render shaders bind particles read-only (`let pt = particles[...]`)
  } else found = particleAccess(block.wgsl, MODULE_PTR);
  for (const p of block.inputs) found.reads.add(`local.${p.name}`);
  for (const p of block.outputs) found.writes.add(`local.${p.name}`);
  const cmp = (kind: 'reads' | 'writes') => {
    const declared = new Set<string>(block[kind]);
    for (const a of found[kind])
      if (!declared.has(a)) errors.push(`${block.id}: ${kind} ${a} is not declared`);
    for (const a of declared)
      if (!found[kind].has(a)) errors.push(`${block.id}: declares ${kind} ${a}, the code does not`);
  };
  cmp('reads');
  cmp('writes');
  // a module with outputs returns them in Out_<Id> (local.* = struct fields)
  if (block.outputs.length > 0) {
    const struct = new RegExp(`struct Out_${block.id} \\{([^}]*)\\}`).exec(block.wgsl)?.[1] ?? '';
    for (const o of block.outputs)
      if (!new RegExp(`\\b${o.name}:`).test(struct))
        errors.push(`${block.id}: Out_${block.id} has no field ${o.name}`);
  }
  return errors;
}

describe('module reads / writes declarations (0043 #3)', () => {
  it('the registry has the 25 built-in modules, every one with declarations', () => {
    expect(BLOCKS.size).toBe(25); // OutputFreePoint (VI4), the 20 of schema v1, SpawnFromDepth split in two, Accelerate (G2a), FillToCapacity + FreeSpawn (G2c)
    for (const b of BLOCKS.values()) {
      expect(Array.isArray(b.reads), b.id).toBe(true);
      expect(Array.isArray(b.writes), b.id).toBe(true);
      for (const a of [...b.reads, ...b.writes])
        expect(a, b.id).toMatch(
          new RegExp(`^(particle\\.(${PARTICLE_MEMBERS.join('|')})|local\\.\\w+)$`),
        );
    }
  });

  it('every declaration matches the WGSL body / render shader and the local ports', () => {
    for (const b of BLOCKS.values()) expect(declarationErrors(b), b.id).toEqual([]);
  });

  it('removing one declaration fails the check (each module, each entry)', () => {
    for (const b of BLOCKS.values())
      for (const kind of ['reads', 'writes'] as const)
        b[kind].forEach((a, i) => {
          const cut: BlockDef = { ...b, [kind]: b[kind].filter((_, j) => j !== i) };
          expect(declarationErrors(cut), `${b.id} without ${kind} ${a}`).toContainEqual(
            `${b.id}: ${kind} ${a} is not declared`,
          );
        });
  });

  it('every param has a doc; emitter / render modules have no WGSL function', () => {
    for (const b of BLOCKS.values()) {
      for (const p of b.params) expect(p.doc.length, `${b.id}.${p.name}`).toBeGreaterThan(0);
      if (b.stage === 'emitter' || b.stage === 'render') expect(b.wgsl, b.id).toBe('');
      else expect(b.wgsl, b.id).toContain(`fn blk_${b.id}(`);
    }
  });
});
