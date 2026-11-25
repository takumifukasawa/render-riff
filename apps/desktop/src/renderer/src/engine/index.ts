// App-wide Engine singleton. Created lazily outside React so StrictMode's double
// effects cannot create a second device or loop.
import defaultComputeWgsl from '../fixtures/acceleration-default.wgsl?raw';
import { installDevToggle } from './dev-toggle';
import { Engine } from './engine';
import { ENGINE_LAYOUT } from './layout';

export { Engine } from './engine';
export type { ApplyResult, EngineStatus, EngineStats, ShaderKind } from './engine';

let engine: Engine | null = null;

export function getEngine(): Engine {
  if (!engine) {
    // The fixture is compiled for the default count (PARTICLE_COUNT is a template const).
    engine = new Engine({
      initialComputeWgsl: defaultComputeWgsl,
      particleCount: ENGINE_LAYOUT.defaultParticleCount,
    });
    if (import.meta.env.DEV) installDevToggle(engine);
  }
  return engine;
}
