import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  BUILD_TIME_FLAGS,
  TEST_HOOK_GLOBALS,
  shouldForceFlagsOff,
  stripBuildFlags,
} from './build-flags';

/** Every non-test renderer source: [path, text]. */
function rendererSources(): Array<[string, string]> {
  const root = fileURLToPath(new URL('../renderer/src', import.meta.url));
  const out: Array<[string, string]> = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name))
        out.push([p, readFileSync(p, 'utf8')]);
    }
  };
  walk(root);
  return out;
}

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

  it('list every test-hook global a renderer page installs (R413, review 4b A5)', () => {
    const installed = new Set<string>();
    for (const [, text] of rendererSources())
      for (const m of text.matchAll(/window\.(__renderRiff\w+)\s*=[^=]/g)) installed.add(m[1]!);
    expect(installed.size).toBeGreaterThan(3);
    expect([...installed].sort()).toEqual([...TEST_HOOK_GLOBALS].sort());
  });
  it('read the test-hook switches in the dot form the build replaces (R413, review 4b A5)', () => {
    const bracket =
      /import\.meta\.env\[['"](VITE_RENDER_RIFF_TEST_HOOKS|VITE_RENDER_RIFF_SELFTEST)['"]\]/;
    const bad = rendererSources()
      .filter(([, text]) => bracket.test(text))
      .map(([p]) => p);
    expect(bad).toEqual([]);
  });
});
