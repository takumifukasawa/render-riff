/// <reference types="node" />
// G2c: free-particles as an ordinary effect (emitter mode): FillToCapacity fills every free slot,
// FreeSpawn seeds a slot with the stage-1 per-index spawn (seedFreeParticles), R416 re-seeds in
// place, and `acceleration()` is a custom module file.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadShaderCompiler } from '@render-riff/shader-compiler-wasm';
import { generateLaneShaders } from './codegen';
import type { CustomModuleInput } from './custom-module';
import {
  FREE_ACCELERATION_MODULE,
  writeFreeHostGlobals,
  FREE_ACCELERATION_MODULE_FILE,
  FREE_PARTICLES_VFX,
  accelerationModuleSource,
  accelerationOfModuleSource,
} from './effects/free-particles';
import { POINT_CLOUD } from './effects/point-cloud';
import { createLaneController, frameLaneController, setThrottleLaneController } from './lanes';
import { validateEffect, type EffectDef } from './schema';

const sc = loadShaderCompiler();
const STAGE1_ACCELERATION = readFileSync(
  new URL('../../../sketches/default/acceleration.glsl', import.meta.url),
  'utf8',
);
const SAMPLE_MODULE = readFileSync(
  new URL(`../../../sketches/vfx/${FREE_ACCELERATION_MODULE_FILE}`, import.meta.url),
  'utf8',
);

const modulesOf = (source: string) =>
  new Map<string, CustomModuleInput>([
    [
      'acceleration',
      {
        path: FREE_ACCELERATION_MODULE_FILE,
        source,
        compiled: sc.compileVfxModule('acceleration', source),
      },
    ],
  ]);

function resolved(def: EffectDef = FREE_PARTICLES_VFX, source = FREE_ACCELERATION_MODULE) {
  const r = validateEffect(def, undefined, modulesOf(source));
  if (!r.ok) throw new Error(r.errors.join('\n'));
  return r.effect;
}

describe('G2c free-particles effect', () => {
  it('validates: FillToCapacity emitter, FreeSpawn, the acceleration module, no kill', () => {
    const e = resolved();
    expect(e.def.capacity).toBe(1_000_000);
    expect(e.emitter.block.id).toBe('FillToCapacity');
    expect(e.initialize[0]!.block.id).toBe('FreeSpawn');
    expect(e.update.map((m) => (m.block.custom ? 'custom' : m.block.id))).toEqual(['custom']);
    expect(e.update.some((m) => m.block.kills)).toBe(false);
  });

  it('VI4: a project file from before OutputFreePoint (render OutputPoint) still loads', () => {
    const old = resolved({ ...FREE_PARTICLES_VFX, render: [{ id: 'out', module: 'OutputPoint' }] });
    expect(generateLaneShaders(old).output.kind).toBe('point');
    // same kernels as the shipped effect: the Engine's lane simulates the same
    expect(generateLaneShaders(old).post).toBe(generateLaneShaders(resolved()).post);
  });

  it('the emitter requests the whole capacity every running step (the GPU caps it by the free slots)', () => {
    const c = createLaneController(0, resolved());
    setThrottleLaneController(c, 1);
    expect(frameLaneController(c, 1 / 60, false)).toEqual({ run: true, spawnRequest: 1_000_000 });
    expect(frameLaneController(c, 1 / 60, false)).toEqual({ run: true, spawnRequest: 1_000_000 });
  });

  it('the kernels validate in naga', () => {
    const s = generateLaneShaders(resolved());
    for (const k of [s.post, s.spawn]) {
      const v = sc.validateWgsl(k);
      expect(v.message).toBeNull();
    }
  });

  it('spawn takes the dead slot first and seeds the slot (per-index spawn)', () => {
    const spawn = generateLaneShaders(resolved()).spawn.split('fn main(')[1]!;
    const pop = spawn.indexOf('let slot = deadList[d];');
    const call = spawn.indexOf('blk_FreeSpawn(&pt, &ctx, slot');
    expect(pop).toBeGreaterThan(0);
    expect(call).toBeGreaterThan(pop);
  });

  it('R416 / particles.reset re-seed in place (FreeSpawn of the slot), never the kill path', () => {
    const post = generateLaneShaders(resolved()).post.split('fn main(')[1]!;
    expect(post).toContain('blk_FreeSpawn(&pt, &ctx, slot');
    expect(post).not.toContain('deadList[d] = slot');
    // After the modules too: the state left in the buffer is always finite and in bounds.
    const last = post.lastIndexOf('vfxNeedsReseed(');
    expect(last).toBeGreaterThan(post.indexOf('vm_acceleration_module('));
  });

  it('no kill module is needed with a slot-seeded source; other effects still need AgeAndKill', () => {
    const withKill: EffectDef = {
      ...structuredClone(FREE_PARTICLES_VFX),
      update: [...FREE_PARTICLES_VFX.update, { id: 'age', module: 'AgeAndKill' }],
    };
    expect(validateEffect(withKill, undefined, modulesOf(FREE_ACCELERATION_MODULE)).ok).toBe(true);
    const noKill: EffectDef = {
      ...structuredClone(POINT_CLOUD),
      update: POINT_CLOUD.update.filter((m) => m.module !== 'AgeAndKill'),
    };
    const r = validateEffect(noKill);
    expect(r.ok ? [] : r.errors).toContainEqual(expect.stringContaining('AgeAndKill'));
  });

  it('G3-0 x G2c: a slot-seeded source counts enabled kill modules only (at most one)', () => {
    const kills = (secondEnabled: boolean): EffectDef => ({
      ...structuredClone(FREE_PARTICLES_VFX),
      update: [
        ...FREE_PARTICLES_VFX.update,
        { id: 'age', module: 'AgeAndKill' },
        { id: 'age2', module: 'AgeAndKill', enabled: secondEnabled },
      ],
    });
    const modules = modulesOf(FREE_ACCELERATION_MODULE);
    expect(validateEffect(kills(false), undefined, modules).ok).toBe(true);
    const r = validateEffect(kills(true), undefined, modules);
    expect(r.ok ? [] : r.errors).toContainEqual(
      expect.stringContaining('update: at most one AgeAndKill (kills) module is required'),
    );
    const onlyDisabled: EffectDef = {
      ...structuredClone(FREE_PARTICLES_VFX),
      update: [...FREE_PARTICLES_VFX.update, { id: 'age', module: 'AgeAndKill', enabled: false }],
    };
    expect(validateEffect(onlyDisabled, undefined, modules).ok).toBe(true);
  });

  it('the stage-1 acceleration.glsl migrates into the module file; the editor text round-trips', () => {
    const src = accelerationModuleSource(STAGE1_ACCELERATION);
    expect(src).toBe(FREE_ACCELERATION_MODULE);
    expect(SAMPLE_MODULE).toBe(FREE_ACCELERATION_MODULE);
    expect(accelerationOfModuleSource(src)).toBe(STAGE1_ACCELERATION);
    const c = sc.compileVfxModule('acceleration', src);
    expect(c.ok, JSON.stringify(c)).toBe(true);
  });

  it('the host feeds resolution, audio[8] and midi[16] into the module params (as stage 1 did)', () => {
    const e = resolved();
    const audio = Array.from({ length: 8 }, (_, i) => 0.1 * (i + 1));
    const midi = Array.from({ length: 16 }, (_, i) => i / 16);
    writeFreeHostGlobals(e, { width: 640, height: 360, audio, midi });
    const acc = e.update[0]!;
    const v = (name: string) => e.paramValues[acc.slots[name]!];
    expect([v('hostResolution_x'), v('hostResolution_y')]).toEqual([640, 360]);
    const comps = ['x', 'y', 'z', 'w'];
    for (let i = 0; i < 8; i++)
      expect(v(`hostAudio${i >> 2}_${comps[i & 3]}`)).toBeCloseTo(audio[i]!, 6);
    for (let i = 0; i < 16; i++)
      expect(v(`hostMidi${i >> 2}_${comps[i & 3]}`)).toBeCloseTo(midi[i]!, 6);
    // absent sources -> 0 (stage 1 never fed audio)
    writeFreeHostGlobals(e, { width: 1, height: 1 });
    expect(v('hostAudio1_w')).toBe(0);
    expect(v('hostMidi3_w')).toBe(0);
    // the post kernel copies the params into the globals the acceleration code reads
    const post = generateLaneShaders(e).post;
    expect(sc.validateWgsl(post).message).toBeNull();
  });

  it('acceleration code sees the stage-1 globals (deltaTime, audio, midi)', () => {
    const body =
      'vec3 acceleration(vec3 position, vec3 velocity, float time) {\n' +
      '    return -velocity / deltaTime + vec3(audio[1], midi[15], timelineTime);\n}\n';
    const c = sc.compileVfxModule('acceleration', accelerationModuleSource(body));
    expect(c.ok, JSON.stringify(c)).toBe(true);
    const e = resolved(FREE_PARTICLES_VFX, accelerationModuleSource(body));
    expect(sc.validateWgsl(generateLaneShaders(e).post).message).toBeNull();
  });
});
