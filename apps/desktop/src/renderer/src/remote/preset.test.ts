import { describe, expect, it } from 'vitest';
import {
  createParamRegistry,
  createParamSet,
  defineParams,
  getParam,
  heldParam,
  holdParam,
  registerParamSet,
} from '@render-riff/params';
import type { RemoteLayout } from '../../../shared/remote/layout';
import { createPanic } from '../host/panic';
import { createPlayTriggers } from '../host/play-triggers';
import { remotePresetApi } from '../api/output/remote';
import { API_REFUSED_OUTPUT } from '../../../shared/api/methods-commands';
import { setParamAliases } from '@render-riff/params';
import { createRemoteExec, planRemoteInput, runRemotePlan } from './exec';
import { buildRemoteSurface } from './surface';
import { recallRemotePreset, resolveInRegistries } from './preset';

const FX = defineParams('fx', [
  { id: 'gain', label: 'Gain', type: 'float', default: 0.5, min: 0, max: 2, midi: true },
  { id: 'mode', label: 'Mode', type: 'enum', default: 'a', options: ['a', 'b'], midi: true },
]);

const layout: RemoteLayout = {
  pages: [
    {
      name: 'A',
      controls: [
        { type: 'fader', param: 'fx.gain' },
        { type: 'toggle', param: 'fx.mode' },
      ],
    },
  ],
  presets: [
    { name: 'calm', values: { 'fx.gain': 0.25, 'fx.mode': 'b', 'fx.gone': 1 } },
    { name: 'loud', values: { 'fx.gain': 2 } },
  ],
};

function rig() {
  const set = createParamSet(FX);
  const reg = createParamRegistry();
  registerParamSet(reg, set);
  return { set, resolve: resolveInRegistries([reg]) };
}

describe('recallRemotePreset (F5-R1 spec-1: the Mac recalls a remote.json preset)', () => {
  it("writes the preset's layout params as 'live' and reports what was skipped", () => {
    const { set, resolve } = rig();
    holdParam(set, 'mode');
    const r = recallRemotePreset(layout, resolve, 'calm');
    expect(r).toEqual({
      ok: true,
      name: 'calm',
      written: ['fx.gain', 'fx.mode'],
      warnings: ['[remote] preset "calm": fx.gone is not in the remote layout'],
    });
    expect(getParam(set, 'gain')).toBe(0.25);
    expect(heldParam(set, 'mode')).toMatchObject({ base: 'b', liveWrites: 1, remoteWrites: 0 });
  });

  it('an unknown name: not ok, names the presets there are; nothing written', () => {
    const { set, resolve } = rig();
    const r = recallRemotePreset(layout, resolve, 'nope');
    expect(r).toEqual({
      ok: false,
      message: 'no preset "nope" in remote.json (presets: calm, loud)',
    });
    expect(getParam(set, 'gain')).toBe(0.5);
  });
});

describe('presets with live-output params (S1c, 0021 G)', () => {
  const live: RemoteLayout = {
    pages: [
      {
        name: 'A',
        controls: [
          { type: 'fader', param: 'fx.gain' },
          { type: 'toggle', param: 'panic.mode' },
          { type: 'toggle', param: 'play.standalone' },
          { type: 'toggle', param: 'x.black' },
        ],
      },
    ],
    presets: [
      {
        name: 'mixed',
        values: { 'fx.gain': 2, 'panic.mode': 'blackout', 'play.standalone': true },
      },
      { name: 'dark', values: { 'panic.mode': 'blackout', 'fx.gone': 1 } },
      { name: 'alias', values: { 'x.black': 'blackout' } },
    ],
  };
  function outputRig() {
    const fx = createParamSet(FX);
    const panic = createPanic();
    const play = createPlayTriggers();
    const reg = createParamRegistry();
    for (const set of [fx, panic.set, play.set]) registerParamSet(reg, set);
    setParamAliases(reg, new Map([['x.black', 'panic.mode']]));
    const resolve = resolveInRegistries([reg]);
    const api = (name: string) =>
      remotePresetApi(
        {
          remote: () => null,
          capture: () => null,
          recall: async (n, opts) => recallRemotePreset(live, resolve, n, opts),
        },
        { name },
      );
    return { fx, panic, play, resolve, api };
  }

  it('from the API: they are not written and are named in warnings; the rest is written', async () => {
    const r = outputRig();
    const out = await r.api('mixed');
    expect(r.panic.mode()).toBe('off');
    expect(getParam(r.play.set, 'standalone')).toBe(false);
    expect(getParam(r.fx, 'gain')).toBe(2);
    expect(out.written).toEqual(['fx.gain']);
    expect(out.warnings).toEqual(
      ['panic.mode', 'play.standalone'].map(
        (id) => `[remote] preset "mixed": ${id}: ${API_REFUSED_OUTPUT}`,
      ),
    );
  });

  it.each(['dark', 'alias'])(
    'from the API: nothing else to write (%s) is refused',
    async (name) => {
      const r = outputRig();
      await expect(r.api(name)).rejects.toMatchObject({
        apiError: { code: 'disabled', data: { reason: API_REFUSED_OUTPUT } },
      });
      expect(r.panic.mode()).toBe('off');
    },
  );

  it('the Remote panel and the phone still write them', () => {
    const panel = outputRig();
    expect(recallRemotePreset(live, panel.resolve, 'mixed')).toMatchObject({
      ok: true,
      warnings: [],
    });
    expect(panel.panic.mode()).toBe('blackout');
    expect(getParam(panel.play.set, 'standalone')).toBe(true);

    const phone = outputRig();
    const x = createRemoteExec(live, buildRemoteSurface(live, phone.resolve, 1));
    const plan = planRemoteInput(x, {
      type: 'remoteInput',
      rev: 1,
      seq: 1,
      t: 0,
      writes: [],
      press: [],
      action: { op: 'preset.recall', name: 'mixed' },
    } as unknown as Parameters<typeof planRemoteInput>[1]);
    runRemotePlan(plan, { poll: () => {}, timeline: () => {} });
    expect(phone.panic.mode()).toBe('blackout');
    expect(getParam(phone.play.set, 'standalone')).toBe(true);
  });
});
