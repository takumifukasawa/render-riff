/**
 * Whether main opens the external API endpoint (decision 0021 G):
 *
 * - env `RENDER_RIFF_API_ENDPOINT=1` or the switch `--render-riff-api` turns it on (also in the
 *   packaged app; Preferences UI later); `RENDER_RIFF_API_ENDPOINT=0` turns it off;
 * - otherwise on only in dev runs (`npm run dev` / `dev:bg`: unpackaged + the dev server URL);
 *   e2e / measure runs (built pages, `RENDER_RIFF_E2E=1`) and the packaged app keep it off unless a
 *   test / the user asks.
 */
type Env = Readonly<Record<string, string | undefined>>;

export const API_SWITCH = '--render-riff-api';

export function apiEndpointEnabled(
  env: Env,
  argv: readonly string[],
  isPackaged: boolean,
): boolean {
  const flag = env['RENDER_RIFF_API_ENDPOINT'];
  if (flag === '0') return false;
  if (flag === '1' || argv.includes(API_SWITCH)) return true;
  if (isPackaged || env['RENDER_RIFF_E2E'] === '1') return false;
  return !!env['ELECTRON_RENDERER_URL'];
}

/** `dev` for unpackaged runs, `packaged` for the built app (discovery file, rr.hello). */
export function apiMode(isPackaged: boolean): 'dev' | 'packaged' {
  return isPackaged ? 'packaged' : 'dev';
}
