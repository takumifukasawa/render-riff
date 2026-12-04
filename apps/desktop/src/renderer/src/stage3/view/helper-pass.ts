/**
 * Editor-only helpers (V401, decision 0015 Q40): the helper grid, the world axes and the capture
 * frustum; SV02b (decision 0018 addendum "SV02 look and rollout"): + the light / camera helpers
 * and ghost frustums of the editor's Scene view parts (development flag RENDER_RIFF_ENGINE_GIZMOS,
 * scene-view/scene-view-parts.ts, computed with the camera about to be used); SV02c: + the actor
 * icons (icon-billboard.ts: atlas quads at the editor's icon layout, constant size, on top of
 * everything the pass draws, never depth-tested: the G401 pick rule). Drawn ONLY in the
 * Scene view, AFTER post and encode (graph queue `hud`, straight into the display-referred
 * `encoded` target), so bloom / tonemap / grade never touch them and the Game view / output never
 * show them. Every line goes through the anti-aliased line renderer (line-renderer.ts: screen-space
 * quads, width in CSS px); depth-tested lines (no write) are hidden by the view's own `depth`
 * (real foreground), the always-on-top ones are drawn over it. Switched off by the scene view's
 * Gizmos setting. Plain data + functions.
 */
import { GRAPH_DEPTH, GRAPH_ENCODED } from '../../host/host-graph';
import type { GraphPass, PassContext } from '@render-riff/render-graph';
import type { Stage3Inputs } from '@render-riff/render-graph/standard';
import type { SceneViewLine } from '../../scene-view/scene-view-parts';
import type { Intrinsics } from '../camera/conventions';
import type { CameraFrame } from '../camera/camera-rig';
import type { Mat4 } from '../camera/mat4';
import {
  addAxes,
  addFrustum,
  addEditorGrid,
  createLineBuilder,
  LINE_VERTEX_FLOATS,
  type LineBuilder,
} from './geometry';
import { GRID, rgbaOf, type PaletteKey } from './editor-palette';
import {
  expandLines,
  LINE_QUAD_FLOATS,
  type LineRgba,
  type LineSegment,
  type LineV3,
} from './line-renderer';
import {
  createIconAtlasLayout,
  expandIcons,
  iconAtlasScale,
  ICON_VERTEX_FLOATS,
  rasterizeIconAtlas,
  type IconAtlasLayout,
  type IconBillboard,
} from './icon-billboard';
import { AA_LINES_WGSL, ICONS_WGSL } from './shaders';

export const HELPER_PASS = 'scene-helpers';
/** The graph queue after `encode`: depth-less HUD queue; this pass reads `depth` anyway. */
export const HELPER_QUEUE = 'hud';

/** Line widths (CSS px) of the helper pass's own lines and the editor's helpers. */
export const HELPER_WIDTH = {
  gridMinor: 1,
  gridMajor: 1.25,
  axes: 1.5,
  frustum: 1.5,
  /** A light / camera helper. */
  helper: 1.5,
  /** The selected light's helper, the live and the Main Camera frustums. */
  strong: 2,
} as const;
/** The dashed helpers' pattern (CSS px; the 2D overlay's [5, 4]). */
export const HELPER_DASH = { on: 5, off: 4 } as const;

export type HelperLinesInput = {
  /** The Scene view's Gizmos toggle. */
  gizmos: boolean;
  /** The capture source entity is on (frustum). */
  capture: boolean;
  /** Latest capture pose / intrinsics (null before the first capture frame). */
  pose: Mat4 | null;
  intrinsics: Intrinsics | null;
};

const sameRgba = (a: LineRgba, b: LineRgba) => a.every((c, k) => Math.abs(c - b[k]!) < 1e-6);

/** A line-list builder's vertex pairs as depth-tested segments; `width` picks each one's width. */
function segmentsOf(b: LineBuilder, width: (c: LineRgba) => number, out: LineSegment[]): void {
  const d = b.data;
  const F = LINE_VERTEX_FLOATS;
  for (let v = 0; v + 2 * F <= d.length; v += 2 * F) {
    const color: LineRgba = [d[v + 3]!, d[v + 4]!, d[v + 5]!, d[v + 6]!];
    out.push({
      a: [d[v]!, d[v + 1]!, d[v + 2]!],
      b: [d[v + F]!, d[v + F + 1]!, d[v + F + 2]!],
      color,
      widthPx: width(color),
      depthTest: true,
    });
  }
}

/** The helper pass's own lines: grid, world axes, the capture frustum (when there is a capture). */
export function helperSegments(i: HelperLinesInput): LineSegment[] {
  if (!i.gizmos) return [];
  const out: LineSegment[] = [];
  const grid = createLineBuilder();
  addEditorGrid(grid);
  const major = rgbaOf('gridMajor');
  segmentsOf(
    grid,
    (c) => (sameRgba(c, major) ? HELPER_WIDTH.gridMajor : HELPER_WIDTH.gridMinor),
    out,
  );
  const axes = createLineBuilder();
  addAxes(axes, 1, GRID.half);
  segmentsOf(axes, () => HELPER_WIDTH.axes, out);
  if (i.capture && i.pose && i.intrinsics) {
    const f = createLineBuilder();
    addFrustum(f, i.pose, i.intrinsics, 1);
    segmentsOf(f, () => HELPER_WIDTH.frustum, out);
  }
  return out;
}

/** The rgba of each vertex of a line-list builder's data (tests). */
export function helperVertexColors(data: Float32Array): number[][] {
  const out: number[][] = [];
  for (let v = 0; v < data.length; v += LINE_VERTEX_FLOATS)
    out.push([data[v + 3]!, data[v + 4]!, data[v + 5]!, data[v + 6]!]);
  return out;
}

/** The editor palette key of each helper colour key (gizmo-draw.ts `HELPER_COLOR`). */
const HELPER_PALETTE: Record<SceneViewLine['color'], PaletteKey> = {
  light: 'light',
  lightSelected: 'selection',
  camera: 'camera',
  cameraLive: 'cameraLive',
  cameraMain: 'cameraMain',
  ghost: 'ghost',
};

/** SV02b: a Scene view helper (SV02a part list) as the line renderer draws it. */
export function sceneViewLineSegment(l: SceneViewLine): LineSegment {
  const strong =
    l.color === 'cameraLive' || l.color === 'cameraMain' || l.color === 'lightSelected';
  const [r, g, b] = rgbaOf(HELPER_PALETTE[l.color]);
  return {
    a: l.a as LineV3,
    b: l.b as LineV3,
    color: [r, g, b, l.alpha],
    widthPx: strong ? HELPER_WIDTH.strong : HELPER_WIDTH.helper,
    dash: l.dashed ? HELPER_DASH : null,
    depthTest: l.depth === 'test',
    arrow: l.arrow,
  };
}

/** What the Scene view adds to a frame drawn with a camera (SV02b / SV02c). */
export type HelperFrame = {
  /** Render px per CSS px of the picture (line widths are CSS px). */
  pxPerCss: number;
  /** The editor's helpers (light / camera helpers, ghost frustums); empty with the flag off. */
  lines: readonly SceneViewLine[];
  /** SV02c: the actor icons at the editor's layout (far to near); empty with the flag off. */
  icons?: readonly IconBillboard[];
  /** SV02c: the picture's CSS size the icon layouts are measured in (null: unknown, no icons). */
  viewport?: { width: number; height: number } | null;
};

export type HelperPassInputs = {
  /** Scene view name(s) the pass runs in. */
  views: readonly string[];
  gizmos(): boolean;
  capture(): boolean;
  intrinsics(): Intrinsics | null;
  /**
   * SV02b: the editor parts for the frame about to be drawn with `cam` (the Scene view's camera
   * of this frame). Absent: no editor helpers, 1 render px per CSS px.
   */
  frame?: (cam: CameraFrame) => HelperFrame;
};

/** Every line of one Scene view frame: the pass's own (grid, axes, frustum) + the editor's. */
export function helperFrameSegments(
  own: HelperLinesInput,
  editor: readonly SceneViewLine[],
): LineSegment[] {
  if (!own.gizmos) return [];
  const out = helperSegments(own);
  for (const l of editor) out.push(sceneViewLineSegment(l));
  return out;
}

const BLEND: GPUBlendState = {
  color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
};

/** SV02c: the icon atlas on a device, rebuilt when the picture's px per CSS px changes. */
type IconGpu = {
  layout: IconAtlasLayout;
  texture: GPUTexture;
  /** The bind group and the pipeline it was made for (`layout: 'auto'` layouts are per pipeline). */
  bind: GPUBindGroup | null;
  bindFor: GPURenderPipeline | null;
};

export function createHelperPass(o: HelperPassInputs): GraphPass<Stage3Inputs<CameraFrame> | null> {
  const s = {
    device: null as GPUDevice | null,
    pipelines: new Map<string, GPURenderPipeline>(),
    buf: null as GPUBuffer | null,
    cpu: new Float32Array(0) as Float32Array<ArrayBuffer>,
    tested: 0,
    always: 0,
    // SV02c: the icons
    icon: null as IconGpu | null,
    iconSampler: null as GPUSampler | null,
    iconBuf: null as GPUBuffer | null,
    iconCpu: new Float32Array(0) as Float32Array<ArrayBuffer>,
    icons: 0,
  };
  const reset = (device: GPUDevice | null) => {
    s.buf?.destroy();
    s.buf = null;
    s.iconBuf?.destroy();
    s.iconBuf = null;
    s.icon?.texture.destroy();
    s.icon = null;
    s.iconSampler = null;
    s.pipelines.clear();
    s.device = device;
  };
  const pipelineOf = (
    device: GPUDevice,
    color: GPUTextureFormat,
    depth: GPUTextureFormat,
    test: boolean,
  ): GPURenderPipeline => {
    const key = `${color}/${depth}/${test ? 'test' : 'always'}`;
    let p = s.pipelines.get(key);
    if (p) return p;
    const mod = device.createShaderModule({ label: 'scene helpers', code: AA_LINES_WGSL });
    p = device.createRenderPipeline({
      label: `scene helpers (${test ? 'depth-tested' : 'on top'})`,
      layout: 'auto',
      vertex: {
        module: mod,
        entryPoint: 'vs',
        buffers: [
          {
            arrayStride: LINE_QUAD_FLOATS * 4,
            attributes: [0, 1, 2, 3].map((k) => ({
              shaderLocation: k,
              offset: k * 16,
              format: 'float32x4' as const,
            })),
          },
        ],
      },
      fragment: {
        module: mod,
        entryPoint: 'fs',
        targets: [{ format: color, blend: BLEND }],
      },
      primitive: { topology: 'triangle-list' },
      depthStencil: {
        format: depth,
        depthWriteEnabled: false,
        depthCompare: test ? 'less' : 'always',
      },
    });
    s.pipelines.set(key, p);
    return p;
  };
  /** SV02c: the icon quads' pipeline (always on top: the G401 pick rule). */
  const iconPipelineOf = (
    device: GPUDevice,
    color: GPUTextureFormat,
    depth: GPUTextureFormat,
  ): GPURenderPipeline => {
    const key = `${color}/${depth}/icons`;
    let p = s.pipelines.get(key);
    if (p) return p;
    const mod = device.createShaderModule({ label: 'scene icons', code: ICONS_WGSL });
    p = device.createRenderPipeline({
      label: 'scene icons',
      layout: 'auto',
      vertex: {
        module: mod,
        entryPoint: 'vs',
        buffers: [
          {
            arrayStride: ICON_VERTEX_FLOATS * 4,
            attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x4' }],
          },
        ],
      },
      fragment: { module: mod, entryPoint: 'fs', targets: [{ format: color, blend: BLEND }] },
      primitive: { topology: 'triangle-list' },
      depthStencil: { format: depth, depthWriteEnabled: false, depthCompare: 'always' },
    });
    s.pipelines.set(key, p);
    return p;
  };
  /** The atlas for `pxPerCss` (rasterised again only when the quantised scale changes). */
  const iconAtlasOf = (device: GPUDevice, pxPerCss: number): IconGpu => {
    if (s.icon && s.icon.layout.scale === iconAtlasScale(pxPerCss)) return s.icon;
    s.icon?.texture.destroy();
    const layout = createIconAtlasLayout(pxPerCss);
    const texture = device.createTexture({
      label: 'scene icon atlas',
      size: [layout.width, layout.height],
      format: 'rgba8unorm',
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.RENDER_ATTACHMENT,
    });
    device.queue.copyExternalImageToTexture(
      { source: rasterizeIconAtlas(layout) },
      { texture, premultipliedAlpha: true },
      [layout.width, layout.height],
    );
    s.icon = { layout, texture, bind: null, bindFor: null };
    return s.icon;
  };
  type Ctx = PassContext<Stage3Inputs<CameraFrame> | null>;
  return {
    name: HELPER_PASS,
    queue: HELPER_QUEUE,
    reads: [GRAPH_DEPTH, GRAPH_ENCODED],
    writes: [GRAPH_ENCODED],
    views: o.views,
    prepare(ctx: Ctx) {
      s.tested = 0;
      s.always = 0;
      s.icons = 0;
      const cam = ctx.view.camera?.cam;
      if (!cam) return;
      if (s.device !== ctx.device) reset(ctx.device);
      const gizmos = o.gizmos();
      // SV02b: the editor parts are computed here, with the camera this frame is drawn with
      const f = gizmos ? (o.frame?.(cam) ?? null) : null;
      const segments = helperFrameSegments(
        {
          gizmos,
          capture: o.capture() && cam.hasCapture,
          pose: cam.captureCameraToWorld,
          intrinsics: o.intrinsics(),
        },
        f?.lines ?? [],
      );
      if (segments.length > 0) {
        const r = expandLines(
          segments,
          {
            viewProj: cam.viewProj,
            width: cam.outputWidth,
            height: cam.outputHeight,
            pxPerCss: f?.pxPerCss ?? 1,
          },
          s.cpu,
        );
        s.cpu = r.data;
        const floats = (r.tested + r.always) * LINE_QUAD_FLOATS;
        if (floats > 0) {
          if (!s.buf || s.buf.size < floats * 4) {
            s.buf?.destroy();
            s.buf = ctx.device.createBuffer({
              label: 'scene helpers',
              size: s.cpu.byteLength,
              usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
            });
          }
          ctx.device.queue.writeBuffer(s.buf, 0, s.cpu, 0, floats);
          s.tested = r.tested;
          s.always = r.always;
        }
      }
      // SV02c: the actor icons (flag on), over the lines, at the editor's layout
      const icons = f?.icons ?? [];
      if (icons.length > 0 && f?.viewport) {
        const atlas = iconAtlasOf(ctx.device, f.pxPerCss);
        const q = expandIcons(icons, f.viewport, atlas.layout, s.iconCpu);
        s.iconCpu = q.data;
        const floats = q.vertices * ICON_VERTEX_FLOATS;
        if (floats > 0) {
          if (!s.iconBuf || s.iconBuf.size < floats * 4) {
            s.iconBuf?.destroy();
            s.iconBuf = ctx.device.createBuffer({
              label: 'scene icons',
              size: s.iconCpu.byteLength,
              usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
            });
          }
          ctx.device.queue.writeBuffer(s.iconBuf, 0, s.iconCpu, 0, floats);
          s.icons = q.vertices;
        }
      }
    },
    encode(encoder, ctx: Ctx) {
      if (!ctx.view.camera || s.tested + s.always + s.icons === 0) return;
      const color = ctx.resources.texture(GRAPH_ENCODED);
      const depth = ctx.resources.texture(GRAPH_DEPTH);
      const rp = encoder.beginRenderPass({
        label: 'scene helpers',
        colorAttachments: [{ view: color.mip(0), loadOp: 'load', storeOp: 'store' }],
        depthStencilAttachment: { view: depth.mip(0), depthReadOnly: true },
      });
      if (s.buf && s.tested + s.always > 0) {
        rp.setVertexBuffer(0, s.buf);
        if (s.tested > 0) {
          rp.setPipeline(pipelineOf(ctx.device, color.format, depth.format, true));
          rp.draw(s.tested);
        }
        if (s.always > 0) {
          rp.setPipeline(pipelineOf(ctx.device, color.format, depth.format, false));
          rp.draw(s.always, 1, s.tested);
        }
      }
      if (s.icons > 0 && s.iconBuf && s.icon) {
        const p = iconPipelineOf(ctx.device, color.format, depth.format);
        s.iconSampler ??= ctx.device.createSampler({
          label: 'scene icons',
          magFilter: 'linear',
          minFilter: 'linear',
        });
        if (s.icon.bindFor !== p) {
          s.icon.bindFor = p;
          s.icon.bind = ctx.device.createBindGroup({
            label: 'scene icons',
            layout: p.getBindGroupLayout(0),
            entries: [
              { binding: 0, resource: s.icon.texture.createView() },
              { binding: 1, resource: s.iconSampler },
            ],
          });
        }
        rp.setPipeline(p);
        rp.setBindGroup(0, s.icon.bind!);
        rp.setVertexBuffer(0, s.iconBuf);
        rp.draw(s.icons);
      }
      rp.end();
    },
    destroy() {
      reset(null);
    },
  };
}
