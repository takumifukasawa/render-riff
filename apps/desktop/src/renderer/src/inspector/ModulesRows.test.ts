import { createBuiltinModuleRegistry, moduleListOf, applyModuleConfig } from '@render-riff/scene';
import { describe, expect, it } from 'vitest';
import { moduleLine } from './ModulesRows';

describe('moduleLine (SC04)', () => {
  it('names kind, always on, state, the reason and the dependencies', () => {
    const r = createBuiltinModuleRegistry();
    applyModuleConfig(r, { enabled: { 'render-riff/midi': false }, notes: [] });
    const lines = moduleListOf(r).map(moduleLine);
    expect(lines).toEqual([
      'render-riff (built-in, always on): enabled',
      'render-riff/vfx (built-in, always on): enabled, needs render-riff',
      'render-riff/iphone (plugin): enabled, needs render-riff',
      'render-riff/midi (plugin): disabled: disabled in project.json, needs render-riff',
    ]);
  });
});
