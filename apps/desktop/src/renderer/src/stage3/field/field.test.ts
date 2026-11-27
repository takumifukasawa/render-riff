import {
  createSharedResourceRegistry,
  listSharedResources,
  getSharedResource,
} from '@render-riff/gpu-pass';
import { describe, expect, it } from 'vitest';
import { createAppVfxLayer } from '../vfx/vfx-layer';
import { createAppField, fieldActionKey, parseFieldDebugFlag } from './field';
import { getParam } from '@render-riff/params';
import { recenterFromPoseFieldPass } from '@render-riff/field';

const key = (k: string, mods: Partial<KeyboardEvent> = {}) => ({
  key: k,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  ...mods,
});

describe('stage-3 field adapter', () => {
  it('G recentres, H cycles the debug view; not in text fields or with modifiers', () => {
    expect(fieldActionKey(key('g'), false)).toBe('recenter');
    expect(fieldActionKey(key('H'), false)).toBe('cycleDebug');
    expect(fieldActionKey(key('g'), true)).toBeNull();
    expect(fieldActionKey(key('g', { metaKey: true }), false)).toBeNull();
    expect(fieldActionKey(key('c'), false)).toBeNull();
  });

  it('parses VITE_FIELD_DEBUG', () => {
    expect(parseFieldDebugFlag(undefined)).toBeNull();
    expect(parseFieldDebugFlag('nope')).toBeNull();
    expect(parseFieldDebugFlag('both,y,0.3')).toEqual({
      'debug.view': 'both',
      'debug.axis': 'y',
      'debug.position': 0.3,
    });
    expect(parseFieldDebugFlag('slice')).toEqual({ 'debug.view': 'slice' });
  });

  it('field + debug + the avoid demo lane share one registry without mismatches', () => {
    const shared = createSharedResourceRegistry();
    const f = createAppField({ shared, compile: null, pose: () => null });
    createAppVfxLayer({ compile: null, shared });
    const users = listSharedResources(shared).map((r) => [r.decl.name, r.users.map((u) => u.user)]);
    expect(users).toEqual([
      ['field.density', ['field-debug', 'vfx:pointcloudAvoid']],
      ['field.grid', ['field-debug', 'vfx:pointcloudAvoid']],
    ]);
    f.act('cycleDebug');
    expect(getParam(f.pass.params, 'debug.view')).toBe('slice');
    expect(recenterFromPoseFieldPass(f.pass)).toBe(false);
    f.dispose();
    expect(getSharedResource(shared, 'field.density')).toBeNull();
  });
});
