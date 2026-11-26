import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveSketchRoot } from './sketch-root';

const base = { userData: '/u', appPath: '/repo/apps/desktop' };
const abs = resolve('/tmp/rr-sketches');

describe('resolveSketchRoot', () => {
  it('dev default is <repo>/sketches', () => {
    expect(resolveSketchRoot({ ...base, packaged: false, env: {} })).toBe(
      join('/repo/apps/desktop', '..', '..', 'sketches'),
    );
  });
  it('an unpackaged build honours RENDER_RIFF_SKETCH_ROOT (absolute only)', () => {
    expect(
      resolveSketchRoot({ ...base, packaged: false, env: { RENDER_RIFF_SKETCH_ROOT: abs } }),
    ).toBe(abs);
    for (const bad of ['', 'relative/dir']) {
      expect(
        resolveSketchRoot({ ...base, packaged: false, env: { RENDER_RIFF_SKETCH_ROOT: bad } }),
      ).toBe(join('/repo/apps/desktop', '..', '..', 'sketches'));
    }
  });
  it('a packaged app keeps userData and ignores the variable', () => {
    expect(
      resolveSketchRoot({ ...base, packaged: true, env: { RENDER_RIFF_SKETCH_ROOT: abs } }),
    ).toBe(join('/u', 'sketches'));
  });
});
