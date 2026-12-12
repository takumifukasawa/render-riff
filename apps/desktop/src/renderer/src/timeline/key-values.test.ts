import { describe, expect, it } from 'vitest';
import type { Entity } from '@render-riff/scene';
import type { DeclaredParam } from '../host/protocol';
import { readKeyValues, type KeyValueDeps } from './key-values';

const ent = (id: string) => ({ id }) as unknown as Entity;
const param: DeclaredParam = { id: 'post.x', type: 'float', range: null, tuple: 0, value: 3 };

function deps(playing: boolean, fail = false) {
  const asked: string[] = [];
  const d: KeyValueDeps = {
    playing: () => playing,
    declared: () => {
      asked.push('declared');
      return fail ? Promise.reject(new Error('no output')) : Promise.resolve([param]);
    },
    liveEntities: (ids) => {
      asked.push(`live:${ids.join(',')}`);
      return fail ? Promise.reject(new Error('no output')) : Promise.resolve(ids.map(ent));
    },
  };
  return { d, asked };
}

describe('readKeyValues (RB2, 0029 D2)', () => {
  it('Edit: fresh params only; no live entities', async () => {
    const { d, asked } = deps(false);
    const v = await readKeyValues(d, { entities: ['a'], params: true });
    expect(asked).toEqual(['declared']);
    expect(v.live).toBe(false);
    expect(v.params).toEqual([param]);
    expect(v.liveEntity('a')).toBeNull();
  });

  it('Play: the output live entities and params', async () => {
    const { d, asked } = deps(true);
    const v = await readKeyValues(d, { entities: ['a', 'b'], params: false });
    expect(asked).toEqual(['live:a,b']);
    expect(v.live).toBe(true);
    expect(v.liveEntity('b')?.id).toBe('b');
    expect(v.params).toBeNull();
  });

  it('a request the output does not answer gives null (the caller falls back)', async () => {
    const { d } = deps(true, true);
    const v = await readKeyValues(d, { entities: ['a'], params: true });
    expect(v.liveEntity('a')).toBeNull();
    expect(v.params).toBeNull();
  });
});
