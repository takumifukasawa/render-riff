import { BehaviourRegistry, BehaviourRunner, buildIndex, worldMatrices, type Scene } from '../src';

export const exampleScene: Scene = {
  version: 1,
  entities: [
    {
      id: 'rig',
      name: 'Rig',
      parent: null,
      transform: { t: [0, 1, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
      components: {},
    },
    {
      id: 'cube',
      name: 'Cube',
      parent: 'rig',
      transform: { t: [2, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
      components: { mesh: { primitive: 'cube', color: [1, 0.5, 0.2] } },
    },
  ],
};

export function runExample(log: (line: string) => void = console.log): number[] {
  const registry = new BehaviourRegistry();
  registry.register('mesh', {
    start: (_c, e) => log(`start ${e.id}`),
    fixedUpdate: (_c, e, _m, dt) => log(`fixed ${e.id} dt=${dt}`),
    update: (_c, e, _m, t) => log(`update ${e.id} t=${t}`),
  });
  const runner = new BehaviourRunner(registry, exampleScene, undefined);
  runner.fixedUpdate(1 / 60);
  runner.update(0.016, 0.016);
  const m = worldMatrices(exampleScene, buildIndex(exampleScene)).get('cube')!;
  return [m[12]!, m[13]!, m[14]!];
}
