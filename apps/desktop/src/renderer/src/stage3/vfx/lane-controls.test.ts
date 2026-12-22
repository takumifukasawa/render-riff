import {
  getParam,
  createParamRegistry,
  registerParamSet,
  setParamAliases,
} from '@render-riff/params';
import { createFieldParams } from '@render-riff/field';
import { freeLaneRun } from '../../host/free-particles-source';
import { freeLaneAliases } from './free-lanes';
import {
  addLaneVfxLayer,
  paramSetsVfxLayer,
  laneIdsVfxLayer,
  paramsVfxLayer,
} from '@render-riff/vfx';
import { describe, expect, it } from 'vitest';
import { DEFAULT_MIDI_TARGETS } from '../../midi/targets';
import { MIDI_SLOTS } from '../../midi/mapping';
import { createControlBindings, applyControlSlots } from '@render-riff/params';
import {
  functionErrors,
  laneControlSpecs,
  readLane,
  setLaneThrottle,
  toggleLane,
} from './lane-controls';
import { createAppVfxLayer } from './vfx-layer';

function setup() {
  const layer = createAppVfxLayer();
  addLaneVfxLayer(layer, { id: 'particles', ...freeLaneRun() });
  const free = paramsVfxLayer(layer, 'particles');
  const reg = createParamRegistry();
  for (const s of paramSetsVfxLayer(layer)) registerParamSet(reg, s);
  setParamAliases(reg, freeLaneAliases('particles', freeLaneRun().def));
  const field = createFieldParams();
  registerParamSet(reg, field);
  const specs = laneControlSpecs(laneIdsVfxLayer(layer), 'particles');
  return { layer, free, field, reg, specs };
}

describe('lane controls (HUD) share the MIDI-driven params', () => {
  it('one control per lane + free particles + field; every param resolves', () => {
    const { specs, reg } = setup();
    expect(specs.map((s) => s.id)).toEqual([
      'pointcloud',
      'voxels',
      'trails',
      'pointcloudAvoid',
      'free-particles',
      'field',
    ]);
    for (const s of specs) expect(() => readLane(reg, s)).not.toThrow();
  });

  it('toggle: off -> on (1) -> off (0), remembering the previous value', () => {
    const { specs, reg, layer } = setup();
    const memory = new Map<string, number>();
    const pc = specs[0]!;
    expect(readLane(reg, pc)).toEqual({ throttle: 0, on: false });
    expect(toggleLane(reg, pc, memory).on).toBe(true);
    expect(getParam(paramsVfxLayer(layer, 'pointcloud'), 'throttle')).toBe(1);
    setLaneThrottle(reg, pc, 0.4);
    expect(toggleLane(reg, pc, memory)).toEqual({ throttle: 0, on: false });
    expect(toggleLane(reg, pc, memory)).toEqual({ throttle: 0.4, on: true });
  });

  it('drives the free-particles throttle and the field enable', () => {
    const { specs, reg, free, field } = setup();
    const f = specs.find((s) => s.id === 'free-particles')!;
    setLaneThrottle(reg, f, 0.7);
    expect(getParam(free, 'throttle')).toBe(0.7);
    const fld = specs.find((s) => s.id === 'field')!;
    expect(readLane(reg, fld)).toEqual({ throttle: null, on: true });
    toggleLane(reg, fld, new Map());
    expect(getParam(field, 'enabled')).toBe(false);
    setLaneThrottle(reg, fld, 0.5); // no throttle: ignored
    expect(getParam(field, 'enabled')).toBe(false);
  });

  it('last writer wins between the HUD and a MIDI knob, and the HUD reads the current value', () => {
    const { specs, reg } = setup();
    const pc = specs[0]!;
    const slots = new Float32Array(MIDI_SLOTS);
    const b = createControlBindings(reg, DEFAULT_MIDI_TARGETS, slots);
    setLaneThrottle(reg, pc, 0.3); // HUD slider
    expect(readLane(reg, pc).throttle).toBe(0.3);
    slots[0] = 0.9; // knob moves
    applyControlSlots(b, slots);
    expect(readLane(reg, pc).throttle).toBeCloseTo(0.9);
    setLaneThrottle(reg, pc, 0.1); // HUD again; the knob stays until it moves
    applyControlSlots(b, slots);
    expect(readLane(reg, pc).throttle).toBeCloseTo(0.1);
  });

  it('function errors list every function with diagnostics, not only the open one', () => {
    const { specs } = setup();
    // G2a-2: a VFX lane has no function of its own (its module files are functions)
    expect(
      specs.filter((s) => s.id !== 'free-particles' && s.id !== 'field').map((s) => s.functionId),
    ).not.toContain(expect.any(String));
    const ids = specs.flatMap((s) => (s.functionId === null ? [] : [s.functionId]));
    const diag: Record<string, { message: string }[]> = {
      'free-particles.acceleration': [{ message: 'oops' }, { message: 'again' }],
      'field.fieldUpdate': [{ message: 'bad field' }],
    };
    const errs = functionErrors(ids, (id) => diag[id] ?? []);
    expect([...errs.keys()]).toEqual(['free-particles.acceleration', 'field.fieldUpdate']);
    expect(errs.get('free-particles.acceleration')).toEqual({
      functionId: 'free-particles.acceleration',
      count: 2,
      first: 'oops',
    });
  });
});
