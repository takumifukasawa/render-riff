// App-wide Engine singleton. Created lazily outside React so StrictMode's double
// effects cannot create a second device or loop.
import defaultComputeWgsl from '../fixtures/acceleration-default.wgsl?raw';
import { type Engine, createEngine } from './engine';
import { FREE_LAYOUT } from '@render-riff/vfx';
import { getAppHost } from '../host/app-host';

export { createEngine, type Engine } from './engine';
export type { ApplyResult, EngineStatus, EngineStats, ShaderKind } from './engine';

let engine: Engine | null = null;

export function getEngine(): Engine {
  if (!engine) {
    // The fixture is compiled for the default count (PARTICLE_COUNT is a template const).
    engine = createEngine({
      initialComputeWgsl: defaultComputeWgsl,
      particleCount: FREE_LAYOUT.defaultParticleCount,
      host: getAppHost(),
    });
  }
  return engine;
}
