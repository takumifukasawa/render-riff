import { describe, expect, it } from 'vitest';
import {
  SharedResourceMismatchError,
  type SharedBufferDecl,
  type SharedBufferExpect,
  createSharedResourceRegistry,
  declareSharedResource,
  acquireSharedResource,
  provideSharedResource,
  getSharedResource,
  listSharedResources,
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
    const a = createSharedResourceRegistry();
    declareSharedResource(a, DECL);
    const ua = acquireSharedResource(a, 'vfx:pointcloud', EXPECT);
    expect(ua.get()?.buffer).toBeNull();
    const b = createSharedResourceRegistry();
    const ub = acquireSharedResource(b, 'vfx:pointcloud', EXPECT);
    expect(ub.get()).toBeNull();
    declareSharedResource(b, DECL);
    expect(ub.get()?.decl.name).toBe('field.density');
  });

  it('provide attaches the buffer and bumps the generation', () => {
    const r = createSharedResourceRegistry();
    declareSharedResource(r, DECL);
    const u = acquireSharedResource(r, 'x', EXPECT);
    provideSharedResource(r, 'field.density', fakeBuffer);
    expect(u.get()).toMatchObject({ buffer: fakeBuffer, generation: 1, elements: DECL.elements });
    provideSharedResource(r, 'field.density', fakeBuffer, 100);
    expect(u.get()).toMatchObject({ generation: 2, elements: 100 });
  });

  it('a version mismatch is an error at use() naming both sides', () => {
    const r = createSharedResourceRegistry();
    declareSharedResource(r, DECL);
    const e = mismatch(() => acquireSharedResource(r, 'vfx:pointcloud', { ...EXPECT, version: 2 }));
    expect(e.resource).toBe('field.density');
    expect(e.message).toContain('version: field provides v1, vfx:pointcloud expects v2');
  });

  it('an element size mismatch is an error at declare() when the user came first', () => {
    const r = createSharedResourceRegistry();
    acquireSharedResource(r, 'vfx:trails', { ...EXPECT, elementBytes: 16 });
    const e = mismatch(() => declareSharedResource(r, DECL));
    expect(e.message).toContain('elementBytes: field provides 4, vfx:trails expects 16');
    // nothing was declared
    expect(getSharedResource(r, 'field.density')).toBeNull();
  });

  it('layout tag, kind and access are compared', () => {
    const r = createSharedResourceRegistry();
    declareSharedResource(r, DECL);
    expect(
      mismatch(() => acquireSharedResource(r, 'u', { ...EXPECT, layout: 'f32 density' })).message,
    ).toContain('layout: field provides "u32 fixed-point density x256", u expects "f32 density"');
    expect(
      mismatch(() => acquireSharedResource(r, 'u', { ...EXPECT, kind: 'uniform' })).message,
    ).toContain('kind');
    declareSharedResource(r, {
      ...DECL,
      name: 'field.grid',
      kind: 'uniform',
      elements: 1,
      elementBytes: 64,
    });
    expect(
      mismatch(() =>
        acquireSharedResource(r, 'u', {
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
    const r = createSharedResourceRegistry();
    declareSharedResource(r, DECL);
    expect(
      mismatch(() => acquireSharedResource(r, 'u', { ...EXPECT, minElements: 1e9 })).message,
    ).toContain('at least');
    acquireSharedResource(r, 'u', { ...EXPECT, minElements: 1000 });
    expect(
      mismatch(() => provideSharedResource(r, 'field.density', fakeBuffer, 10)).message,
    ).toContain('elements: field provides 10');
  });

  it('rejects two providers, malformed declarations and provide before declare', () => {
    const r = createSharedResourceRegistry();
    declareSharedResource(r, DECL);
    expect(
      mismatch(() => declareSharedResource(r, { ...DECL, provider: 'other' })).message,
    ).toContain('already provided by field');
    expect(mismatch(() => declareSharedResource(r, { ...DECL, name: 'nodot' })).message).toContain(
      'name',
    );
    expect(
      mismatch(() => declareSharedResource(r, { ...DECL, name: 'a.b', elementBytes: 6 })).message,
    ).toContain('multiple of 4');
    expect(mismatch(() => provideSharedResource(r, 'nope.x', fakeBuffer)).message).toContain(
      'not declared',
    );
  });

  it('undeclare and release free the name; list() shows users', () => {
    const r = createSharedResourceRegistry();
    const undeclare = declareSharedResource(r, DECL);
    const u = acquireSharedResource(r, 'vfx:a', EXPECT);
    expect(listSharedResources(r)).toEqual([
      { decl: DECL, users: [{ user: 'vfx:a', access: 'read-write' }] },
    ]);
    u.release();
    expect(listSharedResources(r)[0]!.users).toEqual([]);
    undeclare();
    expect(getSharedResource(r, 'field.density')).toBeNull();
    declareSharedResource(r, { ...DECL, provider: 'field2' });
  });
});
