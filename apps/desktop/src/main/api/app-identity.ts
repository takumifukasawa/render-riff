/** render-riff's names in the external API (S1b, decision 0021 F / G). App-specific. */
import type { ApiAppIdentity } from 'app-mcp-bridge/host';

export const RENDER_RIFF_API_IDENTITY = {
  id: 'render-riff',
  displayName: 'Render Riff',
  discoveryKind: 'render-riff-instance',
  socketPrefix: 'rr',
  helloMethod: 'rr.hello',
  env: {
    dir: 'RENDER_RIFF_API',
    endpoint: 'RENDER_RIFF_API_ENDPOINT',
    refuse: 'RENDER_RIFF_API_REFUSE',
    testRun: 'RENDER_RIFF_E2E',
  },
  endpointSwitch: '--render-riff-api',
  startCommand: 'npm run dev:bg',
  startNote: 'background mode',
} as const satisfies ApiAppIdentity;
