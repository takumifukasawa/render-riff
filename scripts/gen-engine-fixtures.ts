// Regenerate the Engine's WGSL fixtures from the GLSL acceleration fragments.
//
//   npm run build:wasm   # once (dist/ is gitignored)
//   node --experimental-strip-types scripts/gen-engine-fixtures.ts
//
// Until the compiler host (utilityProcess, T04) feeds the renderer, the Engine
// boots and the dev toggle switches between these checked-in WGSL files.
// `fixtures.test.ts` next to them fails when they drift from the compiler.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadShaderCompiler } from '../packages/shader-compiler-wasm/src/index.ts';

const dir = fileURLToPath(new URL('../apps/desktop/src/renderer/src/fixtures/', import.meta.url));
const names = ['acceleration-default', 'acceleration-alt'];

const sc = loadShaderCompiler();
for (const name of names) {
  const glsl = readFileSync(`${dir}${name}.glsl`, 'utf8');
  const r = sc.compile(glsl);
  if (!r.ok || r.wgsl === null) {
    console.error(`${name}.glsl failed to compile:`, JSON.stringify(r.diagnostics, null, 2));
    process.exit(1);
  }
  const header = `// GENERATED from ${name}.glsl by scripts/gen-engine-fixtures.ts. Do not edit.\n`;
  writeFileSync(`${dir}${name}.wgsl`, header + r.wgsl);
  console.log(`wrote ${name}.wgsl`);
}
