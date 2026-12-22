// G3-7: the live-value store of the VFX panel / Inspector: requests only while shown with a
// particles entity selected, 2 Hz on the HUD, one request per effect for two views, a finished
// change of the effect drops a stale answer; the dot conditions of a panel param row.
import { describe, expect, it, vi } from 'vitest';
import type { Scene } from '@render-riff/scene';
import type { VfxLiveReply } from '../host/protocol';
import type { ParamRowModel } from './model';
import {
  clearAllVfxLive,
  clearVfxLive,
  connectVfxLive,
  createVfxLiveStore,
  fetchVfxLive,
  lastLaneOf,
  liveDot,
  liveDotText,
  liveFileValue,
  liveTargetOf,
  liveTargetOfEntity,
  type VfxLiveDeps,
  type VfxLiveTarget,
} from './live';

const REPLY: VfxLiveReply = {
  lanes: { e1: { decls: [], values: { 'drag.coefficient': 2.3 } } },
};

function page(target: VfxLiveTarget | null, shown = true) {
  const hud = new Set<(t: unknown) => void>();
  const shownCbs = new Set<() => void>();
  const changed = new Set<(e: { name: string }) => void>();
  const state = { shown, target };
  const deps: VfxLiveDeps = {
    isShown: () => state.shown,
    subscribeShown: (cb) => (shownCbs.add(cb), () => void shownCbs.delete(cb)),
    subscribeHud: (cb) => (hud.add(cb), () => void hud.delete(cb)),
    target: () => state.target,
    subscribeChanged: (cb) => (changed.add(cb), () => void changed.delete(cb)),
    subscribeLink: () => () => {},
  };
  return {
    deps,
    state,
    tick: (t: unknown = {}) => [...hud].forEach((cb) => cb(t)),
    setShown: (v: boolean) => {
      state.shown = v;
      shownCbs.forEach((cb) => cb());
    },
    change: (name: string) => changed.forEach((cb) => cb({ name })),
    hudListeners: () => hud.size,
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('connectVfxLive', () => {
  it('hidden: no requests and no HUD listener; shown: once at once, then every 2nd tick', async () => {
    const request = vi.fn(() => Promise.resolve(REPLY));
    const s = createVfxLiveStore({ request });
    const p = page({ entity: 'e1', name: 'fx' }, false);
    const off = connectVfxLive(s, p.deps);
    p.tick();
    expect(request).not.toHaveBeenCalled();
    expect(p.hudListeners()).toBe(0);

    p.setShown(true);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith('fx');
    await flush();
    p.tick(); // 1st
    await flush();
    expect(request).toHaveBeenCalledTimes(1);
    p.tick(); // 2nd
    await flush();
    expect(request).toHaveBeenCalledTimes(2);
    expect(s.state.byName['fx']?.['e1']?.values['drag.coefficient']).toBe(2.3);

    p.setShown(false);
    p.tick();
    p.tick();
    expect(request).toHaveBeenCalledTimes(2);
    off();
  });

  it('a selection that is not a particles entity: no requests while shown', () => {
    const request = vi.fn(() => Promise.resolve(REPLY));
    const s = createVfxLiveStore({ request });
    const p = page(null, true);
    connectVfxLive(s, p.deps);
    for (let i = 0; i < 6; i++) p.tick({});
    expect(request).not.toHaveBeenCalled();
  });

  it('two shown views on one store ask once per effect and HUD tick', async () => {
    const request = vi.fn(() => Promise.resolve(REPLY));
    const s = createVfxLiveStore({ request });
    const a = page({ entity: 'e1', name: 'fx' });
    const b = page({ entity: 'e1', name: 'fx' });
    connectVfxLive(s, a.deps); // asks at once
    connectVfxLive(s, b.deps); // in flight: nothing more
    expect(request).toHaveBeenCalledTimes(1);
    await flush();
    const t1 = {};
    a.tick(t1);
    b.tick(t1);
    const t2 = {};
    a.tick(t2);
    b.tick(t2);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('vfx.changed forgets the effect and drops the answer of a request sent before it', async () => {
    let answer!: (r: VfxLiveReply) => void;
    const request = vi.fn(() => new Promise<VfxLiveReply>((r) => (answer = r)));
    const s = createVfxLiveStore({ request });
    const p = page({ entity: 'e1', name: 'fx' });
    connectVfxLive(s, p.deps);
    p.change('fx');
    answer(REPLY);
    await flush();
    expect(s.state.byName['fx']).toBeUndefined();
    // the next answer is kept
    const f = fetchVfxLive(s, 'fx');
    answer(REPLY);
    await f;
    expect(s.state.byName['fx']).toBeDefined();
    clearVfxLive(s, 'fx');
    expect(s.state.byName['fx']).toBeUndefined();
  });

  it('VI2: vfx.changed keeps the last answer for the Inspector and asks again; no output forgets it', async () => {
    const request = vi.fn(() => Promise.resolve(REPLY));
    const s = createVfxLiveStore({ request });
    const p = page({ entity: 'e1', name: 'fx' });
    connectVfxLive(s, p.deps);
    await flush();
    p.change('other');
    expect(request).toHaveBeenCalledTimes(1);
    p.change('fx');
    expect(s.state.byName['fx']).toBeUndefined();
    expect(lastLaneOf(s.state, 'fx', 'e1')).toBe(REPLY.lanes['e1']);
    expect(request).toHaveBeenCalledTimes(2);
    clearVfxLive(s, 'fx');
    clearAllVfxLive(s);
    expect(lastLaneOf(s.state, 'fx', 'e1')).toBeNull();
  });
});

describe('liveTargetOf', () => {
  const scene = {
    entities: [
      { id: 'p', components: [{ id: 'c', type: 'particles', data: { lane: 'fx' } }] },
      { id: 'm', components: [{ id: 'c', type: 'mesh', data: {} }] },
      { id: 'f', components: [{ id: 'c', type: 'particles', data: { lane: 'free-particles' } }] },
    ],
  } as unknown as Scene;
  it('one selected particles entity -> its lane; else null', () => {
    expect(liveTargetOf(scene, [{ kind: 'entity', id: 'p' }])).toEqual({ entity: 'p', name: 'fx' });
    // FU3: the lane value `free-particles` runs the effect freeParticles
    expect(liveTargetOf(scene, [{ kind: 'entity', id: 'f' }])).toEqual({
      entity: 'f',
      name: 'freeParticles',
    });
    expect(liveTargetOf(scene, [{ kind: 'entity', id: 'm' }])).toBeNull();
    expect(liveTargetOf(scene, [])).toBeNull();
    expect(
      liveTargetOf(scene, [
        { kind: 'entity', id: 'p' },
        { kind: 'entity', id: 'm' },
      ]),
    ).toBeNull();
    expect(liveTargetOf(null, [{ kind: 'entity', id: 'p' }])).toBeNull();
  });
  it('the target of one entity does not depend on the selection (the Inspector rows)', () => {
    expect(liveTargetOfEntity(scene, 'p')).toEqual({ entity: 'p', name: 'fx' });
    expect(liveTargetOfEntity(scene, 'm')).toBeNull();
    expect(liveTargetOfEntity(null, 'p')).toBeNull();
  });
});

describe('liveDot', () => {
  const param = (patch: Partial<ParamRowModel> = {}): ParamRowModel => ({
    name: 'coefficient',
    type: 'float',
    doc: '',
    codegen: false,
    default: 1,
    mode: 'value',
    value: 1.5,
    explicit: true,
    canBind: true,
    ...patch,
  });
  const lane = (v: number | boolean | string) => ({
    decls: [],
    values: { 'drag.coefficient': v },
  });

  it('shows the live value when it differs from the file value', () => {
    expect(liveDot(param(), 'drag', undefined, lane(2.3))).toBe(2.3);
    expect(liveDotText(2.3)).toBe('live: 2.30');
  });
  it('no dot: same value (within f32 noise), held value, bound / expr, no live lane, other module', () => {
    expect(liveDot(param(), 'drag', undefined, lane(1.5))).toBeNull();
    expect(liveDot(param(), 'drag', undefined, lane(1.5 + 1e-9))).toBeNull();
    expect(liveDot(param(), 'drag', 1.7, lane(2.3))).toBeNull();
    expect(
      liveDot(param({ mode: 'bind', bind: 'age01' }), 'drag', undefined, lane(2.3)),
    ).toBeNull();
    expect(liveDot(param({ mode: 'expr', expr: '1' }), 'drag', undefined, lane(2.3))).toBeNull();
    expect(liveDot(param(), 'drag', undefined, null)).toBeNull();
    expect(liveDot(param(), 'drag2', undefined, lane(2.3))).toBeNull();
  });
  it('VI2: an overriding lane is compared with its override, not with the file', () => {
    const overridden = (live: number) => ({
      ...lane(live),
      decls: [
        { id: 'drag.coefficient', label: 'c', type: 'float' as const, default: 3, midi: false },
      ],
    });
    expect(liveDot(param(), 'drag', undefined, overridden(3))).toBeNull();
    expect(liveDot(param(), 'drag', undefined, overridden(1.5))).toBe(1.5);
  });
  it('bool / enum differ by value; an int writes rounded', () => {
    expect(liveDot(param({ type: 'bool', value: false }), 'drag', undefined, lane(true))).toBe(
      true,
    );
    expect(liveFileValue(param({ type: 'int' }), 2.6)).toBe(3);
    expect(liveFileValue(param(), 2.6)).toBe(2.6);
  });
});
