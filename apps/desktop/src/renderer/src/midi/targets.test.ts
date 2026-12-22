import { createPanic } from '../host/panic';
import { createParticlesResetTrigger } from '../host/particles-reset';
import { createSceneRestartTrigger } from '../host/scene-restart';
import { createPlayTriggers } from '../host/play-triggers';
import { createCameraTriggers } from '../host/camera-triggers';
import {
  getParam,
  createParamRegistry,
  registerParamSet,
  setParamAliases,
  createControlBindings,
  checkControlBindings,
  applyControlSlots,
  listParams,
} from '@render-riff/params';
import { describe, expect, it } from 'vitest';
import { createBackgroundParams } from '../stage3/background/params';
import { createAppVfxLayer, editorLaneEffects } from '../stage3/vfx/vfx-layer';
import { bindCameraParams } from '../stage3/camera/camera-params';
import { createCameraRig } from '../stage3/camera/camera-rig';
import { createFieldParams } from '@render-riff/field';
import { freeLaneRun } from '../host/free-particles-source';
import { freeLaneAliases } from '../stage3/vfx/free-lanes';
import { addLaneVfxLayer, paramSetsVfxLayer, paramsVfxLayer } from '@render-riff/vfx';
import { MIDI_SLOTS } from './mapping';
import { createPostParams } from '../host/post-params';
import { DEFAULT_MIDI_TARGETS, MIDI_BINDABLE_TARGETS, parseMidiTargets } from './targets';

describe('MIDI-bindable params (R404 post, R416 particles.reset, C403 scene.restart)', () => {
  it('lists every midi post param, particles.reset and scene.restart, bound to no slot by default', () => {
    const post = createPostParams();
    const midiIds = listParams(post.registry)
      .filter((p) => p.decl.midi === true)
      .map((p) => p.id);
    const reset = createParamRegistry();
    registerParamSet(reset, createParticlesResetTrigger().set);
    registerParamSet(reset, createSceneRestartTrigger().set);
    registerParamSet(reset, createPlayTriggers().set); // P404
    registerParamSet(reset, createCameraTriggers().set); // RV04
    const resetIds = listParams(reset)
      .filter((p) => p.decl.midi === true)
      .map((p) => p.id);
    expect(resetIds).toEqual([
      'particles.reset',
      'scene.restart',
      'play.toggle',
      'play.standalone',
      'play.stop',
      'camera.switch.next',
      'camera.switch.previous',
    ]);
    expect([...MIDI_BINDABLE_TARGETS].sort()).toEqual([...midiIds, ...resetIds].sort());
    expect(MIDI_BINDABLE_TARGETS).toContain('grade.user0');
    expect(MIDI_BINDABLE_TARGETS).toContain('fullpass.p7');
    for (const id of MIDI_BINDABLE_TARGETS) expect(DEFAULT_MIDI_TARGETS, id).not.toContain(id);
  });

  it('a listed id put on a slot drives the param', () => {
    const post = createPostParams();
    const slots = new Float32Array(MIDI_SLOTS);
    const targets = DEFAULT_MIDI_TARGETS.map(() => null as string | null);
    targets[12] = 'grade.user0';
    targets[13] = 'bloom.intensity';
    const b = createControlBindings(post.registry, targets, slots);
    expect(checkControlBindings(b)).toEqual([]);
    slots[12] = 0.5;
    slots[13] = 0.5;
    applyControlSlots(b, slots);
    expect(post.values()['grade.user0']).toBeCloseTo(0.5);
    expect(post.values()['bloom.intensity']).toBeCloseTo(5);
  });
});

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
    for (const id of [...editorLaneEffects().lanes.map((l) => l.effect), 'free-particles'])
      expect(DEFAULT_MIDI_TARGETS, id).toContain(`vfx.${id}.throttle`);
    expect(() => parseMidiTargets({ version: 1, slots: [] })).toThrow(/targets.config.json/);
  });

  it('every default target resolves to a MIDI-bindable param of the stage-3 view', () => {
    const reg = createParamRegistry();
    const bg = createBackgroundParams();
    registerParamSet(reg, bg);
    const layer = createAppVfxLayer();
    // FU3: the default scene's free-particles entity
    addLaneVfxLayer(layer, { id: 'particles', ...freeLaneRun() });
    for (const s of paramSetsVfxLayer(layer)) registerParamSet(reg, s);
    setParamAliases(reg, freeLaneAliases('particles', freeLaneRun().def));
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
