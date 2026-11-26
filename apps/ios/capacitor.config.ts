import type { CapacitorConfig } from '@capacitor/cli';

// Live reload is an explicit dev mode (review sec#4): CAP_SERVER_URL (e.g. http://192.168.0.10:5174, the Mac's Vite
// dev server) is honoured ONLY by `npm run ios:dev:live`, which also sets RR_IOS_LIVE=1. Every other sync / build
// (cap:sync, ios:build:*) uses the bundled dist/ and warns when CAP_SERVER_URL is set, so a shell that still exports it
// can never ship an app that loads remote (cleartext) web content. See apps/ios/README.md.
const live = process.env.RR_IOS_LIVE === '1';
const requested = process.env.CAP_SERVER_URL;
if (requested && !live) {
  console.warn(
    `[capacitor.config] WARNING: CAP_SERVER_URL=${requested} is ignored (bundled dist/ is used). Live reload only via \`npm run ios:dev:live\`.`,
  );
}
const serverUrl = live ? requested : undefined;

const config: CapacitorConfig = {
  appId: 'dev.renderriff.capture',
  appName: 'RenderRiff Capture',
  webDir: 'dist',
  ...(serverUrl ? { server: { url: serverUrl, cleartext: serverUrl.startsWith('http://') } } : {}),
};

export default config;
