import {
  createParamRegistry,
  createParamSet,
  defineParams,
  getParam,
  holdParam,
  registerParamSet,
  setParamAliases,
  writeHeldParam,
} from '@render-riff/params';
import { describe, expect, it, vi } from 'vitest';
import { createPanic } from '../../host/panic';
import { createPlayTriggers } from '../../host/play-triggers';
import { listParamsApi, setParamApi, type ParamsApiSources } from './params';

const post = defineParams('grade', [
  { id: 'gain', label: 'Gain', type: 'float', default: 1, min: 0, max: 2, midi: true },
  { id: 'mode', label: 'Mode', type: 'enum', default: 'a', options: ['a', 'b', 'c'], midi: true },
  { id: 'tint', label: 'Tint', type: 'color', default: [1, 1, 1] },
  { id: 'free', label: 'Free', type: 'float', default: 0 },
] as const);
const trig = defineParams('play', [
  { id: 'toggle', label: 'Play', type: 'bool', default: false, midi: true },
] as const);

function setup() {
  const a = createParamRegistry();
  const b = createParamRegistry();
  const grade = createParamSet(post);
  const play = createParamSet(trig);
  registerParamSet(a, grade);
  registerParamSet(b, play);
  const poll = vi.fn();
  const src: ParamsApiSources = () => ({ registries: [a, b], poll });
  return { grade, play, poll, src };
}

const codeOf = (fn: () => unknown) => {
  try {
    fn();
    return 'ok';
  } catch (e) {
    return (e as { apiError?: { code: string } }).apiError?.code ?? String(e);
  }
};

describe('params.list (F5-8)', () => {
  it('lists every param with value, normalized, bindable and held', () => {
    const { grade, src } = setup();
    holdParam(grade, 'gain');
    writeHeldParam(grade, 'gain', 1.5);
    const { params } = listParamsApi(src, {});
    expect(params.map((p) => p.id)).toEqual([
      'grade.gain',
      'grade.mode',
      'grade.tint',
      'grade.free',
      'play.toggle',
    ]);
    const gain = params[0]!;
    expect(gain).toMatchObject({
      namespace: 'grade',
      type: 'float',
      min: 0,
      max: 2,
      value: 1.5,
      base: 1,
      normalized: 0.75,
      bindable: true,
      held: true,
    });
    expect(params[1]).toMatchObject({ options: ['a', 'b', 'c'], normalized: 0, held: false });
    expect(params[2]).toMatchObject({ value: [1, 1, 1], normalized: null, bindable: false });
    expect(params[3]).toMatchObject({ min: null, max: null, normalized: null });
  });

  it('filters by bindable and namespace prefix', () => {
    const { src } = setup();
    const ids = (p: object) => listParamsApi(src, p).params.map((x) => x.id);
    expect(ids({ bindable: true })).toEqual(['grade.gain', 'grade.mode', 'play.toggle']);
    expect(ids({ namespace: 'play' })).toEqual(['play.toggle']);
    expect(codeOf(() => listParamsApi(src, { bindable: 'yes' }))).toBe('invalid');
  });

  it('answers noOutput without the engine service', () => {
    expect(codeOf(() => listParamsApi(() => null, {}))).toBe('noOutput');
  });
});

describe('params.set (F5-8)', () => {
  it('writes a value (clamped into range) and a normalized position', () => {
    const { grade, src } = setup();
    expect(setParamApi(src, { id: 'grade.gain', value: 5 })).toEqual({
      id: 'grade.gain',
      value: 2,
      base: 2,
      held: false,
    });
    setParamApi(src, { id: 'grade.mode', normalized: 1 });
    expect(getParam(grade, 'mode')).toBe('c');
  });

  it('a held param keeps the shown value; the write lands in base (live source)', () => {
    const { grade, src } = setup();
    const h = holdParam(grade, 'gain');
    expect(setParamApi(src, { id: 'grade.gain', value: 0.5 })).toEqual({
      id: 'grade.gain',
      value: 1,
      base: 0.5,
      held: true,
    });
    expect(h.liveWrites).toBe(1);
    expect(h.midiWrites + h.remoteWrites).toBe(0);
  });

  it('runs the trigger poll after the write (a bool trigger fires like MIDI)', () => {
    const { play, poll, src } = setup();
    setParamApi(src, { id: 'play.toggle', value: true });
    expect(getParam(play, 'toggle')).toBe(true);
    expect(poll).toHaveBeenCalledTimes(1);
  });

  it('refuses params that change the live output, by any id (0021 G); play.stop still works', () => {
    const panic = createPanic();
    const play = createPlayTriggers();
    const reg = createParamRegistry();
    registerParamSet(reg, panic.set);
    registerParamSet(reg, play.set);
    setParamAliases(reg, new Map([['x.black', 'panic.mode']]));
    const poll = vi.fn();
    const src: ParamsApiSources = () => ({ registries: [reg], poll });
    for (const p of [
      { id: 'panic.mode', value: 'blackout' },
      { id: 'panic.mode', normalized: 1 },
      { id: 'x.black', value: 'blackout' },
      { id: 'play.standalone', value: true },
    ])
      expect(codeOf(() => setParamApi(src, p))).toBe('disabled');
    expect(panic.mode()).toBe('off');
    expect(getParam(play.set, 'standalone')).toBe(false);
    expect(poll).not.toHaveBeenCalled();
    setParamApi(src, { id: 'play.stop', value: true });
    expect(poll).toHaveBeenCalledTimes(1);
  });

  it('refuses non-bindable, unknown, wrong-typed and ambiguous writes with invalid', () => {
    const { grade, src } = setup();
    expect(codeOf(() => setParamApi(src, { id: 'grade.free', value: 1 }))).toBe('invalid');
    expect(codeOf(() => setParamApi(src, { id: 'grade.nope', value: 1 }))).toBe('invalid');
    expect(codeOf(() => setParamApi(src, { id: 'grade.gain', value: 'x' }))).toBe('invalid');
    expect(codeOf(() => setParamApi(src, { id: 'grade.gain' }))).toBe('invalid');
    expect(codeOf(() => setParamApi(src, { id: 'grade.gain', value: 1, normalized: 0 }))).toBe(
      'invalid',
    );
    expect(codeOf(() => setParamApi(src, { id: 'grade.gain', normalized: 2 }))).toBe('invalid');
    expect(getParam(grade, 'gain')).toBe(1);
  });
});
