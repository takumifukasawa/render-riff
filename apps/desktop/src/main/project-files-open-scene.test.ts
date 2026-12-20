import { describe, expect, it } from 'vitest';
import {
  createOpenSceneGuard,
  exclusiveOpenSceneGuard,
  loadOpenSceneGuard,
  rememberOpenSceneGuard,
} from './project-files-open-scene';

/** PF01 (authz F5, concurrency C7): which scenes main protects from Rename / Delete, and when. */
const deferred = <T>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
};
const fallback = async () => 'main';
const openNow = (g: ReturnType<typeof createOpenSceneGuard>) =>
  exclusiveOpenSceneGuard(g, fallback, async (open) => [...open].sort());

describe('open scene guard', () => {
  it('nothing served or recorded yet: the scene the project would open', async () => {
    expect(await openNow(createOpenSceneGuard())).toEqual(['main']);
  });

  it('the scene main served stays protected whatever the renderer claims (F5)', async () => {
    const g = createOpenSceneGuard();
    await loadOpenSceneGuard(g, 'main', async () => 'scene');
    rememberOpenSceneGuard(g, 'x'); // a claim cannot unprotect what main served
    expect(await openNow(g)).toEqual(['main', 'x']);
  });

  it('a switch: the old scene is protected until the renderer confirms the new one', async () => {
    const g = createOpenSceneGuard();
    await loadOpenSceneGuard(g, 'a', async () => 'scene');
    rememberOpenSceneGuard(g, 'a');
    await loadOpenSceneGuard(g, 'b', async () => 'scene');
    expect(await openNow(g)).toEqual(['a', 'b']);
    rememberOpenSceneGuard(g, 'b');
    expect(await openNow(g)).toEqual(['b']);
  });

  it('a failed load is not served (the previous scene stays the protected one)', async () => {
    const g = createOpenSceneGuard();
    await loadOpenSceneGuard(g, 'a', async () => 'scene');
    rememberOpenSceneGuard(g, 'a');
    await expect(
      loadOpenSceneGuard(g, 'b', async () => {
        throw new Error('no');
      }),
    ).rejects.toThrow('no');
    expect(await openNow(g)).toEqual(['a']);
  });

  it('a file op during an in-flight load waits for it and sees the scene being opened (C7)', async () => {
    const g = createOpenSceneGuard();
    await loadOpenSceneGuard(g, 'a', async () => 'scene');
    rememberOpenSceneGuard(g, 'a');
    const read = deferred<string>();
    const order: string[] = [];
    const load = loadOpenSceneGuard(g, 'b', async () => {
      order.push('load-start');
      const r = await read.promise;
      order.push('load-end');
      return r;
    });
    const op = exclusiveOpenSceneGuard(g, fallback, async (open) => {
      order.push('op');
      return [...open].sort();
    });
    await Promise.resolve();
    read.resolve('scene');
    await load;
    expect(await op).toEqual(['a', 'b']);
    expect(order).toEqual(['load-start', 'load-end', 'op']);
  });

  it('a load asked while a file op runs waits until the op is done (no interleaving)', async () => {
    const g = createOpenSceneGuard();
    const gate = deferred<void>();
    const order: string[] = [];
    const op = exclusiveOpenSceneGuard(g, fallback, async () => {
      order.push('op-start');
      await gate.promise;
      order.push('op-end');
    });
    const load = loadOpenSceneGuard(g, 'b', async () => {
      order.push('load');
      return 'scene';
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(order).toEqual(['op-start']);
    gate.resolve();
    await Promise.all([op, load]);
    expect(order).toEqual(['op-start', 'op-end', 'load']);
  });

  it('a throwing op does not block the next one', async () => {
    const g = createOpenSceneGuard();
    await expect(
      exclusiveOpenSceneGuard(g, fallback, async () => {
        throw new Error('bad');
      }),
    ).rejects.toThrow('bad');
    expect(await openNow(g)).toEqual(['main']);
  });
});
