// Temp sketch root for e2e apps: a copy of the TRACKED sketches/, so a run never writes the repo
// tree (the app honours RENDER_RIFF_SKETCH_ROOT in unpackaged builds only; run-check.sh fails when
// sketches/ changes). Only git-tracked files are copied: untracked / gitignored files a dev run
// left in the checkout (e.g. sketches/scenes/main.scene.json, an experimental sketches/sdf/) must
// not leak into e2e (F404). Without git the fallback copies everything except sketches/scenes/
// (the generated, gitignored scene folder).
// SC05: the F1 demo (its scene and project scripts) is tracked but left out unless asked for
// (`withDemo`): other specs keep a project without scripts (no script loads, no extra scene).
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultRepoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

/** The F1 demo's tracked paths (repo-relative; a trailing `/` = the folder). The no-git fallback never copies it. */
export const F1_DEMO_PATHS = ['sketches/scenes/f1-demo.scene.json', 'sketches/scripts/f1-demo/'];

const isDemo = (rel: string) =>
  F1_DEMO_PATHS.some((p) => rel === p || (p.endsWith('/') && rel.startsWith(p)));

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
export function seedSketchRoot(
  dir: string,
  repoRoot: string = defaultRepoRoot,
  opts: { withDemo?: boolean } = {},
): string {
  mkdirSync(dir, { recursive: true });
  const tracked = listTrackedSketches(repoRoot);
  if (tracked === null) {
    cpSync(join(repoRoot, 'sketches'), dir, {
      recursive: true,
      filter: (src) => !/[\\/]sketches[\\/](scenes|scripts)([\\/]|$)/.test(src),
    });
    return dir;
  }
  for (const rel of tracked) {
    if (!opts.withDemo && isDemo(rel)) continue;
    const to = join(dir, rel.replace(/^sketches\//, ''));
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(join(repoRoot, rel), to);
  }
  return dir;
}
