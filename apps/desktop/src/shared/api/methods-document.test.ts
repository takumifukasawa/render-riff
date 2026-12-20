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
