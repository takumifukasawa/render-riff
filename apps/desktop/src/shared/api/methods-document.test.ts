import { describe, expect, it } from 'vitest';
import { SCENE_VERSION } from '@render-riff/scene';
import { API_METHODS } from './methods';

describe('scene.get schema (V6R01)', () => {
  it('names the current scene version', () => {
    const m = API_METHODS.find((x) => x.name === 'scene.get')!;
    const scene = (m.result as { properties: { scene: { description: string } } }).properties.scene;
    expect(scene.description).toContain(`Scene version ${SCENE_VERSION}:`);
  });
});

describe('op schemas (AF1)', () => {
  it('every op of every *.apply / *.check closes its keys', () => {
    type Op = { oneOf?: Op[]; additionalProperties?: boolean };
    const seen: string[] = [];
    for (const m of API_METHODS) {
      const ops = (m.params as { properties?: { ops?: { items: Op } } }).properties?.ops;
      if (!ops) continue;
      seen.push(m.name);
      for (const op of ops.items.oneOf ?? [ops.items])
        expect(op.additionalProperties, m.name).toBe(false);
    }
    for (const name of ['scene', 'vfx', 'post', 'material', 'timeline'])
      expect(seen).toContain(`${name}.apply`);
  });
});
