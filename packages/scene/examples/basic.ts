import {
  buildIndex,
  worldMatrices,
  type Scene,
  createBehaviourRegistry,
  registerBehaviour,
  createBehaviourRunner,
  fixedUpdateBehaviours,
  updateBehaviours,
} from '../src';

export const exampleScene: Scene = {
  version: 3,
  entities: [
    {
      id: 'rig',
      name: 'Rig',
      parent: null,
      transform: { t: [0, 1, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
      actor: { type: 'empty', data: {} },
      components: {},
    },
    {
      id: 'cube',
      name: 'Cube',
      parent: 'rig',
      transform: { t: [2, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
      actor: { type: 'mesh', sub: 'cube', data: { color: [1, 0.5, 0.2] } },
      components: {},
    },
  ],
};

export function runExample(log: (line: string) => void = console.log): number[] {
  const registry = createBehaviourRegistry();
  registerBehaviour(registry, 'mesh', {
    start: (_c, e) => log(`start ${e.id}`),
    fixedUpdate: (_c, e, _m, dt) => log(`fixed ${e.id} dt=${dt}`),
    update: (_c, e, _m, t) => log(`update ${e.id} t=${t}`),
  });
  const runner = createBehaviourRunner(registry, exampleScene, undefined);
  fixedUpdateBehaviours(runner, 1 / 60);
  updateBehaviours(runner, 0.016, 0.016);
  const m = worldMatrices(exampleScene, buildIndex(exampleScene)).get('cube')!;
  return [m[12]!, m[13]!, m[14]!];
}
