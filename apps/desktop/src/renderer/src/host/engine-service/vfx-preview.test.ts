// G3-1b: the VFX stack panel's number drag on the output (`vfx.preview` / `vfx.previewEnd`):
// every lane of the effect gets the value, each lane's value before the drag is kept and written
// back on restore; G-R1: kept per caller and param until that caller's previewEnd.
import { describe, expect, it } from 'vitest';
import {
  createParamRegistry,
  createParamSet,
  defineParams,
  getParam,
  holdParam,
  registerParamSet,
  resolveParam,
  setParamAny,
  writeHeldParam,
  type ParamRegistry,
  type ParamSet,
} from '@render-riff/params';
import { createVfxPreview, endVfxPreview, previewVfx, type VfxPreviewDeps } from './vfx-preview';

const laneSet = (lane: string) =>
  createParamSet(
    defineParams(`vfx.${lane}`, [
      { id: 'drag.k', label: 'k', type: 'float', default: 1, min: 0, max: 4, midi: true },
      { id: 'drag.m', label: 'm', type: 'float', default: 1, min: 0, max: 4, midi: true },
    ]),
  );

function setup(lanes: Record<string, string[]>) {
  const reg: ParamRegistry = createParamRegistry();
  const sets = new Map<string, ParamSet>();
  for (const ids of Object.values(lanes))
    for (const id of ids) {
      const s = laneSet(id);
      sets.set(id, s);
      registerParamSet(reg, s);
    }
  let r: ParamRegistry | null = reg;
  const deps: VfxPreviewDeps = {
    lanesOf: (name) => lanes[name] ?? [],
    resolve: (id) => (r ? resolveParam(r, id) : null),
  };
  const k = (lane: string) => getParam(sets.get(lane)!, 'drag.k');
  const m = (lane: string) => getParam(sets.get(lane)!, 'drag.m');
  return { deps, sets, k, m, closeView: () => (r = null) };
}

const drag = (value: number) => ({ name: 'fx', module: 'drag', param: 'k', value });

describe('G3-1b vfx.preview / vfx.previewEnd', () => {
  it('preview writes every lane of the effect; restore writes back what each lane had before', () => {
    const s = setup({ fx: ['a', 'b'], other: ['c'] });
    setParamAny(s.sets.get('a')!, 'drag.k', 2, false, 'midi'); // a MIDI-moved live value
    const p = createVfxPreview();
    expect(previewVfx(p, s.deps, drag(3))).toBe(2);
    expect(previewVfx(p, s.deps, drag(3.5))).toBe(2);
    expect([s.k('a'), s.k('b'), s.k('c')]).toEqual([3.5, 3.5, 1]);
    // a CC during the drag: the next move writes the preview again, restore still gives the first value
    setParamAny(s.sets.get('a')!, 'drag.k', 0.25, false, 'midi');
    previewVfx(p, s.deps, drag(3.75));
    expect(s.k('a')).toBe(3.75);
    expect(endVfxPreview(p, s.deps, 'fx', true)).toBe(2);
    expect([s.k('a'), s.k('b'), s.k('c')]).toEqual([2, 1, 1]);
    // nothing kept any more
    expect(endVfxPreview(p, s.deps, 'fx', true)).toBe(0);
  });

  it('previewEnd without restore keeps the preview value and forgets the kept values', () => {
    const s = setup({ fx: ['a'] });
    const p = createVfxPreview();
    previewVfx(p, s.deps, drag(3));
    expect(endVfxPreview(p, s.deps, 'fx', false)).toBe(0);
    expect(s.k('a')).toBe(3);
    expect(endVfxPreview(p, s.deps, 'fx', true)).toBe(0);
    expect(s.k('a')).toBe(3);
  });

  it('G-R1 F2: an apply that ends one drag forgets only that param; a drag started meanwhile still restores', () => {
    const s = setup({ fx: ['a'] });
    const p = createVfxPreview();
    previewVfx(p, s.deps, drag(3)); // drag k, released: its apply is in flight
    previewVfx(p, s.deps, { ...drag(2), param: 'm' }); // drag m starts
    // k's apply finishes: the rebuild makes 3 the live value, the editor forgets k's preview
    setParamAny(s.sets.get('a')!, 'drag.k', 3);
    endVfxPreview(p, s.deps, 'fx', false, { module: 'drag', param: 'k' });
    previewVfx(p, s.deps, { ...drag(2.5), param: 'm' });
    // Esc on m: m gets the value it had before its drag, k keeps the applied value
    expect(endVfxPreview(p, s.deps, 'fx', true, { module: 'drag', param: 'm' })).toBe(1);
    expect([s.k('a'), s.m('a')]).toEqual([3, 1]);
    expect(p.kept.size).toBe(0);
  });

  it('G-R1 F3: kept values are per caller: one window ending its drag never restores another', () => {
    const s = setup({ fx: ['a'] });
    const p = createVfxPreview();
    previewVfx(p, s.deps, { ...drag(3), client: 'A' });
    previewVfx(p, s.deps, { ...drag(2), param: 'm', client: 'B' });
    expect(endVfxPreview(p, s.deps, 'fx', true, { client: 'A' })).toBe(1);
    expect([s.k('a'), s.m('a')]).toEqual([1, 2]);
    expect(endVfxPreview(p, s.deps, 'fx', false, { client: 'A' })).toBe(0);
    expect(s.m('a')).toBe(2);
    expect(endVfxPreview(p, s.deps, 'fx', true, { client: 'B' })).toBe(1);
    expect(s.m('a')).toBe(1);
  });

  it('no lane (or the stage-3 view closed, or no such param) writes nothing', () => {
    const s = setup({ fx: ['a'] });
    const p = createVfxPreview();
    expect(previewVfx(p, s.deps, { ...drag(3), name: 'idle' })).toBe(0);
    expect(previewVfx(p, s.deps, { ...drag(3), param: 'nope' })).toBe(0);
    expect(s.k('a')).toBe(1);
    expect(p.kept.size).toBe(0);
    s.closeView();
    expect(previewVfx(p, s.deps, drag(3))).toBe(0);
    expect(p.kept.size).toBe(0);
  });

  it('a lane whose view was rebuilt (another param set) is not restored', () => {
    const s = setup({ fx: ['a'] });
    const p = createVfxPreview();
    previewVfx(p, s.deps, drag(3));
    const fresh = laneSet('a');
    const deps: VfxPreviewDeps = {
      ...s.deps,
      resolve: (id) =>
        id === 'vfx.a.drag.k'
          ? { set: fresh, param: 'drag.k', decl: fresh.schema.get('drag.k')! }
          : null,
    };
    expect(endVfxPreview(p, deps, 'fx', true)).toBe(0);
    expect(getParam(fresh, 'drag.k')).toBe(1);
  });

  it('a timeline-held param: the preview moves only the hold base, restore puts the base back', () => {
    const s = setup({ fx: ['a'] });
    const set = s.sets.get('a')!;
    holdParam(set, 'drag.k');
    writeHeldParam(set, 'drag.k', 0.5);
    const p = createVfxPreview();
    previewVfx(p, s.deps, drag(3));
    expect(s.k('a')).toBe(0.5);
    expect(set.holds.get('drag.k')!.base).toBe(3);
    endVfxPreview(p, s.deps, 'fx', true);
    expect(set.holds.get('drag.k')!.base).toBe(1);
    expect(s.k('a')).toBe(0.5);
  });

  it('a value the param refuses writes nothing and keeps nothing', () => {
    const s = setup({ fx: ['a'] });
    const p = createVfxPreview();
    expect(previewVfx(p, s.deps, { ...drag(Number.NaN) })).toBe(0);
    expect(s.k('a')).toBe(1);
    expect(p.kept.size).toBe(0);
  });
});
