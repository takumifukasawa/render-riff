import { describe, expect, it, vi } from 'vitest';
import type { DeclaredParam } from '../host/protocol';
import {
  createParamAliasStore,
  followParamAliases,
  paramAliasTick,
  subscribeParamAliases,
  type AliasHud,
} from './param-aliases';

const dp = (id: string, aliasOf?: string): DeclaredParam => ({
  id,
  type: 'float',
  range: null,
  tuple: 0,
  value: 0,
  ...(aliasOf ? { aliasOf } : {}),
});
const OLD = 'vfx.free-particles.throttle';
const hud = (freeLane: string | null, drawn = true): AliasHud => ({
  freeLane,
  lanes: freeLane ? [{ id: freeLane, ...(drawn ? { drawn: 1 } : {}) }] : [],
});
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('second ids of params in the editor (params.declared aliasOf)', () => {
  it('asks when the free lane changes, not on every tick; the map keeps its identity', async () => {
    const s = createParamAliasStore();
    const request = vi.fn(async () => [dp('vfx.a.throttle'), dp(OLD, 'vfx.a.throttle')]);
    const cb = vi.fn();
    subscribeParamAliases(s, cb);
    paramAliasTick(s, request, hud('a'));
    await flush();
    expect([...s.map]).toEqual([[OLD, 'vfx.a.throttle']]);
    expect(cb).toHaveBeenCalledTimes(1);
    const map = s.map;
    for (let i = 0; i < 5; i++) paramAliasTick(s, request, hud('a'));
    await flush();
    expect(request).toHaveBeenCalledTimes(1);
    expect(s.map).toBe(map);

    request.mockResolvedValue([dp('vfx.b.throttle'), dp(OLD, 'vfx.b.throttle')]);
    paramAliasTick(s, request, hud('b'));
    await flush();
    expect([...s.map]).toEqual([[OLD, 'vfx.b.throttle']]);
    // the render module that has pointSize / opacity was replaced
    paramAliasTick(s, request, hud('b', false));
    await flush();
    expect(request).toHaveBeenCalledTimes(3);
    expect(cb).toHaveBeenCalledTimes(2);
  });

  it('a failed request is tried again on the next tick', async () => {
    const s = createParamAliasStore();
    const request = vi.fn(async (): Promise<DeclaredParam[]> => {
      throw new Error('no output');
    });
    paramAliasTick(s, request, hud('a'));
    await flush();
    request.mockResolvedValue([dp(OLD, 'vfx.a.throttle')]);
    paramAliasTick(s, request, hud('a'));
    await flush();
    expect(s.map.size).toBe(1);
  });

  it('an edit of the free effect is looked at again while its rebuild goes live', async () => {
    const s = createParamAliasStore();
    const request = vi.fn(async () => [dp(OLD, 'vfx.a.throttle')]);
    let tick = () => {};
    let changed: (e: { name: string }) => void = () => {};
    followParamAliases(s, {
      request,
      hud: () => hud('a'),
      subscribeHud: (cb) => ((tick = cb), () => {}),
      subscribeChanged: (cb) => ((changed = cb), () => {}),
    });
    tick();
    await flush();
    changed({ name: 'sparks' });
    tick();
    await flush();
    expect(request).toHaveBeenCalledTimes(1);
    changed({ name: 'freeParticles' });
    for (let i = 0; i < 30; i++) {
      tick();
      await flush();
    }
    expect(request.mock.calls.length).toBeGreaterThan(2);
    expect(request.mock.calls.length).toBeLessThan(15);
  });
});
