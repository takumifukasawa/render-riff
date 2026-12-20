import { describe, expect, it } from 'vitest';
import {
  applyControlSlots,
  checkControlBindings,
  createControlBindings,
  createParamRegistry,
  registerParamSet,
} from '@render-riff/params';
import { createSceneRestartTrigger, pollSceneRestartTrigger } from './scene-restart';

describe('scene.restart MIDI trigger (C403)', () => {
  it('fires once per off -> on edge of its slot, not while held or moving above the middle', () => {
    const t = createSceneRestartTrigger();
    const reg = createParamRegistry();
    registerParamSet(reg, t.set);
    const targets = [null, 'scene.restart'];
    const slots = new Float32Array(2);
    const b = createControlBindings(reg, targets, slots);
    expect(checkControlBindings(b)).toEqual([]);
    const fires: boolean[] = [];
    for (const v of [0, 0.2, 0.6, 0.9, 1, 0.4, 0, 1, 0.7]) {
      slots[1] = v;
      applyControlSlots(b, slots);
      fires.push(pollSceneRestartTrigger(t));
    }
    expect(fires).toEqual([false, false, true, false, false, false, false, true, false]);
  });
});
