import { describe, expect, it } from 'vitest';
import {
  applyControlSlots,
  checkControlBindings,
  createControlBindings,
  createParamRegistry,
  registerParamSet,
} from '@render-riff/params';
import { createCameraTriggers, pollCameraTriggers } from './camera-triggers';

describe('camera.switch.next / .previous MIDI triggers (RV04)', () => {
  it('each fires once per off -> on edge of its slot', () => {
    const t = createCameraTriggers();
    const reg = createParamRegistry();
    registerParamSet(reg, t.set);
    const slots = new Float32Array(2);
    const b = createControlBindings(reg, ['camera.switch.next', 'camera.switch.previous'], slots);
    expect(checkControlBindings(b)).toEqual([]);
    const fired: string[][] = [];
    for (const v of [
      [0, 0],
      [1, 0],
      [1, 0],
      [0, 1],
      [0.4, 1],
      [1, 0],
    ]) {
      v.forEach((x, i) => (slots[i] = x));
      applyControlSlots(b, slots);
      fired.push(pollCameraTriggers(t));
    }
    expect(fired).toEqual([[], ['next'], [], ['previous'], [], ['next']]);
  });
});
