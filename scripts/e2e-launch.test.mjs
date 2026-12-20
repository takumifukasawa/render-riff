// F408: the e2e launchers start out-e2e/main/index.js and supply the app-path-derived env.
import { describe, expect, it } from 'vitest';
import { e2eLaunchArgs, e2eLaunchEnv } from './e2e-launch.mjs';

describe('e2e launch', () => {
  it('starts the e2e entry, never `.` (the dev output)', () => {
    expect(e2eLaunchArgs('/tmp/ud')).toEqual(['out-e2e/main/index.js', '--user-data-dir=/tmp/ud']);
  });

  it('derives the wasm entry and sketch root from apps/desktop, keeping explicit values', () => {
    const e = e2eLaunchEnv('/r/apps/desktop', {});
    expect(e.RENDER_RIFF_WASM_ENTRY).toBe(
      '/r/packages/shader-compiler-wasm/dist/shader_compiler_wasm.js',
    );
    expect(e.RENDER_RIFF_SKETCH_ROOT).toBe('/r/sketches');
    expect(
      e2eLaunchEnv('/r/apps/desktop', { RENDER_RIFF_SKETCH_ROOT: '/x' }).RENDER_RIFF_SKETCH_ROOT,
    ).toBe('/x');
  });
});
