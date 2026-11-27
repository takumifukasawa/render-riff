import { createPanic } from '../host/panic';
import {
  getParam,
  createParamRegistry,
  registerParamSet,
  createControlBindings,
  checkControlBindings,
  applyControlSlots,
} from '@render-riff/params';
import { describe, expect, it } from 'vitest';
import { createBackgroundParams } from '../stage3/background/params';
import { createAppVfxLayer, appLaneConfig } from '../stage3/vfx/vfx-layer';
import { bindCameraParams } from '../stage3/camera/camera-params';
import { createCameraRig } from '../stage3/camera/camera-rig';
import { createFieldParams } from '@render-riff/field';
import { createFreeParticlesPass, paramSetsVfxLayer, paramsVfxLayer } from '@render-riff/vfx';
import { MIDI_SLOTS } from './mapping';
import { DEFAULT_MIDI_TARGETS, parseMidiTargets } from './targets';

describe('MIDI slot -> param targets', () => {
  it('defaults: slots 0..2 as before, then every other lane throttle, field, camera fit', () => {
    expect(DEFAULT_MIDI_TARGETS).toHaveLength(MIDI_SLOTS);
    expect(DEFAULT_MIDI_TARGETS.slice(0, 3)).toEqual([
      'vfx.pointcloud.throttle',
      'background.frontFill',
      'background.backFill',
    ]);
    expect(DEFAULT_MIDI_TARGETS.slice(3, 11)).toEqual([
      'vfx.voxels.throttle',
      'vfx.trails.throttle',
      'vfx.pointcloudAvoid.throttle',
      'vfx.free-particles.throttle',
      'field.enabled',
      'camera.cropOffset',
      'camera.fitMode',
      'camera.orientationMode',
    ]);
    // T410: slot 11 = the panic action (off / bypass / blackout in thirds); 12..15 unbound
    expect(DEFAULT_MIDI_TARGETS[11]).toBe('panic.mode');
    expect(DEFAULT_MIDI_TARGETS.slice(12).every((t) => t === null)).toBe(true);
    // every lane (config lanes + free-particles) has its Throttle on a slot
    for (const id of [...appLaneConfig().lanes.map((l) => l.effect), 'free-particles'])
      expect(DEFAULT_MIDI_TARGETS, id).toContain(`vfx.${id}.throttle`);
    expect(() => parseMidiTargets({ version: 1, slots: [] })).toThrow(/targets.config.json/);
  });

  it('every default target resolves to a MIDI-bindable param of the stage-3 view', () => {
    const reg = createParamRegistry();
    const bg = createBackgroundParams();
    registerParamSet(reg, bg);
    const layer = createAppVfxLayer({ compile: null });
    for (const s of paramSetsVfxLayer(layer)) registerParamSet(reg, s);
    registerParamSet(reg, createFreeParticlesPass({ source: () => null }).params);
    registerParamSet(reg, createFieldParams());
    registerParamSet(reg, bindCameraParams(createCameraRig()).params);
    registerParamSet(reg, createPanic().set); // slot 11 (T410): the host's panic action
    const slots = new Float32Array(MIDI_SLOTS);
    const b = createControlBindings(reg, DEFAULT_MIDI_TARGETS, slots);
    expect(checkControlBindings(b)).toEqual([]);
    // a different knob first: nothing bound changes (fills stay 1, throttle 0)
    slots[5] = 0.3;
    applyControlSlots(b, slots);
    expect(getParam(bg, 'frontFill')).toBe(1);
    expect(getParam(paramsVfxLayer(layer, 'pointcloud'), 'throttle')).toBe(0);
    slots[0] = 1;
    slots[2] = 0.5;
    applyControlSlots(b, slots);
    expect(getParam(paramsVfxLayer(layer, 'pointcloud'), 'throttle')).toBe(1);
    expect(getParam(bg, 'backFill')).toBe(0.5);
    expect(getParam(bg, 'frontFill')).toBe(1);
  });
});
