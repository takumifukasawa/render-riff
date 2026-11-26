import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BUILD_TIME_FLAGS, shouldForceFlagsOff, stripBuildFlags } from './build-flags';

describe('build-time flags', () => {
  const all = () => Object.fromEntries(BUILD_TIME_FLAGS.map((k) => [k, '1']));

  it('are removed in a production build', () => {
    const env: Record<string, string | undefined> = { ...all(), PATH: '/bin' };
    const removed = stripBuildFlags('build', 'production', env);
    expect(removed.length).toBe(BUILD_TIME_FLAGS.length);
    expect(env).toEqual({ PATH: '/bin' });
  });
  it('are kept for the explicit e2e mode and for dev', () => {
    const env = all();
    expect(stripBuildFlags('build', 'e2e', env)).toEqual([]);
    expect(stripBuildFlags('serve', 'development', env)).toEqual([]);
    expect(Object.keys(env).length).toBe(BUILD_TIME_FLAGS.length);
    expect(shouldForceFlagsOff('build', 'e2e')).toBe(false);
  });
  it('cover every VITE_ switch the renderer reads', () => {
    const root = fileURLToPath(new URL('../renderer/src', import.meta.url));
    const used = new Set<string>();
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) {
          for (const m of readFileSync(p, 'utf8').matchAll(/VITE_[A-Z_]+/g)) used.add(m[0]);
        }
      }
    };
    walk(root);
    used.delete('VITE_CAPTURE_DECODER'); // decoder choice, not a test/dev capability
    expect(used.size).toBeGreaterThan(5);
    for (const k of used) expect(BUILD_TIME_FLAGS).toContain(k);
  });
});
