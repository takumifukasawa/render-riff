// F405: the e2e build marker must always match what out/ contains.
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MARKER, checkMarker, clearMarker, writeMarker } from './e2e-build-marker.mjs';

function makeApp() {
  const dir = mkdtempSync(join(tmpdir(), 'rr-f405-'));
  mkdirSync(join(dir, 'out/renderer'), { recursive: true });
  writeFileSync(join(dir, 'out/renderer/index.js'), 'bundle');
  return dir;
}
const touch = (file, secondsFromNow) => {
  const t = new Date(Date.now() + secondsFromNow * 1000);
  utimesSync(file, t, t);
};

describe('e2e build marker', () => {
  it('fails when no marker exists', () => {
    const dir = makeApp();
    expect(checkMarker(dir)).toMatch(/npm run build:e2e -w @render-riff\/desktop/);
  });

  it('passes right after the e2e build wrote it', () => {
    const dir = makeApp();
    touch(join(dir, 'out/renderer/index.js'), -5);
    writeMarker(dir);
    expect(checkMarker(dir)).toBeNull();
  });

  it('fails after clear', () => {
    const dir = makeApp();
    writeMarker(dir);
    clearMarker(dir);
    expect(checkMarker(dir)).not.toBeNull();
  });

  it('fails when a later build rewrote out/ but left the marker (the smoke case)', () => {
    const dir = makeApp();
    writeMarker(dir);
    touch(join(dir, 'out/renderer/index.js'), 10);
    expect(checkMarker(dir)).toMatch(/no test hooks/);
  });

  it('ignores the marker file itself when comparing', () => {
    const dir = makeApp();
    touch(join(dir, 'out/renderer/index.js'), -5);
    writeMarker(dir);
    expect(MARKER).toBe('out/.e2e-build');
    expect(checkMarker(dir)).toBeNull();
    rmSync(dir, { recursive: true });
  });
});
