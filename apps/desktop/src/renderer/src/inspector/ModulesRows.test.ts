import { createBuiltinModuleRegistry, moduleListOf, applyModuleConfig } from '@render-riff/scene';
import { describe, expect, it } from 'vitest';
import { moduleLine, moduleRowsOf } from './ModulesRows';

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
      'render-riff/remote (plugin): enabled, needs render-riff, render-riff/iphone',
    ]);
  });
});

describe('moduleRowsOf (F5-6)', () => {
  const listOf = (enabled: Record<string, boolean>) => {
    const r = createBuiltinModuleRegistry();
    applyModuleConfig(r, { enabled, notes: [] });
    return moduleListOf(r);
  };
  const project = {
    name: 'project',
    kind: 'project' as const,
    alwaysOn: true,
    state: 'enabled' as const,
    reason: null,
    dependencies: [],
    components: [],
  };

  it('without main: the last load, plugins switchable, built-ins locked', () => {
    const rows = moduleRowsOf(listOf({ 'render-riff/midi': false }), null, true);
    expect(rows.map((r) => [r.info.name, r.on, r.locked !== null, r.restart])).toEqual([
      ['render-riff', true, true, false],
      ['render-riff/vfx', true, true, false],
      ['render-riff/iphone', true, false, false],
      ['render-riff/midi', false, false, false],
      ['render-riff/remote', true, false, false],
    ]);
  });

  it("main's list first, plus what only the scripts know; Restart only while playing and different", () => {
    const applied = [...listOf({}), project];
    const configured = listOf({ 'render-riff/midi': false });
    const playing = moduleRowsOf(applied, configured, true);
    expect(playing.map((r) => r.info.name)).toEqual([
      'render-riff',
      'render-riff/vfx',
      'render-riff/iphone',
      'render-riff/midi',
      'render-riff/remote',
      'project',
    ]);
    expect(playing.filter((r) => r.restart).map((r) => r.info.name)).toEqual(['render-riff/midi']);
    expect(playing.at(-1)!.locked).toMatch(/always on/);
    expect(moduleRowsOf(applied, configured, false).some((r) => r.restart)).toBe(false);
  });
});
