// SC04 (decision 0022 D): the enabled state of the modules from project.json, and the module list.
import { describe, expect, it } from 'vitest';
import {
  applyModuleConfig,
  createBuiltinModuleRegistry,
  defineModule,
  moduleListOf,
  parseModuleConfig,
  registerModule,
} from './index';

describe('parseModuleConfig', () => {
  it('reads { name: { enabled } } entries', () => {
    const c = parseModuleConfig({
      'render-riff/midi': { enabled: false },
      'render-riff/iphone': { enabled: true },
    });
    expect(c.enabled).toEqual({ 'render-riff/midi': false, 'render-riff/iphone': true });
    expect(c.notes).toEqual([]);
  });
  it('absent is fine; a non-object or a bad entry is a note and is skipped', () => {
    expect(parseModuleConfig(undefined)).toEqual({ enabled: {}, notes: [] });
    expect(parseModuleConfig([1]).notes[0]).toMatch(/modules.*object/);
    const c = parseModuleConfig({ 'render-riff/midi': { enabled: 'no' }, 'render-riff/iphone': 3 });
    expect(c.enabled).toEqual({});
    expect(c.notes).toHaveLength(2);
    expect(c.notes[0]).toMatch(/render-riff\/midi.*enabled.*boolean/);
  });
});

describe('applyModuleConfig', () => {
  it('disables a plugin, and its dependents follow', () => {
    const r = createBuiltinModuleRegistry();
    registerModule(
      r,
      defineModule({ name: 'render-riff/extra', dependencies: ['render-riff/midi'] }),
      {
        builtin: true,
      },
    );
    const notes = applyModuleConfig(r, { enabled: { 'render-riff/midi': false }, notes: [] });
    expect(notes).toEqual([]);
    const list = moduleListOf(r);
    expect(list.find((m) => m.name === 'render-riff/midi')).toMatchObject({
      state: 'disabled',
      reason: 'disabled in project.json',
    });
    expect(list.find((m) => m.name === 'render-riff/extra')).toMatchObject({
      state: 'dependency-disabled',
      reason: 'dependency render-riff/midi is disabled',
    });
    expect(list.find((m) => m.name === 'render-riff/iphone')!.state).toBe('enabled');
  });
  it('a module missing from the config is on again (the line was deleted)', () => {
    const r = createBuiltinModuleRegistry();
    applyModuleConfig(r, { enabled: { 'render-riff/midi': false }, notes: [] });
    applyModuleConfig(r, { enabled: {}, notes: [] });
    expect(moduleListOf(r).every((m) => m.state === 'enabled')).toBe(true);
  });
  it('an always-on or unknown module is ignored with a note', () => {
    const r = createBuiltinModuleRegistry();
    const notes = applyModuleConfig(r, {
      enabled: { 'render-riff': false, 'render-riff/vfx': false, 'render-riff/nope': false },
      notes: ['bad entry'],
    });
    expect(notes).toEqual([
      'bad entry',
      'project.json modules: render-riff is always on and cannot be disabled (ignored)',
      'project.json modules: render-riff/vfx is always on and cannot be disabled (ignored)',
      'project.json modules: unknown module render-riff/nope (ignored)',
    ]);
    expect(moduleListOf(r).every((m) => m.state === 'enabled')).toBe(true);
  });
});

describe('moduleListOf', () => {
  it('names the kind, always-on, dependencies and the components of each module', () => {
    const r = createBuiltinModuleRegistry();
    const list = moduleListOf(r);
    expect(list.map((m) => m.name)).toEqual([
      'render-riff',
      'render-riff/vfx',
      'render-riff/iphone',
      'render-riff/midi',
    ]);
    expect(list[0]).toMatchObject({ kind: 'built-in', alwaysOn: true, dependencies: [] });
    expect(list[2]).toMatchObject({
      kind: 'plugin',
      alwaysOn: false,
      dependencies: ['render-riff'],
      components: ['iphoneCamera'],
      state: 'enabled',
      reason: null,
    });
  });
  it('the project module is kind project', () => {
    const r = createBuiltinModuleRegistry();
    registerModule(r, defineModule({ name: 'project', dependencies: ['render-riff'] }));
    expect(moduleListOf(r).at(-1)).toMatchObject({ name: 'project', kind: 'project' });
  });
});

describe('scriptWarn (SC04)', () => {
  it('goes to console.warn and to the installed sink; a throwing sink is ignored', async () => {
    const { scriptWarn, setScriptWarnSink } = await import('./script-warn');
    const got: string[] = [];
    setScriptWarnSink((m) => got.push(m));
    scriptWarn('one');
    setScriptWarnSink(() => {
      throw new Error('boom');
    });
    expect(() => scriptWarn('two')).not.toThrow();
    setScriptWarnSink(null);
    scriptWarn('three');
    expect(got).toEqual(['one']);
  });
});
