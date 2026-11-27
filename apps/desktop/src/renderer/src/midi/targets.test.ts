import { createPanic } from '../host/panic';
import { ControlBindings, ParamRegistry } from '@render-riff/params';
import { describe, expect, it } from 'vitest';
import { createBackgroundParams } from '../stage3/background/params';
import { createAppVfxLayer, appLaneConfig } from '../stage3/vfx/vfx-layer';
import { bindCameraParams } from '../stage3/camera/camera-params';
import { CameraRig } from '../stage3/camera/camera-rig';
import { createFieldParams } from '@render-riff/field';
import { FreeParticlesPass } from '@render-riff/vfx';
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
    const reg = new ParamRegistry();
    const bg = createBackgroundParams();
    reg.register(bg);
    const layer = createAppVfxLayer({ compile: null });
    for (const s of layer.paramSets()) reg.register(s);
    reg.register(new FreeParticlesPass({ source: () => null }).params);
    reg.register(createFieldParams());
    reg.register(bindCameraParams(new CameraRig()).params);
    reg.register(createPanic().set); // slot 11 (T410): the host's panic action
    const slots = new Float32Array(MIDI_SLOTS);
    const b = new ControlBindings(reg, DEFAULT_MIDI_TARGETS, slots);
    expect(b.check()).toEqual([]);
    // a different knob first: nothing bound changes (fills stay 1, throttle 0)
    slots[5] = 0.3;
    b.apply(slots);
    expect(bg.get('frontFill')).toBe(1);
    expect(layer.params('pointcloud').get('throttle')).toBe(0);
    slots[0] = 1;
    slots[2] = 0.5;
    b.apply(slots);
    expect(layer.params('pointcloud').get('throttle')).toBe(1);
    expect(bg.get('backFill')).toBe(0.5);
    expect(bg.get('frontFill')).toBe(1);
  });
});
