import { ControlBindings, ParamRegistry } from '@render-riff/params';
import { describe, expect, it } from 'vitest';
import { createBackgroundParams } from '../stage3/background/params';
import { createAppVfxLayer } from '../stage3/vfx/vfx-layer';
import { MIDI_SLOTS } from './mapping';
import { DEFAULT_MIDI_TARGETS, parseMidiTargets } from './targets';

describe('MIDI slot -> param targets', () => {
  it('defaults: slot 0 = lane 0 throttle, slots 1 / 2 = background fills, rest unbound', () => {
    expect(DEFAULT_MIDI_TARGETS).toHaveLength(MIDI_SLOTS);
    expect(DEFAULT_MIDI_TARGETS.slice(0, 3)).toEqual([
      'vfx.pointcloud.throttle',
      'background.frontFill',
      'background.backFill',
    ]);
    expect(DEFAULT_MIDI_TARGETS.slice(3).every((t) => t === null)).toBe(true);
    expect(() => parseMidiTargets({ version: 1, slots: [] })).toThrow(/targets.config.json/);
  });

  it('every default target resolves to a MIDI-bindable param of the stage-3 view', () => {
    const reg = new ParamRegistry();
    const bg = createBackgroundParams();
    reg.register(bg);
    const layer = createAppVfxLayer({ compile: null });
    for (const s of layer.paramSets()) reg.register(s);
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
