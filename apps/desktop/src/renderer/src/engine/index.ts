// App-wide Engine singleton. Created lazily outside React so StrictMode's double
// effects cannot create a second device or loop.
import defaultGlsl from '../fixtures/acceleration-default.glsl?raw';
import defaultModule from '../fixtures/free-acceleration-default.json';
import { type Engine, createEngine } from './engine';
import type { CompiledVfxModule } from '@render-riff/vfx';
import { getAppHost } from '../host/app-host';
import { resolveFreeEffect } from '../host/free-particles-apply';

export { createEngine, type Engine } from './engine';
export type { ApplyResult, EngineStatus, EngineStats, ShaderKind } from './engine';

let engine: Engine | null = null;

export function getEngine(): Engine {
  if (!engine) {
    // G2c: the built-in lane = the default acceleration, compiled at build time
    // (scripts/gen-engine-fixtures.ts), so the particles run before the compiler host answers.
    const r = resolveFreeEffect(defaultGlsl, defaultModule as unknown as CompiledVfxModule);
    if (!r.ok) throw new Error(`built-in free-particles effect: ${r.errors.join('; ')}`);
    engine = createEngine({
      initialLane: { effect: r.effect, post: null },
      host: getAppHost(),
    });
  }
  return engine;
}
