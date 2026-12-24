/**
 * Whether main opens the external API endpoint (decision 0021 G):
 *
 * - the app's env variable (`env.endpoint`) = `1` or its switch turns it on (also in the packaged
 *   app; Preferences UI later); `0` turns it off;
 * - otherwise on only in dev runs (`npm run dev` / `dev:bg`: unpackaged + the dev server URL);
 *   e2e / measure runs (built pages, or `env.testRun` = `1`) and the packaged app keep it off unless a
 *   test / the user asks.
 */
import type { ApiAppIdentity } from './identity';

type Env = Readonly<Record<string, string | undefined>>;

export function apiEndpointEnabled(
  app: Pick<ApiAppIdentity, 'env' | 'endpointSwitch'>,
  env: Env,
  argv: readonly string[],
  isPackaged: boolean,
): boolean {
  const flag = env[app.env.endpoint];
  if (flag === '0') return false;
  if (flag === '1' || argv.includes(app.endpointSwitch)) return true;
  if (isPackaged || env[app.env.testRun] === '1') return false;
  return !!env['ELECTRON_RENDERER_URL'];
}

/** `dev` for unpackaged runs, `packaged` for the built app (discovery file, hello). */
export function apiMode(isPackaged: boolean): 'dev' | 'packaged' {
  return isPackaged ? 'packaged' : 'dev';
}
