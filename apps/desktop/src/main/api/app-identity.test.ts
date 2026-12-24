/** The names clients rely on, through the package's functions: where, and when, the API opens. */
import { apiEndpointEnabled, discoveryDir } from 'app-mcp-bridge/host';
import { describe, expect, it } from 'vitest';
import { RENDER_RIFF_API_IDENTITY as APP } from './app-identity';

describe("render-riff's names in the external API (AI01, decision 0021 F / G)", () => {
  it('the discovery directory is fixed per user, overridable by RENDER_RIFF_API', () => {
    expect(discoveryDir(APP, {}, 'darwin', '/h/u')).toBe('/h/u/.render-riff/instances');
    expect(discoveryDir(APP, {}, 'linux', '/h/v')).toBe('/h/v/.render-riff/instances');
    expect(discoveryDir(APP, { LOCALAPPDATA: 'C:\\L' }, 'win32', 'C:\\U')).toMatch(
      /render-riff[\\/]instances$/,
    );
    expect(discoveryDir(APP, { RENDER_RIFF_API: '/x/y' }, 'darwin', '/h/u')).toBe('/x/y');
  });

  it('the endpoint is on in dev runs, off in packaged / e2e unless the env / switch asks', () => {
    const dev = { ELECTRON_RENDERER_URL: 'http://localhost:5173' };
    expect(apiEndpointEnabled(APP, dev, [], false)).toBe(true);
    expect(apiEndpointEnabled(APP, {}, [], false)).toBe(false); // built pages (e2e / measure)
    expect(apiEndpointEnabled(APP, {}, [], true)).toBe(false); // packaged
    expect(apiEndpointEnabled(APP, { ...dev, RENDER_RIFF_E2E: '1' }, [], false)).toBe(false);
    expect(
      apiEndpointEnabled(APP, { RENDER_RIFF_E2E: '1', RENDER_RIFF_API_ENDPOINT: '1' }, [], false),
    ).toBe(true);
    expect(apiEndpointEnabled(APP, { RENDER_RIFF_API_ENDPOINT: '1' }, [], true)).toBe(true);
    expect(apiEndpointEnabled(APP, {}, ['--render-riff-api'], true)).toBe(true);
    expect(apiEndpointEnabled(APP, { ...dev, RENDER_RIFF_API_ENDPOINT: '0' }, [], false)).toBe(
      false,
    );
  });
});
