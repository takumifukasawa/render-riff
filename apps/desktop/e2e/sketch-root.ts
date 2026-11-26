// Temp sketch root for e2e apps: a copy of the tracked sketches/, so a run never writes the repo
// tree (the app honours RENDER_RIFF_SKETCH_ROOT in unpackaged builds only; run-check.sh fails when
// sketches/ changes).
import { cpSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoSketches = resolve(dirname(fileURLToPath(import.meta.url)), '../../../sketches');

/** Seed `dir` (created if missing) from the tracked sketches and return it. */
export function seedSketchRoot(dir: string): string {
  mkdirSync(dir, { recursive: true });
  cpSync(repoSketches, dir, { recursive: true });
  return dir;
}
