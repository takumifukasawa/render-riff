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
