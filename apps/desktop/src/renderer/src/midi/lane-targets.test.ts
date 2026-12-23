// G-R2 (review-G-spec #3, plan f4-node-graph G1d): the MIDI targets the editor shows follow the
// running lanes the same way the output binds them.
import { describe, expect, it } from 'vitest';
import { DEFAULT_MIDI_TARGETS } from './targets';
import { midiTargetsForLanes, shownMidiTargets } from './lane-targets';

describe('shownMidiTargets', () => {
  it('no stage-3 lanes known: the defaults', () => {
    expect(shownMidiTargets(DEFAULT_MIDI_TARGETS, null)).toBe(DEFAULT_MIDI_TARGETS);
  });

  it('a lane entity running an old effect id takes its targets (entity id != effect name)', () => {
    const lanes = [
      { id: 'sparks', effect: 'pointcloud' },
      { id: 'voxels', effect: 'voxels' },
    ];
    const t = shownMidiTargets(DEFAULT_MIDI_TARGETS, lanes);
    expect(t[0]).toBe('vfx.sparks.throttle');
    expect(t[3]).toBe('vfx.voxels.throttle');
    // not a vfx target: unchanged
    expect(t[1]).toBe(DEFAULT_MIDI_TARGETS[1]);
    // the free particles' target keeps its id: the output resolves it to their first entity
    const free = [...lanes, { id: 'particles', effect: 'freeParticles' }];
    expect(shownMidiTargets(DEFAULT_MIDI_TARGETS, free)[6]).toBe('vfx.free-particles.throttle');
    // ... and `vfx.<entity id>.*` of any free-particles entity is a lane's
    expect(midiTargetsForLanes(['vfx.particles.throttle', 'vfx.gone.throttle'], free)).toEqual({
      targets: ['vfx.particles.throttle', 'vfx.gone.throttle'],
      warnings: [expect.stringContaining('vfx.gone.throttle')],
    });
    // the same as the output binds
    expect(t).toEqual(midiTargetsForLanes(DEFAULT_MIDI_TARGETS, lanes).targets);
  });
});

describe("VM1: a project's own assignment", () => {
  const lanes = [
    { id: 'sparks', effect: 'voxels' },
    { id: 'particles', effect: 'freeParticles' },
    { id: 'e-dust', effect: 'freeParticles' },
  ];
  it('names one entity: it never follows to another one that runs the effect', () => {
    const targets = ['vfx.voxels.throttle', 'vfx.voxels.throttle', 'vfx.e-dust.throttle', 'a.b'];
    const custom = [false, true, true, true];
    expect(midiTargetsForLanes(targets, lanes, custom)).toEqual({
      targets: ['vfx.sparks.throttle', null, 'vfx.e-dust.throttle', 'a.b'],
      warnings: [expect.stringContaining('no entity "voxels" runs a VFX lane')],
    });
    // the editor still shows what is assigned
    expect(shownMidiTargets(targets, lanes, custom)).toEqual([
      'vfx.sparks.throttle',
      'vfx.voxels.throttle',
      'vfx.e-dust.throttle',
      'a.b',
    ]);
  });
});
