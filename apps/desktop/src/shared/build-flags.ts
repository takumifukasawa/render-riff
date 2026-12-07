/**
 * Dev / test switches that are baked into the renderer bundle at build time. They are honoured
 * by `electron-vite dev` and by an explicit e2e build mode (`electron-vite build --mode e2e`),
 * and forced off in every other production build, so a release can never ship test hooks or
 * the capture dev logger by accident.
 */
export const BUILD_TIME_FLAGS = [
  'VITE_CAPTURE_LOG',
  'VITE_CAPTURE_SCRIPT',
  'VITE_CAPTURE_TARGET',
  'VITE_CAPTURE_RECORD_SECONDS',
  'VITE_CAPTURE_DEBUG_AUTOSHOW',
  'VITE_RENDER_RIFF_TEST_HOOKS',
  'VITE_RENDER_RIFF_SELFTEST',
  'VITE_RENDER_RIFF_MEASURE',
  'VITE_APPLY_METRICS',
  'VITE_COMPILER_SMOKE',
  'VITE_CAPTURE_DECODER_BENCH',
  'VITE_CAMERA_VIEW',
  'VITE_CAMERA_VIEW_AUTOSWITCH_MS',
  'VITE_CAMERA_VIEW_CUBE',
  'VITE_CAMERA_VIEW_DEBUG',
  'VITE_VFX_FREE_ON',
  'VITE_VFX_POINTCLOUD_ON',
  'VITE_VFX_VOXELS_ON',
  'VITE_VFX_TRAILS_ON',
  'VITE_VFX_POINTCLOUDAVOID_ON',
  'VITE_VFX_DEV_EDIT_MS',
  'VITE_FIELD_DEBUG',
  'VITE_FIELD_DEMO',
  'VITE_SPIKE_ONEENGINE',
  'VITE_SPIKE_SCRIPTS',
] as const;

/**
 * R413 (review 4b A5): every `window.<global>` a test / dev hook installs in a renderer page. A
 * production build must not contain an assignment to any of them (scripts/smoke-packaged.sh reads
 * this list; build-flags.test.ts checks it against the renderer sources). Each install is gated by
 * a constant Vite replaces at build time (`import.meta.env.VITE_RENDER_RIFF_TEST_HOOKS` in dot
 * form, `import.meta.env.DEV`), never by bracket access, which the build leaves as a runtime read.
 * (Main's `__renderRiffCompilerHost` is not listed: it is gated at run time by `app.isPackaged`.)
 */
export const TEST_HOOK_GLOBALS = [
  '__renderRiffTest',
  '__renderRiffSceneTab',
  '__renderRiffPlay',
  '__renderRiffGameTab',
  '__renderRiffStage3',
  '__renderRiffField',
  '__renderRiffVfx',
  '__renderRiffSoak',
] as const;

export const E2E_MODE = 'e2e';

/** True when the flags must be ignored for this build. */
export function shouldForceFlagsOff(command: string, mode: string): boolean {
  return command === 'build' && mode !== E2E_MODE;
}

/** Removes the flags from `env` (in place) when they must be ignored; returns the removed names. */
export function stripBuildFlags(
  command: string,
  mode: string,
  env: Record<string, string | undefined>,
): string[] {
  if (!shouldForceFlagsOff(command, mode)) return [];
  const removed: string[] = [];
  for (const k of BUILD_TIME_FLAGS) {
    if (env[k] !== undefined) {
      delete env[k];
      removed.push(k);
    }
  }
  return removed;
}
