import { describe, expect, it } from 'vitest';
import {
  createModuleGate,
  inactiveModulesOf,
  moduleGateActive,
  onModuleGateChange,
  setModuleGateConfig,
} from './module-gate';

describe('inactiveModulesOf (decision 0042 §5)', () => {
  it('has every plugin on when settings.modules is absent', () => {
    expect(inactiveModulesOf(undefined)).toEqual([]);
  });
  it('lists a disabled plugin', () => {
    // F5-7: render-riff/remote depends on the iPhone plugin, so it is off with it
    expect(inactiveModulesOf({ 'render-riff/iphone': { enabled: false } })).toEqual([
      'render-riff/iphone',
      'render-riff/remote',
    ]);
  });
  it('ignores an always-on module and a malformed entry', () => {
    expect(
      inactiveModulesOf({ 'render-riff/vfx': { enabled: false }, 'render-riff/midi': 'off' }),
    ).toEqual([]);
  });
});

describe('module gate', () => {
  it('notifies on the first read, then only on a change', () => {
    const g = createModuleGate();
    const seen: string[][] = [];
    onModuleGateChange(g, (i) => seen.push([...i]));
    expect(moduleGateActive(g, 'render-riff/iphone')).toBe(true);
    setModuleGateConfig(g, undefined);
    setModuleGateConfig(g, {});
    setModuleGateConfig(g, { 'render-riff/iphone': { enabled: false } });
    setModuleGateConfig(g, { 'render-riff/iphone': { enabled: false } });
    expect(seen).toEqual([[], ['render-riff/iphone', 'render-riff/remote']]);
    expect(moduleGateActive(g, 'render-riff/iphone')).toBe(false);
  });
});
