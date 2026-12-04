/**
 * SV02 development flag (decision 0018 addendum "SV02 look and rollout"): `RENDER_RIFF_ENGINE_GIZMOS=1`
 * in an unpackaged app adds `engineGizmos=1` to both windows' page query, where
 * renderer/src/scene-view/engine-gizmos-flag.ts reads it. Default off; a packaged app ignores it.
 */
export const ENGINE_GIZMOS_ENV = 'RENDER_RIFF_ENGINE_GIZMOS';

/** The page query entries for the flag (empty = off). */
export function engineGizmosQuery(
  env: Readonly<Record<string, string | undefined>>,
  packaged: boolean,
): Record<string, string> {
  return !packaged && env[ENGINE_GIZMOS_ENV] === '1' ? { engineGizmos: '1' } : {};
}
