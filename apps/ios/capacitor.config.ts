import type { CapacitorConfig } from '@capacitor/cli';

// Live reload: set CAP_SERVER_URL (e.g. http://192.168.0.10:5174, the Mac's Vite dev server) before
// `npm run cap:sync`. Unset = the bundled dist/ is used. See apps/ios/README.md.
const serverUrl = process.env.CAP_SERVER_URL;

const config: CapacitorConfig = {
  appId: 'dev.renderriff.capture',
  appName: 'RenderRiff Capture',
  webDir: 'dist',
  ...(serverUrl ? { server: { url: serverUrl, cleartext: serverUrl.startsWith('http://') } } : {}),
};

export default config;
