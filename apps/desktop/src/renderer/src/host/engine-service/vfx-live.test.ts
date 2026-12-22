// G3-7: `vfx.live` on the output: the live values of an effect's module params, per lane (entity),
// taken under any timeline hold; VI2: the held values and the lane's throttle in their own fields.
import { describe, expect, it } from 'vitest';
import {
  createParamRegistry,
  createParamSet,
  defineParams,
  getParamSet,
  holdParam,
  registerParamSet,
  setParamAny,
  writeHeldParam,
} from '@render-riff/params';
import { vfxLiveValues } from './vfx-live';

const laneSet = (lane: string) =>
  createParamSet(
    defineParams(`vfx.${lane}`, [
      { id: 'throttle', label: 'Throttle', type: 'float', default: 0, min: 0, max: 1, midi: true },
      { id: 'drag.k', label: 'k', type: 'float', default: 1, min: 0, max: 4, midi: true },
      { id: 'wind.on', label: 'on', type: 'bool', default: false, midi: true },
    ]),
  );

function setup(lanes: Record<string, string[]>) {
  const reg = createParamRegistry();
  for (const ids of Object.values(lanes)) for (const id of ids) registerParamSet(reg, laneSet(id));
  return {
    reg,
    deps: {
      lanesOf: (name: string) => lanes[name] ?? [],
      paramSet: (ns: string) => getParamSet(reg, ns),
    },
  };
}

describe('vfxLiveValues', () => {
  it('returns every lane of the effect with its module params (no throttle)', () => {
    const { reg, deps } = setup({ fx: ['e1', 'e2'], other: ['e3'] });
    setParamAny(getParamSet(reg, 'vfx.e2')!, 'drag.k', 2.5);
    const r = vfxLiveValues(deps, 'fx');
    expect(Object.keys(r.lanes)).toEqual(['e1', 'e2']);
    expect(r.lanes['e1']!.values).toEqual({ 'drag.k': 1, 'wind.on': false });
    expect(r.lanes['e2']!.values['drag.k']).toBe(2.5);
    expect(r.lanes['e1']!.decls.map((d) => d.id)).toEqual(['drag.k', 'wind.on']);
  });

  it('a held param answers its base (the value a file write keeps)', () => {
    const { reg, deps } = setup({ fx: ['e1'] });
    const set = getParamSet(reg, 'vfx.e1')!;
    setParamAny(set, 'drag.k', 3);
    holdParam(set, 'drag.k');
    writeHeldParam(set, 'drag.k', 0.5);
    expect(vfxLiveValues(deps, 'fx').lanes['e1']!.values['drag.k']).toBe(3);
  });

  it('VI2: what a timeline holds is in `held`; nothing held: no field', () => {
    const { reg, deps } = setup({ fx: ['e1', 'e2'] });
    const set = getParamSet(reg, 'vfx.e1')!;
    holdParam(set, 'drag.k');
    writeHeldParam(set, 'drag.k', 0.5);
    const { lanes } = vfxLiveValues(deps, 'fx');
    expect(lanes['e1']!.held).toEqual({ 'drag.k': 0.5 });
    expect('held' in lanes['e2']!).toBe(false);
  });

  it('VI2: the throttle has its own field: value, default, and the held value', () => {
    const { reg, deps } = setup({ fx: ['e1'] });
    const set = getParamSet(reg, 'vfx.e1')!;
    setParamAny(set, 'throttle', 0.75);
    const throttle = () => vfxLiveValues(deps, 'fx').lanes['e1']!.throttle;
    expect(throttle()).toEqual({ value: 0.75, default: 0 });
    holdParam(set, 'throttle');
    writeHeldParam(set, 'throttle', 0.25);
    expect(throttle()).toEqual({ value: 0.75, default: 0, held: 0.25 });
  });

  it('no lane, or a lane whose set is not registered (view closed): nothing', () => {
    const { deps } = setup({ fx: ['e1'] });
    expect(vfxLiveValues(deps, 'none').lanes).toEqual({});
    expect(vfxLiveValues({ lanesOf: () => ['e1'], paramSet: () => undefined }, 'fx').lanes).toEqual(
      {},
    );
  });
});
