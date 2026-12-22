import { describe, expect, it } from 'vitest';
import {
  applyControlSlots,
  createControlBindings,
  createParamRegistry,
  createParamSet,
  defineParams,
  getParam,
  heldParam,
  holdParam,
  liveParamValue,
  overrideWrites,
  registerParamSet,
  releaseParam,
  setParamAny,
  setParamNormalized,
  subscribeParams,
  writeHeldParam,
} from './index';

const schema = defineParams('fx', [
  { id: 'gain', label: 'gain', type: 'float', default: 0.5, min: 0, max: 2, midi: true },
  { id: 'count', label: 'count', type: 'int', default: 3, min: 0, max: 10 },
  { id: 'mode', label: 'mode', type: 'enum', default: 'a', options: ['a', 'b'] },
  { id: 'tint', label: 'tint', type: 'color', default: [1, 1, 1] },
]);

describe('param holds (TL18: the timeline write port)', () => {
  it('a hold remembers the current value as base; held writes change the shown value', () => {
    const p = createParamSet(schema);
    setParamAny(p, 'gain', 0.8);
    const h = holdParam(p, 'gain');
    expect(h.base).toBe(0.8);
    expect(writeHeldParam(p, 'gain', 1.5)).toBeNull();
    expect(getParam(p, 'gain')).toBe(1.5);
    expect(liveParamValue(p, 'gain')).toBe(0.8);
  });

  it('a live write while held updates the base, not the shown value; release shows the base', () => {
    const p = createParamSet(schema);
    holdParam(p, 'gain');
    writeHeldParam(p, 'gain', 1.5);
    setParamAny(p, 'gain', 0.25);
    expect(getParam(p, 'gain')).toBe(1.5);
    expect(heldParam(p, 'gain')!.base).toBe(0.25);
    expect(heldParam(p, 'gain')!.liveWrites).toBe(1);
    expect(heldParam(p, 'gain')!.midiWrites).toBe(0);
    releaseParam(p, 'gain');
    expect(heldParam(p, 'gain')).toBeUndefined();
    expect(getParam(p, 'gain')).toBe(0.25);
  });

  it('a held write is checked against the declaration (clamped; wrong type = error, nothing written)', () => {
    const p = createParamSet(schema);
    holdParam(p, 'gain');
    holdParam(p, 'count');
    holdParam(p, 'mode');
    writeHeldParam(p, 'gain', 5);
    expect(getParam(p, 'gain')).toBe(2);
    writeHeldParam(p, 'count', 4.6);
    expect(getParam(p, 'count')).toBe(5);
    expect(writeHeldParam(p, 'mode', 3)).toMatch(/expected one of/);
    expect(getParam(p, 'mode')).toBe('a');
    expect(writeHeldParam(p, 'mode', 'b')).toBeNull();
    expect(getParam(p, 'mode')).toBe('b');
  });

  it('listeners hear a held write and the release, not a live write hidden by the hold', () => {
    const p = createParamSet(schema);
    const seen: unknown[] = [];
    subscribeParams(p, (c) => seen.push(c.value));
    holdParam(p, 'gain');
    writeHeldParam(p, 'gain', 1);
    writeHeldParam(p, 'gain', 1); // unchanged: no event
    setParamAny(p, 'gain', 0.1); // hidden
    releaseParam(p, 'gain');
    expect(seen).toEqual([1, 0.1]);
  });

  it('a MIDI move while held counts as a MIDI write (the hook for liveOverride)', () => {
    const p = createParamSet(schema);
    const r = createParamRegistry();
    registerParamSet(r, p);
    const b = createControlBindings(r, ['fx.gain'], [0]);
    holdParam(p, 'gain');
    writeHeldParam(p, 'gain', 1.5);
    applyControlSlots(b, [0.5]);
    const h = heldParam(p, 'gain')!;
    expect(h.base).toBe(1);
    expect(h.midiWrites).toBe(1);
    expect(h.liveWrites).toBe(1);
    expect(getParam(p, 'gain')).toBe(1.5);
  });

  it('tuple params: held writes and a hold that is taken twice keeps the first base', () => {
    const p = createParamSet(schema);
    holdParam(p, 'tint');
    writeHeldParam(p, 'tint', [0.5, 0.25, 0]);
    expect(holdParam(p, 'tint').base).toEqual([1, 1, 1]);
    expect(getParam(p, 'tint')).toEqual([0.5, 0.25, 0]);
    releaseParam(p, 'tint');
    expect(getParam(p, 'tint')).toEqual([1, 1, 1]);
  });

  it("a 'remote' write (F5 iPhone) lands in base and counts apart, like MIDI", () => {
    const p = createParamSet(schema);
    holdParam(p, 'gain');
    writeHeldParam(p, 'gain', 1.5);
    expect(setParamNormalized(p, 'gain', 0.25, 'remote')).toBe(true);
    const h = heldParam(p, 'gain')!;
    expect(h.base).toBe(0.5);
    expect(h.remoteWrites).toBe(1);
    expect(h.midiWrites).toBe(0);
    expect(h.liveWrites).toBe(1);
    expect(getParam(p, 'gain')).toBe(1.5);
    setParamAny(p, 'gain', 1, false, 'midi');
    setParamAny(p, 'gain', 1.2); // plain live: not an override
    expect(overrideWrites(h)).toBe(2);
  });
});
