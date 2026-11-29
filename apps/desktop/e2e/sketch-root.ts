// Temp sketch root for e2e apps: a copy of the TRACKED sketches/, so a run never writes the repo
// tree (the app honours RENDER_RIFF_SKETCH_ROOT in unpackaged builds only; run-check.sh fails when
// sketches/ changes). Only git-tracked files are copied: untracked / gitignored files a dev run
// left in the checkout (e.g. sketches/scenes/main.scene.json, an experimental sketches/sdf/) must
// not leak into e2e (F404). Without git the fallback copies everything except sketches/scenes/
// (the generated, gitignored scene folder).
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultRepoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

/** Tracked files under `sketches/` (repo-relative, forward slashes), or null when git fails. */
export function listTrackedSketches(repoRoot: string): string[] | null {
  try {
    const out = execFileSync('git', ['ls-files', '-z', '--', 'sketches'], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return out.split('\0').filter((p) => p.length > 0);
  } catch {
    return null;
  }
}

/** Seed `dir` (created if missing) from the tracked sketches and return it. */
export function seedSketchRoot(dir: string, repoRoot: string = defaultRepoRoot): string {
  mkdirSync(dir, { recursive: true });
  const tracked = listTrackedSketches(repoRoot);
  if (tracked === null) {
    cpSync(join(repoRoot, 'sketches'), dir, {
      recursive: true,
      filter: (src) => !/[\\/]sketches[\\/]scenes([\\/]|$)/.test(src),
    });
    return dir;
  }
  for (const rel of tracked) {
    const to = join(dir, rel.replace(/^sketches\//, ''));
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(join(repoRoot, rel), to);
  }
  return dir;
}
