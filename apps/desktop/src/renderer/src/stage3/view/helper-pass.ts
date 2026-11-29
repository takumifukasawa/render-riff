/**
 * Editor-only helpers (V401, decision 0015 Q40): the helper grid, the world axes and the capture
 * frustum. Drawn ONLY in the Scene view, AFTER post and encode (graph queue `hud`, straight into
 * the display-referred `encoded` target), so bloom / tonemap / grade never touch them and the
 * Game view / output never show them. Lines are depth-tested (no write) against the view's own
 * `depth`, so real foreground hides them. Switched off by the scene view's Gizmos setting.
 * Plain data + functions.
 */
import { GRAPH_DEPTH, GRAPH_ENCODED } from '../../host/host-graph';
import type { GraphPass, PassContext } from '@render-riff/render-graph';
import type { Stage3Inputs } from '@render-riff/render-graph/standard';
import type { Intrinsics } from '../camera/conventions';
import type { CameraFrame } from '../camera/camera-rig';
import type { Mat4 } from '../camera/mat4';
import {
  addAxes,
  addFrustum,
  addEditorGrid,
  createLineBuilder,
  LINE_VERTEX_FLOATS,
  toFloat32LineBuilder,
  vertexCountLineBuilder,
} from './geometry';
import { GRID } from './editor-palette';
import { LINES_SRGB_WGSL } from './shaders';

export const HELPER_PASS = 'scene-helpers';
/** The graph queue after `encode`: depth-less HUD queue; this pass reads `depth` anyway. */
export const HELPER_QUEUE = 'hud';
const MAX_LINE_VERTICES = 2048;

export type HelperLinesInput = {
  /** The Scene view's Gizmos toggle. */
  gizmos: boolean;
  /** The capture source entity is on (frustum). */
  capture: boolean;
  /** Latest capture pose / intrinsics (null before the first capture frame). */
  pose: Mat4 | null;
  intrinsics: Intrinsics | null;
};

/** The helper lines as vertices [x y z r g b a]: grid, axes, frustum (when there is a capture). */
export function buildHelperLines(i: HelperLinesInput): {
  data: Float32Array;
  vertexCount: number;
} {
  if (!i.gizmos) return { data: new Float32Array(0), vertexCount: 0 };
  const lb = createLineBuilder();
  addEditorGrid(lb);
  addAxes(lb, 1, GRID.half);
  if (i.capture && i.pose && i.intrinsics) addFrustum(lb, i.pose, i.intrinsics, 1);
  const vertexCount = Math.min(MAX_LINE_VERTICES, vertexCountLineBuilder(lb));
  return {
    data: toFloat32LineBuilder(lb).subarray(0, vertexCount * LINE_VERTEX_FLOATS),
    vertexCount,
  };
}

/** The rgba of each vertex (tests). */
export function helperVertexColors(data: Float32Array): number[][] {
  const out: number[][] = [];
  for (let v = 0; v < data.length; v += LINE_VERTEX_FLOATS)
    out.push([data[v + 3]!, data[v + 4]!, data[v + 5]!, data[v + 6]!]);
  return out;
}

export type HelperPassInputs = {
  /** Scene view name(s) the pass runs in. */
  views: readonly string[];
  gizmos(): boolean;
  capture(): boolean;
  intrinsics(): Intrinsics | null;
};

const BLEND: GPUBlendState = {
  color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
};

export function createHelperPass(o: HelperPassInputs): GraphPass<Stage3Inputs<CameraFrame> | null> {
  const s = {
    device: null as GPUDevice | null,
    pipelines: new Map<string, GPURenderPipeline>(),
    buf: null as GPUBuffer | null,
    group: null as { cam: GPUBuffer; pipeline: GPURenderPipeline; g: GPUBindGroup } | null,
    count: 0,
  };
  const reset = (device: GPUDevice | null) => {
    s.buf?.destroy();
    s.buf = null;
    s.pipelines.clear();
    s.group = null;
    s.device = device;
  };
  type Ctx = PassContext<Stage3Inputs<CameraFrame> | null>;
  return {
    name: HELPER_PASS,
    queue: HELPER_QUEUE,
    reads: [GRAPH_DEPTH, GRAPH_ENCODED],
    writes: [GRAPH_ENCODED],
    views: o.views,
    prepare(ctx: Ctx) {
      s.count = 0;
      const cam = ctx.view.camera;
      if (!cam) return;
      if (s.device !== ctx.device) reset(ctx.device);
      s.buf ??= ctx.device.createBuffer({
        label: 'scene helpers',
        size: MAX_LINE_VERTICES * LINE_VERTEX_FLOATS * 4,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
      const lines = buildHelperLines({
        gizmos: o.gizmos(),
        capture: o.capture() && cam.cam.hasCapture,
        pose: cam.cam.captureCameraToWorld,
        intrinsics: o.intrinsics(),
      });
      s.count = lines.vertexCount;
      if (s.count > 0)
        ctx.device.queue.writeBuffer(s.buf, 0, lines.data as Float32Array<ArrayBuffer>);
    },
    encode(encoder, ctx: Ctx) {
      const cam = ctx.view.camera;
      if (!cam || s.count === 0 || !s.buf) return;
      const color = ctx.resources.texture(GRAPH_ENCODED);
      const depth = ctx.resources.texture(GRAPH_DEPTH);
      const key = `${color.format}/${depth.format}`;
      let pipeline = s.pipelines.get(key);
      if (!pipeline) {
        const mod = ctx.device.createShaderModule({
          label: 'scene helpers',
          code: LINES_SRGB_WGSL,
        });
        pipeline = ctx.device.createRenderPipeline({
          label: 'scene helpers',
          layout: 'auto',
          vertex: {
            module: mod,
            entryPoint: 'vs',
            buffers: [
              {
                arrayStride: LINE_VERTEX_FLOATS * 4,
                attributes: [
                  { shaderLocation: 0, offset: 0, format: 'float32x3' },
                  { shaderLocation: 1, offset: 12, format: 'float32x4' },
                ],
              },
            ],
          },
          fragment: {
            module: mod,
            entryPoint: 'fs',
            targets: [{ format: color.format, blend: BLEND }],
          },
          primitive: { topology: 'line-list' },
          depthStencil: { format: depth.format, depthWriteEnabled: false, depthCompare: 'less' },
        });
        s.pipelines.set(key, pipeline);
        s.group = null;
      }
      if (!s.group || s.group.cam !== cam.cameraBuffer || s.group.pipeline !== pipeline)
        s.group = {
          cam: cam.cameraBuffer,
          pipeline,
          g: ctx.device.createBindGroup({
            layout: pipeline.getBindGroupLayout(0),
            entries: [{ binding: 0, resource: { buffer: cam.cameraBuffer } }],
          }),
        };
      const rp = encoder.beginRenderPass({
        label: 'scene helpers',
        colorAttachments: [{ view: color.mip(0), loadOp: 'load', storeOp: 'store' }],
        depthStencilAttachment: { view: depth.mip(0), depthReadOnly: true },
      });
      rp.setPipeline(pipeline);
      rp.setBindGroup(0, s.group.g);
      rp.setVertexBuffer(0, s.buf);
      rp.draw(s.count);
      rp.end();
    },
    destroy() {
      reset(null);
    },
  };
}
