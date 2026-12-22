// Test helpers for the G2a format change (the pre-G2a update kernel -> the post kernel's
// integration; the built-in effects' constant GLSL acceleration -> the Accelerate module).
import type { EffectDef } from '../schema';

/** `def` without the Accelerate module (pre-G2a definitions had the acceleration in GLSL). */
export function withoutAccel(def: EffectDef): EffectDef {
  return { ...def, update: def.update.filter((m) => m.module !== 'Accelerate') };
}

/** Undo G2a's kernel changes in generated WGSL (integration, Accelerate, 80 B Particle, comments). */
export function g2aUndo(v: unknown): unknown {
  if (typeof v === 'string')
    return v
      .replace(/\nfn blk_Accelerate\([\s\S]*?\n}\n/, '\n')
      .replace(/ {2}blk_Accelerate\([^\n]*\n/, '')
      .replace(
        '  // G2a: the integration the removed update kernel did (same point of the frame, same f32 order).\n  pt.position = vec4f(pt.position.xyz + pt.velocity.xyz * lane.dt, pt.position.w);\n',
        '',
      )
      .replace('attrib: vec4f, user: vec4f };', 'attrib: vec4f };')
      .replace('  pt.user = vec4f(0.0);\n', '')
      .replace(
        '// R416: after the integration, before the modules: a diverged particle (or every particle on\n  // particles.reset)',
        '// R416: after the user update (previous kernel), before the blocks: a diverged particle (or\n  // every particle on particles.reset)',
      )
      .replace(/\n{3,}/g, '\n\n');
  if (v && typeof v === 'object')
    return Object.fromEntries(Object.entries(v).map(([k, y]) => [k, g2aUndo(y)]));
  return v;
}
