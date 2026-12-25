// VM1: the service's own MIDI targets (panic, triggers) change while the app runs.
import { describe, expect, it } from 'vitest';
import {
  applyControlSlots,
  createControlBindings,
  createParamRegistry,
  createParamSet,
  defineParams,
  getParam,
  registerParamSet,
} from '@render-riff/params';
import { createParticlesResetTrigger, pollParticlesResetTrigger } from '../particles-reset';
import { resetServiceSlots, retargetServiceSlots, serviceMidiTargets } from './midi-targets';

function setup(targets: (string | null)[], slots: number[]) {
  const registry = createParamRegistry();
  const reset = createParticlesResetTrigger();
  const panic = createParamSet(
    defineParams('panic', [
      { id: 'mode', label: 'm', type: 'enum', default: 'off', options: ['off', 'on'], midi: true },
    ] as const),
  );
  registerParamSet(registry, reset.set);
  registerParamSet(registry, panic);
  const live = Float32Array.from(slots);
  const b = createControlBindings(registry, targets, live);
  return {
    panic: () => getParam(panic, 'mode'),
    retarget: (next: (string | null)[]) => {
      if (retargetServiceSlots(b, next, live)) pollParticlesResetTrigger(reset);
    },
    /** The MIDI module off: every slot at 0. */
    off: () => {
      live.fill(0);
      resetServiceSlots(b, live);
      return pollParticlesResetTrigger(reset);
    },
    /** Move a slot: did the reset fire? */
    move: (i: number, v: number) => {
      live[i] = v;
      applyControlSlots(b, live);
      return pollParticlesResetTrigger(reset);
    },
  };
}

it('serviceMidiTargets: only the ids the service binds', () => {
  expect(
    serviceMidiTargets(['panic.mode', 'vfx.a.throttle', null, 'camera.fitMode', 'play.stop']),
  ).toEqual(['panic.mode', null, null, null, 'play.stop']);
});

describe('retargetServiceSlots', () => {
  it('a trigger put on a slot that is high does not fire, nor while it wobbles there', () => {
    const t = setup([null, null], [0.9, 0]);
    t.retarget(['particles.reset', null]);
    expect(t.move(1, 0.3)).toBe(false); // another slot moves
    expect(t.move(0, 0.95)).toBe(false);
    expect(t.move(0, 0.1)).toBe(false);
    expect(t.move(0, 0.9)).toBe(true); // down and up: a press
  });

  it('a trigger taken off a high slot is released: the next press on its new slot fires', () => {
    const t = setup(['particles.reset', null], [0, 0]);
    expect(t.move(0, 1)).toBe(true);
    t.retarget([null, 'particles.reset']);
    expect(t.move(0, 0)).toBe(false);
    expect(t.move(1, 1)).toBe(true);
  });

  it('panic keeps its mode until the slot moves', () => {
    const t = setup([null, null], [1, 0]);
    t.retarget(['panic.mode', null]);
    expect(t.panic()).toBe('off');
    t.move(0, 0.99);
    expect(t.panic()).toBe('on');
    t.retarget([null, null]);
    expect(t.panic()).toBe('on');
  });
});

it('CF1: resetServiceSlots: panic stays, a trigger that was held fires on its next press', () => {
  const t = setup(['panic.mode', 'particles.reset', null], [0, 0, 0]);
  t.move(0, 1);
  expect(t.move(1, 1)).toBe(true);
  expect(t.off()).toBe(false);
  expect(t.panic()).toBe('on');
  expect(t.move(2, 0.5)).toBe(false); // a slot on nothing moves: the others are not written
  expect(t.panic()).toBe('on');
  expect(t.move(1, 1)).toBe(true);
});
