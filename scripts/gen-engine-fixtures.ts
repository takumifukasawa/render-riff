// Regenerate the Engine's built-in free-particles module (G2c): the default acceleration
// (acceleration-default.glsl) wrapped by `accelerationModuleSource` and compiled with
// `compileVfxModule`, so the Engine boots the `freeParticles` lane before the compiler host answers.
//
//   npm run build:wasm   # once (dist/ is gitignored)
//   npx tsx scripts/gen-engine-fixtures.ts && npx prettier --write apps/desktop/src/renderer/src/fixtures/free-acceleration-default.json
//
// `fixtures.test.ts` next to the output fails when it drifts from the compiler.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadShaderCompiler } from '../packages/shader-compiler-wasm/src/index.ts';
import { accelerationModuleSource } from '../packages/vfx/src/effects/free-particles.ts';

const dir = fileURLToPath(new URL('../apps/desktop/src/renderer/src/fixtures/', import.meta.url));

const sc = loadShaderCompiler();
const glsl = readFileSync(`${dir}acceleration-default.glsl`, 'utf8');
const r = sc.compileVfxModule('acceleration', accelerationModuleSource(glsl));
if (!r.ok || r.wgsl === null) {
  console.error('acceleration-default.glsl failed to compile:', JSON.stringify(r.diagnostics));
  process.exit(1);
}
writeFileSync(`${dir}free-acceleration-default.json`, `${JSON.stringify(r)}\n`);
console.log('wrote free-acceleration-default.json');
