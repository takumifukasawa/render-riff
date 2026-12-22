// FU1: the rules that let `freeParticles` run as ordinary lanes: burst ignored, host params hidden
// and written per lane, the old render stack read as OutputFreePoint, the old look param ids.
import { describe, expect, it } from 'vitest';
import { loadShaderCompiler } from '@render-riff/shader-compiler-wasm';
import { getParam, setParamAny } from '@render-riff/params';
import type { CustomModuleInput } from './custom-module';
import { checkEffectDoc, effectParamIds, serializeEffectFile } from './effect-api';
import { parseEffectFile } from './effect-file';
import {
  FREE_ACCELERATION_MODULE,
  FREE_ACCELERATION_MODULE_FILE,
  FREE_PARTICLES_VFX,
  freeLookParamId,
} from './effects/free-particles';
import { POINT_CLOUD } from './effects/point-cloud';
import { filterLaneOverrides } from './lane-overrides';
import { applyLaneParam, laneParamSchema } from './lane-params';
import {
  burstLaneController,
  createLaneController,
  frameLaneController,
  setThrottleLaneController,
} from './lanes';
import { resolveEffect, type EffectDef, type EffectModule } from './schema';
import {
  addLaneVfxLayer,
  burstVfxLayer,
  createVfxLayer,
  paramsVfxLayer,
  rebuildLaneVfxLayer,
  setLaneHostParamsVfxLayer,
  setLaneOverridesVfxLayer,
  type VfxLayer,
} from './vfx-layer';

const sc = loadShaderCompiler();
const moduleInput = (id: string, source = FREE_ACCELERATION_MODULE): CustomModuleInput => ({
  path: FREE_ACCELERATION_MODULE_FILE,
  source,
  compiled: sc.compileVfxModule(id, source),
});
const modules = new Map([['acceleration', moduleInput('acceleration')]]);
const HOST = /host(Resolution|Audio\d|Midi\d)/;

describe('burst on a freeParticles lane', () => {
  const lane = (id: string) =>
    createLaneController(0, resolveEffect({ ...FREE_PARTICLES_VFX, id }, modules), 'e1');

  it('neither wakes the lane nor spawns', () => {
    const c = lane('freeParticles');
    burstLaneController(c, 100);
    expect(frameLaneController(c, 1 / 60, false)).toEqual({ run: false, spawnRequest: 0 });
    // no burst is left over for the lane's next wake either
    expect(c.burst).toBe(0);
    setThrottleLaneController(c, 1);
    expect(frameLaneController(c, 1 / 60, false)).toEqual({ run: true, spawnRequest: 1_000_000 });
  });

  it('a copy under another id still wakes', () => {
    const c = lane('mine');
    burstLaneController(c, 100);
    expect(frameLaneController(c, 1 / 60, false).run).toBe(true);
  });
});

describe('host params of the free module', () => {
  const effect = resolveEffect(FREE_PARTICLES_VFX, modules);

  it('are not in laneParamSchema (nor in effectParamIds)', () => {
    const ids = laneParamSchema(effect, 'e1').params.map((p) => p.id);
    expect(ids).toContain('throttle');
    expect(ids).toContain('out.slowR');
    expect(ids.filter((i) => HOST.test(i))).toEqual([]);
    expect(effectParamIds(FREE_PARTICLES_VFX, modules)).toEqual(ids);
    expect(applyLaneParam(effect, 'acceleration.hostMidi0_x', 1)).toBe(false);
  });

  it('a param the user adds to the module file stays public', () => {
    const source = FREE_ACCELERATION_MODULE.replace(
      '"params": {',
      '"params": {\n    "gain": {"type": "float", "default": 1, "min": 0, "max": 2, "doc": "Gain."},',
    ).replace(
      'float deltaTime, vec2 hostResolution',
      'float deltaTime, float gain, vec2 hostResolution',
    );
    const m = moduleInput('acceleration', source);
    expect(m.compiled.ok, JSON.stringify(m.compiled.diagnostics)).toBe(true);
    const e = resolveEffect(FREE_PARTICLES_VFX, new Map([['acceleration', m]]));
    const ids = laneParamSchema(e, 'e1').params.map((p) => p.id);
    expect(ids.filter((i) => i.startsWith('acceleration.'))).toEqual(['acceleration.gain']);
  });

  it('an entity override of one is dropped with a reason', () => {
    const r = filterLaneOverrides(effect, {
      params: { acceleration: { hostResolution_x: 3 }, out: { slowR: 1 } },
    });
    expect([...r.applied]).toEqual([['out.slowR', 1]]);
    expect(r.dropped).toEqual([
      {
        id: 'acceleration.hostResolution_x',
        value: 3,
        reason: expect.stringContaining('written by the host'),
      },
    ]);
  });

  it('an effect file that names them is still accepted', () => {
    const doc = structuredClone(FREE_PARTICLES_VFX) as EffectDef & { update: EffectModule[] };
    doc.update[0]!.params = { hostResolution_x: 3 };
    expect(checkEffectDoc('freeParticles', doc, modules)).toMatchObject({ ok: true });
  });

  const value = (layer: VfxLayer, id: string, name: string) => {
    const e = layer.lanes.find((l) => l.ctl.id === id)!.ctl.effect;
    return e.paramValues[e.update.find((m) => m.id === 'acceleration')!.slots[name]!];
  };

  it('setLaneHostParamsVfxLayer writes one lane; a rebuild and new overrides keep the values', async () => {
    const layer = createVfxLayer({ instances: [] });
    for (const id of ['a', 'b']) addLaneVfxLayer(layer, { id, def: FREE_PARTICLES_VFX, modules });
    const midi = Array.from({ length: 16 }, (_, i) => i / 16);
    setLaneHostParamsVfxLayer(layer, 'a', { width: 640, height: 360, midi });
    midi.fill(0); // the values are copied
    const shown = () => ['hostResolution_x', 'hostMidi3_w'].map((n) => value(layer, 'a', n));
    expect(shown()).toEqual([640, 15 / 16]);
    expect(value(layer, 'b', 'hostResolution_x')).toBe(0);

    const def = structuredClone(FREE_PARTICLES_VFX) as EffectDef & { render: EffectModule[] };
    def.render[0]!.params = { slowR: 2 };
    expect(await rebuildLaneVfxLayer(layer, 'a', def)).toMatchObject({ status: 'applied' });
    expect(getParam(paramsVfxLayer(layer, 'a'), 'out.slowR')).toBe(2);
    expect(shown()).toEqual([640, 15 / 16]);

    setLaneOverridesVfxLayer(layer, 'a', { params: { out: { opacity: 1 } } });
    setParamAny(paramsVfxLayer(layer, 'a'), 'throttle', 1);
    expect(shown()).toEqual([640, 15 / 16]);
    expect(burstVfxLayer(layer, 'a', 5)).toBe(true); // the lane exists; the request does nothing
  });

  it('is nothing for an effect without the module; an unknown lane throws', () => {
    const layer = createVfxLayer({ instances: [{ id: 'p', def: POINT_CLOUD }] });
    const before = [...layer.lanes[0]!.ctl.effect.paramValues];
    setLaneHostParamsVfxLayer(layer, 'p', { width: 1, height: 1 });
    expect([...layer.lanes[0]!.ctl.effect.paramValues]).toEqual(before);
    expect(() => setLaneHostParamsVfxLayer(layer, 'x', { width: 1, height: 1 })).toThrow(/"x"/);
  });
});

describe('a freeParticles file with the formerly shipped render stack', () => {
  const old = (render: unknown, id = 'freeParticles') => ({ ...FREE_PARTICLES_VFX, id, render });
  const renderOf = (doc: { id: string }): unknown => {
    const r = parseEffectFile(`${doc.id}.vfx.json`, JSON.stringify(doc), undefined, modules);
    if (!r.ok) throw new Error(r.errors.join('\n'));
    return r.def.render;
  };
  const point = { id: 'out', module: 'OutputPoint' };
  const free = [{ id: 'out', module: 'OutputFreePoint' }];

  it.each([[point], [{ ...point, enabled: true }], [{ ...point, params: {} }]])(
    'reads %j as OutputFreePoint',
    (entry) => {
      expect(renderOf(old([entry]))).toEqual(free);
    },
  );

  it('leaves anything else alone', () => {
    const emissive = { ...point, params: { emissive: 2 } };
    expect(renderOf(old([emissive]))).toEqual([emissive]);
    expect(renderOf(old([{ ...point, id: 'dots' }]))).toEqual([{ ...point, id: 'dots' }]);
    expect(renderOf(old([point], 'mine'))).toEqual([point]);
    const quad = [{ id: 'out', module: 'OutputQuad' }];
    expect(renderOf(old(quad))).toEqual(quad);
    // still an error, about the stack the file has
    const two = JSON.stringify(old([point, { ...point, id: 'out2' }]));
    expect(parseEffectFile('freeParticles.vfx.json', two, undefined, modules).ok).toBe(false);
  });

  it('checkEffectDoc (vfx.get / apply, the VFX panel) runs the new one and keeps the text', () => {
    const doc = old([point]);
    const r = checkEffectDoc('freeParticles', doc, modules);
    if (!r.ok) throw new Error(r.errors.join('\n'));
    expect(r.def.render).toEqual(free);
    expect(r.text).toBe(serializeEffectFile(doc));
    expect(doc.render).toEqual([point]);
  });
});

describe('freeLookParamId', () => {
  const def: EffectDef = {
    ...FREE_PARTICLES_VFX,
    render: [{ id: 'dots', module: 'OutputFreePoint' }],
  };

  it('points the old look ids at the render module of the first entity', () => {
    expect(freeLookParamId('vfx.free-particles.pointSize', 'f1', def)).toBe(
      'vfx.f1.dots.pointSize',
    );
    expect(freeLookParamId('vfx.free-particles.opacity', 'f1', def)).toBe('vfx.f1.dots.opacity');
  });

  it('null without an entity or an OutputFreePoint; any other id is returned as it is', () => {
    const quad: EffectDef = { ...def, render: [{ id: 'out', module: 'OutputQuad' }] };
    expect(freeLookParamId('vfx.free-particles.opacity', 'f1', quad)).toBeNull();
    expect(freeLookParamId('vfx.free-particles.opacity', null, def)).toBeNull();
    for (const id of ['vfx.free-particles.throttle', 'vfx.free-particles.world.x', 'vfx.a.opacity'])
      expect(freeLookParamId(id, 'f1', quad)).toBe(id);
  });
});
