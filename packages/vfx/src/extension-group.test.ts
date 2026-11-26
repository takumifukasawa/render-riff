import { describe, expect, it } from 'vitest';
import { generateLaneShaders, EXT_GROUP, SHARED_BINDING_BASE } from './codegen';
import { BUILTIN_EFFECT_LIST } from './effects';
import { resolveEffect } from './schema';
import { TB } from './trails-codegen';

/** Extension group scheme (T308i): group 1 = Trails (bindings < base) + shared (>= base). */
describe('extension bind group (group 1)', () => {
  const storage = (wgsl: string) => (wgsl.match(/var<storage/g) ?? []).length;

  it('Trails bindings stay below the shared-buffer base', () => {
    expect(Math.max(...Object.values(TB))).toBeLessThan(SHARED_BINDING_BASE);
  });

  it.each(BUILTIN_EFFECT_LIST.map((e) => [e.id, e] as const))(
    '%s: post / spawn use at most 8 storage buffers; group 1 bindings do not collide',
    (_id, def) => {
      const s = generateLaneShaders(resolveEffect(def));
      for (const k of ['post', 'spawn'] as const) {
        expect(storage(s[k])).toBeLessThanOrEqual(8);
        const g1 = [
          ...s[k].matchAll(new RegExp(`@group\\(${EXT_GROUP}\\) @binding\\((\\d+)\\)`, 'g')),
        ].map((m) => Number(m[1]));
        expect(new Set(g1).size).toBe(g1.length);
      }
    },
  );
});
