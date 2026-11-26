// Writes the deterministic synthetic demo clip (T311) as a .rrclip.
//
//   node scripts/gen-demo-clip.mjs --out /tmp/demo.rrclip [--seconds 10] [--fps 30]
//        [--orientation landscapeLeft|landscapeRight|portrait|portraitUpsideDown]
//
// Source + ground-truth helpers: packages/frame-format/tools/demo-clip.ts. Not committed as a
// binary fixture: 300 frames with 128x96 depth are ~25 MB (> the 2 MB budget); generation takes a
// few seconds and is byte-deterministic.
import console from 'node:console';
import process from 'node:process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { register } from 'tsx/esm/api';

register();
const { generateDemoClip } = await import('../packages/frame-format/tools/demo-clip.ts');

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : def;
};
const out = opt('--out');
if (!out || args.includes('--help')) {
  console.error(
    'usage: node scripts/gen-demo-clip.mjs --out FILE.rrclip [--seconds N] [--fps N] [--orientation O]',
  );
  process.exit(out ? 0 : 2);
}
const bytes = await generateDemoClip({
  seconds: Number(opt('--seconds', 10)),
  fps: Number(opt('--fps', 30)),
  orientation: opt('--orientation', 'landscapeLeft'),
});
mkdirSync(dirname(resolve(out)), { recursive: true });
writeFileSync(out, bytes);
console.log(`demo-clip: wrote ${out} (${(bytes.length / 1024 / 1024).toFixed(1)} MB)`);
