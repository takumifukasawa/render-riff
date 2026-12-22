import { describe, expect, it } from 'vitest';
import {
  createParamRegistry,
  createParamSet,
  defineParams,
  holdParam,
  registerParamSet,
  resolveParam,
  setParamAny,
  writeHeldParam,
} from '@render-riff/params';
import { REMOTE_FIXED_PRESS, type RemoteLayout } from '../../../shared/remote/layout';
import { createPlayTriggers } from '../host/play-triggers';
import { createSceneRestartTrigger } from '../host/scene-restart';
import {
  buildRemoteSurface,
  createRemoteValueState,
  diffRemoteValues,
  forgetRemoteValues,
  remoteSurfaceMessages,
  remoteSurfaceOversize,
  remoteValuesMessage,
  remoteValuesMessages,
} from './surface';

const FX = defineParams('fx', [
  { id: 'gain', label: 'Gain', type: 'float', default: 0.5, min: 0, max: 2, midi: true },
  { id: 'pan', label: 'Pan', type: 'float', default: 0, min: -1, max: 1, midi: true },
  { id: 'on', label: 'On', type: 'bool', default: false, midi: true },
  { id: 'mode', label: 'Mode', type: 'enum', default: 'a', options: ['a', 'b', 'c'], midi: true },
  { id: 'reset', label: 'Reset', type: 'bool', default: false, midi: true },
  { id: 'secret', label: 'Secret', type: 'float', default: 0, min: 0, max: 1 },
]);

function rig() {
  const set = createParamSet(FX);
  const registry = createParamRegistry();
  registerParamSet(registry, set);
  return { set, resolve: (id: string) => resolveParam(registry, id) };
}

const layout: RemoteLayout = {
  pages: [
    {
      name: 'A',
      controls: [
        { type: 'fader', param: 'fx.gain', label: 'Level' },
        { type: 'xy', x: 'fx.pan', y: 'fx.gain' },
        { type: 'toggle', param: 'fx.on' },
        { type: 'toggle', param: 'fx.mode' },
        { type: 'button', param: 'fx.reset' },
      ],
    },
    {
      name: 'Bad',
      controls: [
        { type: 'fader', param: 'fx.nope' },
        { type: 'fader', param: 'fx.secret' },
        { type: 'button', param: 'fx.gain' },
        { type: 'toggle', param: 'fx.pan' },
      ],
    },
  ],
  presets: [{ name: 'calm', values: { 'fx.gain': 0.2 } }],
};

describe('buildRemoteSurface', () => {
  it('lists the enabled controls with their params (label, type, range, options, n, held)', () => {
    const r = rig();
    setParamAny(r.set, 'gain', 1.5);
    const s = buildRemoteSurface(layout, r.resolve, 7);
    expect(s.rev).toBe(7);
    expect(s.presets).toEqual(['calm']);
    expect(s.pages[0]!.controls).toEqual([
      { type: 'fader', params: ['fx.gain'] },
      { type: 'xy', params: ['fx.pan', 'fx.gain'] },
      { type: 'toggle', params: ['fx.on'] },
      { type: 'toggle', params: ['fx.mode'] },
      { type: 'button', params: ['fx.reset'] },
    ]);
    expect(s.params).toEqual([
      { id: 'fx.gain', label: 'Level', type: 'float', min: 0, max: 2, n: 0.75, held: false },
      { id: 'fx.pan', label: 'Pan', type: 'float', min: -1, max: 1, n: 0.5, held: false },
      { id: 'fx.on', label: 'On', type: 'bool', n: 0, held: false },
      { id: 'fx.mode', label: 'Mode', type: 'enum', options: ['a', 'b', 'c'], n: 0, held: false },
      { id: 'fx.reset', label: 'Reset', type: 'trigger', n: 0, held: false },
    ]);
    expect([...s.writable.keys()]).toEqual(['fx.gain', 'fx.pan', 'fx.on', 'fx.mode']);
    expect([...s.pressable.keys()]).toEqual(['fx.reset']);
  });

  it('disables a control (with the reason) for unknown, non-midi or wrong-kind params', () => {
    const r = rig();
    const s = buildRemoteSurface(layout, r.resolve, 1);
    const bad = s.pages[1]!.controls;
    expect(bad.map((c) => c.disabled)).toEqual([
      'unknown param fx.nope',
      'fx.secret is not midi: true',
      'a button needs a bool param (fx.gain is float)',
      'a toggle needs a bool or enum param (fx.pan is float)',
    ]);
    expect(s.problems).toEqual([
      'Bad / fader fx.nope: unknown param fx.nope',
      'Bad / fader fx.secret: fx.secret is not midi: true',
      'Bad / button fx.gain: a button needs a bool param (fx.gain is float)',
      'Bad / toggle fx.pan: a toggle needs a bool or enum param (fx.pan is float)',
    ]);
    // a disabled control does not make its params writable / pressable
    expect(s.writable.has('fx.secret')).toBe(false);
    expect(s.pressable.has('fx.gain')).toBe(false);
    expect(s.reasons.get('fx.secret')).toBe('fx.secret is not midi: true');
  });

  it('a held param reports its SHOWN value with held (the TL mark; a relative drag starts there)', () => {
    const r = rig();
    holdParam(r.set, 'gain');
    writeHeldParam(r.set, 'gain', 2);
    setParamAny(r.set, 'gain', 0); // base
    const s = buildRemoteSurface(layout, r.resolve, 1);
    expect(s.params[0]).toMatchObject({ id: 'fx.gain', n: 1, held: true });
  });
});

describe('remoteSurfaceMessages', () => {
  it('one message when it fits; split by whole pages, each part with the params it uses', () => {
    const r = rig();
    const s = buildRemoteSurface(layout, r.resolve, 3);
    const one = remoteSurfaceMessages(s);
    expect(one).toHaveLength(1);
    expect(one[0]).toMatchObject({ kind: 'remoteSurface', rev: 3, part: 0, parts: 1 });
    const split = remoteSurfaceMessages(s, 700);
    expect(split).toHaveLength(2);
    expect(split.map((m) => [m.part, m.parts, m.pages.map((p) => p.name)])).toEqual([
      [0, 2, ['A']],
      [1, 2, ['Bad']],
    ]);
    expect(split[1]!.params).toEqual([]); // the Bad page has no enabled control
    expect(split[0]!.params).toHaveLength(5);
    for (const m of split) expect(m.presets).toEqual(['calm']);
  });
});

describe('remote values diff', () => {
  it('sends only what changed since the surface / the last diff, with held (TL)', () => {
    const r = rig();
    const s = buildRemoteSurface(layout, r.resolve, 2);
    const st = createRemoteValueState(s);
    expect(diffRemoteValues(st, s)).toEqual([]);
    setParamAny(r.set, 'gain', 1);
    setParamAny(r.set, 'mode', 'c');
    expect(diffRemoteValues(st, s)).toEqual([
      { id: 'fx.gain', n: 0.5, held: false },
      { id: 'fx.mode', n: 1, held: false },
    ]);
    expect(diffRemoteValues(st, s)).toEqual([]);
    holdParam(r.set, 'gain'); // the timeline takes it: same value, the mark changes
    expect(diffRemoteValues(st, s)).toEqual([{ id: 'fx.gain', n: 0.5, held: true }]);
    expect(remoteValuesMessage(s, 9, [])).toEqual({
      kind: 'remoteValues',
      rev: 2,
      seq: 9,
      values: [],
    });
  });
});

describe('F5-R1: fixed Play / Stop / Restart, values over the cap', () => {
  const withTriggers = () => {
    const set = createParamSet(FX);
    const triggers = createPlayTriggers();
    const restart = createSceneRestartTrigger();
    const registry = createParamRegistry();
    registerParamSet(registry, set);
    registerParamSet(registry, triggers.set);
    registerParamSet(registry, restart.set);
    return { set, resolve: (id: string) => resolveParam(registry, id) };
  };

  it('the fixed triggers are pressable and sent even when the layout omits them (spec-2, A4)', () => {
    const { resolve } = withTriggers();
    const empty: RemoteLayout = { pages: [], presets: [] };
    const s = buildRemoteSurface(empty, resolve, 1);
    expect([...s.pressable.keys()]).toEqual([...REMOTE_FIXED_PRESS]);
    expect(s.fixed).toEqual([...REMOTE_FIXED_PRESS]);
    const [m] = remoteSurfaceMessages(s);
    expect(m!.params.map((p) => [p.id, p.type])).toEqual(
      REMOTE_FIXED_PRESS.map((id) => [id, 'trigger']),
    );
    expect(s.problems).toEqual([]);
  });

  it('every surface part carries the fixed triggers', () => {
    const { resolve } = withTriggers();
    const s = buildRemoteSurface(layout, resolve, 1);
    const parts = remoteSurfaceMessages(s, 400);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts)
      for (const id of REMOTE_FIXED_PRESS) expect(part.params.map((p) => p.id)).toContain(id);
  });

  it('no trigger registry: no fixed controls and no problem lines', () => {
    const { resolve } = rig();
    const s = buildRemoteSurface({ pages: [], presets: [] }, resolve, 1);
    expect(s.fixed).toEqual([]);
    expect(s.pressable.size).toBe(0);
    expect(s.problems).toEqual([]);
  });

  it('values over the cap are split into messages that each fit (conc-3)', () => {
    const values = Array.from({ length: 3000 }, (_, i) => ({
      id: `fx.param_number_${i}`,
      n: 0.123456789,
      held: false,
    }));
    const s = buildRemoteSurface({ pages: [], presets: [] }, rig().resolve, 3);
    const msgs = remoteValuesMessages(s, 9, values);
    expect(msgs.length).toBeGreaterThan(1);
    const utf8 = new TextEncoder();
    for (const m of msgs) {
      expect(utf8.encode(JSON.stringify(m)).length).toBeLessThanOrEqual(64 * 1024);
      expect(m.seq).toBe(9);
    }
    expect(msgs.flatMap((m) => m.values)).toEqual(values);
    expect(remoteValuesMessages(s, 1, [])).toEqual([remoteValuesMessage(s, 1, [])]);
  });

  it('forgetValues: ids whose send failed go out again on the next diff (conc-3)', () => {
    const { set, resolve } = rig();
    const s = buildRemoteSurface(layout, resolve, 1);
    const st = createRemoteValueState(s);
    setParamAny(set, 'gain', 1.5);
    const sent = diffRemoteValues(st, s);
    expect(sent.map((v) => v.id)).toEqual(['fx.gain']);
    forgetRemoteValues(st, sent);
    expect(diffRemoteValues(st, s).map((v) => v.id)).toEqual(['fx.gain']);
  });

  it('remoteSurfaceOversize names the parts over the cap (a single huge page)', () => {
    const { resolve } = rig();
    const s = buildRemoteSurface(layout, resolve, 1);
    expect(remoteSurfaceOversize(remoteSurfaceMessages(s))).toEqual([]);
    expect(remoteSurfaceOversize(remoteSurfaceMessages(s, 100), 100).length).toBeGreaterThan(0);
  });
});
