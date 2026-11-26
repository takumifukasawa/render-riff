import { describe, expect, it } from 'vitest';
import {
  SharedResourceMismatchError,
  SharedResourceRegistry,
  type SharedBufferDecl,
  type SharedBufferExpect,
} from './shared-resources';

const DECL: SharedBufferDecl = {
  name: 'field.density',
  provider: 'field',
  elements: 32 * 20 * 32,
  elementBytes: 4,
  layout: 'u32 fixed-point density x256',
  version: 1,
  kind: 'storage',
};
const EXPECT: SharedBufferExpect = {
  name: 'field.density',
  elementBytes: 4,
  layout: 'u32 fixed-point density x256',
  version: 1,
  kind: 'storage',
  access: 'read-write',
};
const fakeBuffer = {} as GPUBuffer;

function mismatch(f: () => unknown): SharedResourceMismatchError {
  try {
    f();
  } catch (e) {
    expect(e).toBeInstanceOf(SharedResourceMismatchError);
    return e as SharedResourceMismatchError;
  }
  throw new Error('expected a SharedResourceMismatchError');
}

describe('SharedResourceRegistry', () => {
  it('matches a provider and a user in either registration order', () => {
    const a = new SharedResourceRegistry();
    a.declare(DECL);
    const ua = a.use('vfx:pointcloud', EXPECT);
    expect(ua.get()?.buffer).toBeNull();
    const b = new SharedResourceRegistry();
    const ub = b.use('vfx:pointcloud', EXPECT);
    expect(ub.get()).toBeNull();
    b.declare(DECL);
    expect(ub.get()?.decl.name).toBe('field.density');
  });

  it('provide attaches the buffer and bumps the generation', () => {
    const r = new SharedResourceRegistry();
    r.declare(DECL);
    const u = r.use('x', EXPECT);
    r.provide('field.density', fakeBuffer);
    expect(u.get()).toMatchObject({ buffer: fakeBuffer, generation: 1, elements: DECL.elements });
    r.provide('field.density', fakeBuffer, 100);
    expect(u.get()).toMatchObject({ generation: 2, elements: 100 });
  });

  it('a version mismatch is an error at use() naming both sides', () => {
    const r = new SharedResourceRegistry();
    r.declare(DECL);
    const e = mismatch(() => r.use('vfx:pointcloud', { ...EXPECT, version: 2 }));
    expect(e.resource).toBe('field.density');
    expect(e.message).toContain('version: field provides v1, vfx:pointcloud expects v2');
  });

  it('an element size mismatch is an error at declare() when the user came first', () => {
    const r = new SharedResourceRegistry();
    r.use('vfx:trails', { ...EXPECT, elementBytes: 16 });
    const e = mismatch(() => r.declare(DECL));
    expect(e.message).toContain('elementBytes: field provides 4, vfx:trails expects 16');
    // nothing was declared
    expect(r.get('field.density')).toBeNull();
  });

  it('layout tag, kind and access are compared', () => {
    const r = new SharedResourceRegistry();
    r.declare(DECL);
    expect(mismatch(() => r.use('u', { ...EXPECT, layout: 'f32 density' })).message).toContain(
      'layout: field provides "u32 fixed-point density x256", u expects "f32 density"',
    );
    expect(mismatch(() => r.use('u', { ...EXPECT, kind: 'uniform' })).message).toContain('kind');
    r.declare({ ...DECL, name: 'field.grid', kind: 'uniform', elements: 1, elementBytes: 64 });
    expect(
      mismatch(() =>
        r.use('u', {
          ...EXPECT,
          name: 'field.grid',
          kind: 'uniform',
          elementBytes: 64,
          access: 'write',
        }),
      ).message,
    ).toContain('read only');
  });

  it('minElements is checked at use and at provide (resize)', () => {
    const r = new SharedResourceRegistry();
    r.declare(DECL);
    expect(mismatch(() => r.use('u', { ...EXPECT, minElements: 1e9 })).message).toContain(
      'at least',
    );
    r.use('u', { ...EXPECT, minElements: 1000 });
    expect(mismatch(() => r.provide('field.density', fakeBuffer, 10)).message).toContain(
      'elements: field provides 10',
    );
  });

  it('rejects two providers, malformed declarations and provide before declare', () => {
    const r = new SharedResourceRegistry();
    r.declare(DECL);
    expect(mismatch(() => r.declare({ ...DECL, provider: 'other' })).message).toContain(
      'already provided by field',
    );
    expect(mismatch(() => r.declare({ ...DECL, name: 'nodot' })).message).toContain('name');
    expect(mismatch(() => r.declare({ ...DECL, name: 'a.b', elementBytes: 6 })).message).toContain(
      'multiple of 4',
    );
    expect(mismatch(() => r.provide('nope.x', fakeBuffer)).message).toContain('not declared');
  });

  it('undeclare and release free the name; list() shows users', () => {
    const r = new SharedResourceRegistry();
    const undeclare = r.declare(DECL);
    const u = r.use('vfx:a', EXPECT);
    expect(r.list()).toEqual([{ decl: DECL, users: [{ user: 'vfx:a', access: 'read-write' }] }]);
    u.release();
    expect(r.list()[0]!.users).toEqual([]);
    undeclare();
    expect(r.get('field.density')).toBeNull();
    r.declare({ ...DECL, provider: 'field2' });
  });
});
