/**
 * G5 test hook: a user post pass (render-graph user-post.ts) from WGSL written against the user
 * fragment contract, without the compiler. Used by `graph.addPostPass` (the live host graph),
 * `graph.postProbe` and `graph.dynResProbe`.
 */
import type { GraphPass } from '@render-riff/render-graph';
import {
  createUserPostPass,
  FRAGMENT_ENTRY,
  FRAGMENT_VERTEX_ENTRY,
  fragmentShared,
  USER_FRAGMENT_FORMAT,
  type PostPlace,
} from '@render-riff/render-graph/standard';

export type PostPassProbeSpec = PostPlace & {
  id: string;
  wgsl: string;
  params?: number[];
  mix?: number;
};

export function probePostPass(spec: PostPassProbeSpec): PostPlace & { pass: GraphPass } {
  const pipelines = new WeakMap<GPUDevice, GPURenderPipeline>();
  const pipeline = (device: GPUDevice) => {
    let p = pipelines.get(device);
    if (!p) {
      const { pipelineLayout, vertex } = fragmentShared(device);
      p = device.createRenderPipeline({
        label: `post probe ${spec.id}`,
        layout: pipelineLayout,
        vertex: { module: vertex, entryPoint: FRAGMENT_VERTEX_ENTRY },
        fragment: {
          module: device.createShaderModule({ label: spec.id, code: spec.wgsl }),
          entryPoint: FRAGMENT_ENTRY,
          targets: [{ format: USER_FRAGMENT_FORMAT }],
        },
      });
      pipelines.set(device, p);
    }
    return p;
  };
  const { params, mix } = spec;
  const pass = createUserPostPass({
    id: spec.id,
    pipeline,
    ...(params ? { params: () => params } : {}),
    ...(mix === undefined ? {} : { mix: () => mix }),
  });
  return { point: spec.point, priority: spec.priority, pass };
}
