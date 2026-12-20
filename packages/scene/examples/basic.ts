import {
  buildIndex,
  worldMatrices,
  type Scene,
  createBuiltinModuleRegistry,
  defaultProps,
  defineComponent,
  defineModule,
  Entity,
  moduleState,
  prop,
  propsMeta,
  registerModule,
  setModuleEnabled,
} from '../src';

/** A script: a user-defined component type (decision 0022 A). The runner (SA03) calls `update`. */
export const Spin = defineComponent({
  id: 'spin',
  props: {
    speed: prop.number({ default: 90, min: 0, label: 'Speed (deg/s)' }),
    axis: prop.vec3({ default: [0, 1, 0] }),
    pivot: prop.ref(Entity),
  },
  update(self, ctx) {
    // self.props.speed is a number, self.props.pivot an Entity | null (inferred from the schema)
    void (self.props.speed * ctx.dt);
  },
});

/** The project's scripts form the `project` module (decision 0022 D). */
export const projectModule = defineModule({
  name: 'project',
  dependencies: ['render-riff'],
  components: [Spin],
});

export const exampleScene: Scene = {
  version: 7,
  entities: [
    {
      id: 'rig',
      name: 'Rig',
      parent: null,
      transform: { t: [0, 1, 0], r: [0, 0, 0], s: [1, 1, 1] },
      // an Empty: no primary component (a group / pivot)
      components: [],
    },
    {
      id: 'cube',
      name: 'Cube',
      parent: 'rig',
      // rotation: Euler degrees [x, y, z], order YXZ (scene version 7): turned 45 degrees left
      transform: { t: [2, 0, 0], r: [0, 45, 0], s: [1, 1, 1] },
      // the role is the primary component (scene version 6): a Mesh of kind cube
      components: [{ id: 'c-mesh', type: 'mesh', data: { kind: 'cube', color: [1, 0.5, 0.2] } }],
    },
  ],
};

export function runExample(log: (line: string) => void = console.log): number[] {
  log(`spin defaults ${JSON.stringify(defaultProps(Spin))}`);
  log(
    `spin props ${propsMeta(Spin)
      .map((m) => `${m.key}:${m.kind}`)
      .join(' ')}`,
  );
  const modules = createBuiltinModuleRegistry();
  registerModule(modules, projectModule);
  log(`project ${moduleState(modules, 'project').state}`);
  setModuleEnabled(modules, 'project', false);
  log(`project ${moduleState(modules, 'project').state}`);
  const m = worldMatrices(exampleScene, buildIndex(exampleScene)).get('cube')!;
  return [m[12]!, m[13]!, m[14]!];
}
