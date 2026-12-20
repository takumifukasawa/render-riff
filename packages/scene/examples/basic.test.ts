import { describe, expect, it } from 'vitest';
import { runExample } from './basic';

describe('scene example', () => {
  it('defines a component and a module, composes the hierarchy', () => {
    const lines: string[] = [];
    expect(runExample((l) => lines.push(l))).toEqual([2, 1, 0]);
    expect(lines).toEqual([
      'spin defaults {"speed":90,"axis":[0,1,0],"pivot":null}',
      'spin props speed:number axis:vec3 pivot:ref',
      'project enabled',
      'project disabled',
    ]);
  });
});
