// Fake iPhone capture server: synthetic RGB-D frames over TCP + Bonjour (`_renderriff._tcp`).
//
//   node scripts/fake-sender.mjs                    # port 47800, 30 fps, Bonjour on
//   node scripts/fake-sender.mjs --no-bonjour --port 47801 --drop-after 90
//   node scripts/fake-sender.mjs --help
//
// Source: packages/frame-format/tools/fake-sender.ts (also used by the capture tests).
import console from 'node:console';
import process from 'node:process';
import { register } from 'tsx/esm/api';

register();
const { main } = await import('../packages/frame-format/tools/fake-sender-cli.ts');
try {
  await main(process.argv.slice(2));
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exit(2);
}
