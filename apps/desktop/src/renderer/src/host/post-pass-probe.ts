/**
 * G5 test hook: a user post pass (render-graph user-post.ts) from WGSL written against the user
 * fragment contract, without the compiler. Used by `graph.addPostPass` (the live host graph),
 * `graph.postProbe` and `graph.dynResProbe`. `postHistoryProbe` (G5P1b, `graph.postHistoryProbe`)
 * runs one pass that reads `prev` frame by frame on a graph built like the host's.
 */
import {
  addGraphPass,
  createRenderGraph,
  destroyGraph,
  readbackGraphTexture,
  runGraphFrame,
  setGraphPassEnabled,
  type GraphPass,
} from '@render-riff/render-graph';
import {
  addPostHistory,
  addPostPass,
  createPostHistories,
  createUserPostPass,
  disposePostHistories,
  movePostPass,
  postHistoryBytes,
  FRAGMENT_ENTRY,
  FRAGMENT_VERTEX_ENTRY,
  fragmentShared,
  USER_FRAGMENT_FORMAT,
  type PostHistories,
  type PostPlace,
} from '@render-riff/render-graph/standard';
import {
  declareHostGraph,
  GRAPH_GRADED,
  GRAPH_SCENE,
  HOST_QUEUES,
  STANDALONE_EXCLUDE,
} from './host-graph';
import { fixedPostSettings } from './post-params';

export type PostPassProbeSpec = PostPlace & {
  id: string;
  wgsl: string;
  params?: number[];
  mix?: number;
  /** G5P1b: the pass reads its previous output. */
  prev?: boolean;
};

export function probePostPass(
  spec: PostPassProbeSpec,
  histories?: PostHistories,
): PostPlace & { pass: GraphPass } {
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
  if (spec.prev && !histories) throw new Error(`post probe ${spec.id}: prev needs histories`);
  const pass = createUserPostPass({
    id: spec.id,
    pipeline,
    ...(params ? { params: () => params } : {}),
    ...(mix === undefined ? {} : { mix: () => mix }),
    ...(spec.prev && histories ? { history: addPostHistory(histories, spec.id) } : {}),
  });
  return { point: spec.point, priority: spec.priority, pass };
}

/** One frame of `postHistoryProbe`. */
export type PostHistoryStep = {
  /** The colour of the whole `scene` (the chain passes 0..1 through unchanged). */
  input: [number, number, number];
  /** Render size (default 256x144). */
  size?: { width: number; height: number };
  activeScale?: number;
  /** The pass is off in this frame. */
  off?: boolean;
  /** Move the pass before this frame. */
  place?: PostPlace;
};

export type PostHistoryProbeResult = {
  /** Per step: RGB of `graded` at (0.25, 0.5) and (0.75, 0.5) of the active rect. */
  left: number[][];
  right: number[][];
  /** Per step: the size read back (= the active rect) and the bytes of the histories. */
  sizes: Array<{ width: number; height: number }>;
  bytes: number[];
};

export async function postHistoryProbe(
  device: GPUDevice,
  format: GPUTextureFormat,
  spec: PostPassProbeSpec,
  steps: PostHistoryStep[],
): Promise<PostHistoryProbeResult> {
  const g = createRenderGraph({ device, queues: HOST_QUEUES });
  const histories = createPostHistories();
  let input: PostHistoryStep['input'] = [0, 0, 0];
  declareHostGraph(g, format, fixedPostSettings({ enabled: false }, { mode: 'none', exposure: 0 }));
  addPostPass(g, probePostPass({ ...spec, prev: true }, histories));
  addGraphPass(g, {
    name: 'history-probe',
    queue: 'transparent',
    writes: [GRAPH_SCENE],
    encode(encoder, ctx) {
      const [r, gr, b] = input;
      encoder
        .beginRenderPass({
          label: 'history probe',
          colorAttachments: [
            {
              view: ctx.resources.texture(GRAPH_SCENE).mip(0),
              loadOp: 'clear',
              storeOp: 'store',
              clearValue: { r, g: gr, b, a: 1 },
            },
          ],
        })
        .end();
    },
  });
  const name = `post:${spec.id}`;
  const out: PostHistoryProbeResult = { left: [], right: [], sizes: [], bytes: [] };
  try {
    for (const [i, s] of steps.entries()) {
      input = s.input;
      if (s.place) movePostPass(g, name, s.place);
      setGraphPassEnabled(g, name, !s.off);
      const view = {
        name: 'history-probe',
        camera: null,
        resolution: s.size ?? { width: 256, height: 144 },
        activeScale: s.activeScale ?? 1,
        exclude: STANDALONE_EXCLUDE,
      };
      runGraphFrame(g, [view], { time: 0, dt: 0, frameIndex: i });
      const rb = await readbackGraphTexture(g, view.name, GRAPH_GRADED);
      const at = (u: number) => {
        const o = (Math.floor(rb.height / 2) * rb.width + Math.floor(rb.width * u)) * 4;
        return [0, 1, 2].map((c) => Number(rb.data[o + c]));
      };
      out.left.push(at(0.25));
      out.right.push(at(0.75));
      out.sizes.push({ width: rb.width, height: rb.height });
      out.bytes.push(postHistoryBytes(histories));
    }
    return out;
  } finally {
    destroyGraph(g);
    disposePostHistories(histories);
  }
}
