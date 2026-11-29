import { describe, expect, it } from 'vitest';
import {
  applyControlSlots,
  checkControlBindings,
  createControlBindings,
  createParamRegistry,
  registerParamSet,
} from '@render-riff/params';
import { createParticlesResetTrigger, pollParticlesResetTrigger } from './particles-reset';

describe('particles.reset MIDI trigger (R416)', () => {
  it('fires once per off -> on edge of its slot, not while held or moving above the middle', () => {
    const t = createParticlesResetTrigger();
    const reg = createParamRegistry();
    registerParamSet(reg, t.set);
    const targets = [null, 'particles.reset'];
    const slots = new Float32Array(2);
    const b = createControlBindings(reg, targets, slots);
    expect(checkControlBindings(b)).toEqual([]);
    const fires: boolean[] = [];
    for (const v of [0, 0.2, 0.6, 0.9, 1, 0.4, 0, 1, 0.7]) {
      slots[1] = v;
      applyControlSlots(b, slots);
      fires.push(pollParticlesResetTrigger(t));
    }
    expect(fires).toEqual([false, false, true, false, false, false, false, true, false]);
  });
});
