import { describe, expect, it } from 'vitest';
import type { Scene } from '@render-riff/scene';
import { handleLiveEntities, liveEntities } from './live-entities';
import type { EngineEndpoint } from '../transport';

const scene = {
  version: 7,
  entities: [
    { id: 'a', name: 'A', parent: null, transform: { t: [7, 0, 0] }, components: [] },
    { id: 'b', name: 'B', parent: null, transform: { t: [0, 0, 0] }, components: [] },
  ],
} as unknown as Scene;

describe('scene.liveEntities (RB2, 0029 D2)', () => {
  it('answers the entities by id in order, null for an unknown one', () => {
    expect(liveEntities(scene, ['b', 'x', 'a']).map((e) => e?.id ?? null)).toEqual([
      'b',
      null,
      'a',
    ]);
    expect(liveEntities(null, ['a'])).toEqual([null]);
  });

  it('reads the effective scene at each request', async () => {
    let handler: ((req: unknown) => unknown) | null = null;
    const endpoint = {
      handle: (type: string, h: (req: unknown) => unknown) => {
        if (type === 'scene.liveEntities') handler = h;
      },
    } as unknown as EngineEndpoint;
    let current: Scene | null = null;
    handleLiveEntities(endpoint, () => current);
    expect(await handler!({ ids: ['a'] })).toEqual({ entities: [null] });
    current = scene;
    const r = (await handler!({ ids: ['a'] })) as { entities: { transform: { t: number[] } }[] };
    expect(r.entities[0]!.transform.t).toEqual([7, 0, 0]);
  });
});
