import { isAbsolute, join } from 'node:path';

/**
 * Dev: `<repo>/sketches` (app path is apps/desktop). Packaged: userData. An unpackaged build
 * (dev / e2e) may redirect the root with RENDER_RIFF_SKETCH_ROOT (the e2e fixtures point it at a
 * temp copy so a run never touches the repo tree); a packaged app ignores the variable.
 */
export function resolveSketchRoot(opts: {
  packaged: boolean;
  userData: string;
  appPath: string;
  env: Record<string, string | undefined>;
}): string {
  if (opts.packaged) return join(opts.userData, 'sketches');
  const override = opts.env['RENDER_RIFF_SKETCH_ROOT'];
  if (override !== undefined && override !== '' && isAbsolute(override)) return override;
  return join(opts.appPath, '..', '..', 'sketches');
}
