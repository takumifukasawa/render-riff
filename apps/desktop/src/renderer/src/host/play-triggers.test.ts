import { describe, expect, it } from 'vitest';
import {
  applyControlSlots,
  checkControlBindings,
  createControlBindings,
  createParamRegistry,
  registerParamSet,
} from '@render-riff/params';
import { createPlayTriggers, pollPlayTriggers } from './play-triggers';

describe('play.* MIDI triggers (P404)', () => {
  it('each fires once per off -> on edge of its slot', () => {
    const t = createPlayTriggers();
    const reg = createParamRegistry();
    registerParamSet(reg, t.set);
    const targets = ['play.toggle', 'play.standalone', 'play.stop'];
    const slots = new Float32Array(3);
    const b = createControlBindings(reg, targets, slots);
    expect(checkControlBindings(b)).toEqual([]);
    const fired: string[][] = [];
    for (const v of [
      [0, 0, 0],
      [1, 0, 0],
      [1, 0, 0],
      [0, 1, 0],
      [0, 1, 1],
      [1, 0, 0.4],
    ]) {
      v.forEach((x, i) => (slots[i] = x));
      applyControlSlots(b, slots);
      fired.push(pollPlayTriggers(t));
    }
    expect(fired).toEqual([[], ['toggle'], [], ['standalone'], ['stop'], ['toggle']]);
  });
});
