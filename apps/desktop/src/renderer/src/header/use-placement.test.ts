import { describe, expect, it } from 'vitest';
import type { PlacementState } from '../../../shared/output-placement';
import { watchPlacement } from './use-placement';

const state = (fullscreen: boolean) => ({ fullscreen }) as PlacementState;

/** A placement API whose `get()` reply is released by hand (an IPC round trip). */
function fakeApi(reply: PlacementState) {
  let release: (() => void) | null = null;
  let push: ((s: PlacementState) => void) | null = null;
  return {
    api: {
      get: () => new Promise<PlacementState>((res) => (release = () => res(reply))),
      onChange: (cb: (s: PlacementState) => void) => {
        push = cb;
        return () => (push = null);
      },
    },
    release: async () => {
      release!();
      await Promise.resolve();
    },
    push: (s: PlacementState) => push!(s),
    attached: () => push !== null,
  };
}

describe('watchPlacement (V02: get() reply vs newer pushes)', () => {
  it('the first value is the get() reply when nothing was pushed before it', async () => {
    const f = fakeApi(state(false));
    const seen: PlacementState[] = [];
    watchPlacement(f.api, (s) => seen.push(s));
    await f.release();
    expect(seen).toEqual([state(false)]);
    f.push(state(true));
    expect(seen).toEqual([state(false), state(true)]);
  });

  it('a push that arrives before the get() reply wins: the older reply is dropped', async () => {
    const f = fakeApi(state(false)); // read before the output went fullscreen
    const seen: PlacementState[] = [];
    watchPlacement(f.api, (s) => seen.push(s));
    f.push(state(true));
    await f.release();
    expect(seen).toEqual([state(true)]);
  });

  it('stop detaches and drops a late reply', async () => {
    const f = fakeApi(state(false));
    const seen: PlacementState[] = [];
    const stop = watchPlacement(f.api, (s) => seen.push(s));
    stop();
    await f.release();
    expect(seen).toEqual([]);
    expect(f.attached()).toBe(false);
  });
});
