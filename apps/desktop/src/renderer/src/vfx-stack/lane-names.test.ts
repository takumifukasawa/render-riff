import { describe, expect, it } from 'vitest';
import type { Scene } from '@render-riff/scene';
import { laneNames } from './lane-names';

const e = (id: string, name: string, type = 'particles') => ({
  id,
  name,
  components: [{ id: 'c', type, data: {} }],
});
const scene = (...entities: object[]) => ({ version: 8, entities }) as unknown as Scene;

describe('laneNames (U11)', () => {
  it('the names of the particles entities; equal names keep the id', () => {
    const m = laneNames(
      scene(
        e('e-1', 'Cloud'),
        e('e-2', 'Dust'),
        e('e-3', 'Dust'),
        e('m', 'Mesh', 'mesh'),
        e('n', ''),
      ),
    );
    expect([...m]).toEqual([
      ['e-1', 'Cloud'],
      ['e-2', 'Dust (e-2)'],
      ['e-3', 'Dust (e-3)'],
    ]);
    expect(laneNames(null).size).toBe(0);
  });
});
