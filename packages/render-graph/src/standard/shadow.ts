/**
 * Shadows of the deferred lighting behind a swappable provider (T415, decision 0011 #19 and the
 * 4b log: "shadow as a swappable provider: single map first, CSM later; every built-in pass uses
 * the same Pass API"). Own code (decision 0012: nothing ported from PaleGL or elsewhere; the
 * techniques are the textbook stable-fit directional map (ref: M. Valient, "Stable Rendering of
 * Cascaded Shadow Maps", ShaderX6 2008), normal-offset + constant depth bias (ref: D. Holbert,
 * "Normal Offset Shadows", GDC 2011) and comparison-sampler PCF; THIRD_PARTY_NOTICES.md).
 *
 * A `ShadowProvider` gives the lighting pass:
 * - WGSL declaring its bindings in `@group(2)` and
 *     fn shadowFactor(world: vec3f, n: vec3f, lightIndex: u32) -> f32
 *   (1 = lit, 0 = fully shadowed; lights it does not shadow return 1), plus the group-2 layout
 *   entries and bind group;
 * - `passes`: the graph passes that draw its maps (added by the host before the lighting queue).
 * A cascaded provider (CSM) replaces it by implementing the same shape (several fits, an array
 * texture, a cascade pick in `shadowFactor`).
 *
 * `createDirectionalShadow` = ONE map for the light list's shadow light (`LightList.shadow`, the
 * first directional light entity with `castShadows`):
 * - fit once per frame in `prepareFrame` (shadow-fit.ts: the game camera's frustum slice up to
 *   `distance`, or the casters' bounds when smaller; texel-snapped so it does not shimmer);
 * - the map pass (queue `shadow`, the game view only) clears a provider-owned depth32float map
 *   (resolution preset 1024 / 2048 / 4096) and calls `draw`: the host runs its casters' depth-only
 *   `drawShadow` hooks (gpu-pass DrawHooks) with the LIGHT's Camera block (CAMERA_WGSL layout, so
 *   a caster reuses its vertex stage with another camera buffer);
 * - receivers: `shadowFactor` offsets the world position along the normal (`normalBias` texels),
 *   subtracts `bias` texels of depth, and averages (2 r + 1)^2 hardware-filtered compare taps
 *   (`pcfRadius` r texels; 0 = one bilinear 2x2 compare). Outside the map = lit.
 * The scene view's lighting reads the same map (fitted to the GAME camera: the scene view may show
 * unshadowed ground far from the game camera).
 */
import { CAMERA_OFFSETS, CAMERA_UNIFORM_BYTES } from '@render-riff/gpu-pass';
import type { GraphPass, PassContext } from '../pass';
import type { LightList } from './lights';
import { LIGHT_FLOATS } from './lights';
import {
  fitDirectionalShadow,
  invertMat4,
  type Aabb,
  type Mat4Like,
  type ShadowFit,
  type ShadowResolution,
} from './shadow-fit';

export * from './shadow-fit';

export const SHADOW_QUEUE = 'shadow';
export const SHADOW_MAP_PASS = 'shadow-map';
export const SHADOW_MAP_FORMAT: GPUTextureFormat = 'depth32float';

export interface ShadowProvider<V = unknown> {
  readonly name: string;
  /** WGSL: group-2 bindings + `fn shadowFactor(world, n, lightIndex) -> f32`. */
  readonly wgsl: string;
  layoutEntries(): GPUBindGroupLayoutEntry[];
  /** The group-2 bind group on `device` (per frame; cache inside). */
  bindGroup(device: GPUDevice, layout: GPUBindGroupLayout): GPUBindGroup;
  /** Graph passes that draw the provider's maps (queue `shadow`, before `lighting`). */
  readonly passes: readonly GraphPass<V>[];
  destroy(): void;
}

/** Group-2 stand-in when the lighting pass has no provider: no bindings, factor 1. */
export const NO_SHADOW_WGSL = /* wgsl */ `
fn shadowFactor(world: vec3f, n: vec3f, lightIndex: u32) -> f32 { return 1.0; }
`;

export interface ShadowSettings {
  enabled: boolean;
  resolution: ShadowResolution;
  /** Constant depth bias, in shadow texels (world size of one texel along the light). */
  bias: number;
  /** Receiver offset along its normal, in shadow texels. */
  normalBias: number;
  /** PCF kernel radius in texels (0..4; taps = (2 r + 1)^2, each a 2x2 hardware compare). */
  pcfRadius: number;
  /** Fitted frustum slice length from the game camera (m). */
  distance: number;
}

export const DEFAULT_SHADOW: ShadowSettings = {
  enabled: true,
  resolution: '2048',
  bias: 1,
  normalBias: 1.5,
  pcfRadius: 1,
  distance: 20,
};

export const MAX_PCF_RADIUS = 4;

/** Where a caster draws: the map's depth view (depth-only, load + store). */
export interface ShadowCasterTarget {
  depth: GPUTextureView;
  depthFormat: GPUTextureFormat;
  width: number;
  height: number;
}

/** Game camera matrices the fit reads (column-major, clip depth 0..1). */
export interface ShadowCameraInput {
  viewProj: Mat4Like;
  proj: Mat4Like;
  near: number;
}

/** What the casters cover: union of the bounded casters + whether some caster is unbounded. */
export interface ShadowCasterBounds {
  bounds: Aabb | null;
  unbounded: boolean;
}

export interface DirectionalShadowOptions<V> {
  name?: string;
  queue?: string;
  /** Views that draw the map (default: every view running the queue; the host passes the game view). */
  views?: readonly string[];
  lights: () => LightList;
  settings?: () => ShadowSettings;
  /** The camera the map is fitted to (null = not ready: nothing drawn, factor 1). */
  camera: () => ShadowCameraInput | null;
  casters?: () => ShadowCasterBounds;
  /** Draw every caster depth-only into `target` with the light's Camera block `lightCamera`. */
  draw: (
    encoder: GPUCommandEncoder,
    target: ShadowCasterTarget,
    lightCamera: GPUBuffer,
    ctx: PassContext<V>,
  ) => void;
}

export interface DirectionalShadowStats {
  /** The map was fitted and drawn this frame (enabled + a shadow light + a camera). */
  active: boolean;
  resolution: number;
  fit: Pick<ShadowFit, 'source' | 'radius' | 'texelWorld' | 'depthRange' | 'center'> | null;
  /** Light-space matrix of the last fit (column-major). */
  viewProj: number[] | null;
  /** Times the map was drawn. */
  draws: number;
  /** Light index shadowed (-1 = none). */
  lightIndex: number;
}

export type DirectionalShadow<V> = ShadowProvider<V> & {
  stats(): DirectionalShadowStats;
};

/** Group-2 uniform: viewProj (64 B) + a (enabled, light index, texel, 1 / depth) + b (bias, normal bias, pcf, size). */
export const SHADOW_UNIFORM_BYTES = 96;

export const DIRECTIONAL_SHADOW_WGSL = /* wgsl */ `
struct ShadowUniform {
  viewProj: mat4x4f,
  // enabled (0 / 1), shadowed light index (-1 none), world texel size (m), 1 / depth range (1/m)
  a: vec4f,
  // depth bias (texels), normal offset (texels), PCF radius (texels), map size (texels)
  b: vec4f,
};
@group(2) @binding(0) var<uniform> shadowU: ShadowUniform;
@group(2) @binding(1) var shadowMap: texture_depth_2d;
@group(2) @binding(2) var shadowCmp: sampler_comparison;

fn shadowFactor(world: vec3f, n: vec3f, lightIndex: u32) -> f32 {
  if (shadowU.a.x < 0.5 || f32(lightIndex) != shadowU.a.y) { return 1.0; }
  let texel = shadowU.a.z;
  let p = world + n * (shadowU.b.y * texel);
  let c = shadowU.viewProj * vec4f(p, 1.0);
  let uv = vec2f(c.x * 0.5 + 0.5, 0.5 - c.y * 0.5);
  if (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0)) || c.z > 1.0) { return 1.0; }
  let cmpDepth = c.z - shadowU.b.x * texel * shadowU.a.w;
  let r = i32(shadowU.b.z);
  let step = 1.0 / shadowU.b.w;
  var sum = 0.0;
  for (var y = -r; y <= r; y++) {
    for (var x = -r; x <= r; x++) {
      sum += textureSampleCompareLevel(shadowMap, shadowCmp, uv + vec2f(f32(x), f32(y)) * step, cmpDepth);
    }
  }
  let k = f32(2 * r + 1);
  return sum / (k * k);
}
`;

const FRAGMENT = 2;

const identity = () => new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

/** The light's Camera block (CAMERA_WGSL layout; only the matrices + nearFarSize are meaningful). */
export function packLightCamera(out: Float32Array, fit: ShadowFit, resolution: number): void {
  out.fill(0);
  const put = (off: number, m: ArrayLike<number>) => {
    for (let i = 0; i < 16; i++) out[off / 4 + i] = m[i]!;
  };
  put(CAMERA_OFFSETS.viewProj, fit.viewProj);
  put(CAMERA_OFFSETS.view, fit.view);
  put(CAMERA_OFFSETS.invView, invertMat4(fit.view));
  put(CAMERA_OFFSETS.proj, fit.proj);
  put(CAMERA_OFFSETS.captureCameraToWorld, identity());
  put(CAMERA_OFFSETS.invViewProj, invertMat4(fit.viewProj));
  put(CAMERA_OFFSETS.prevViewProj, fit.viewProj);
  const nfs = CAMERA_OFFSETS.nearFarSize / 4;
  out[nfs] = 0;
  out[nfs + 1] = fit.depthRange;
  out[nfs + 2] = resolution;
  out[nfs + 3] = resolution;
}

/** The receiver uniform (`ShadowUniform`); `fit` null = disabled. */
export function packShadowUniform(
  out: Float32Array,
  fit: ShadowFit | null,
  lightIndex: number,
  s: ShadowSettings,
  resolution: number,
): void {
  out.fill(0);
  const fin = (v: number, d: number) => (Number.isFinite(v) ? v : d);
  if (fit) for (let i = 0; i < 16; i++) out[i] = fit.viewProj[i]!;
  out[16] = fit ? 1 : 0;
  out[17] = fit ? lightIndex : -1;
  out[18] = fit ? fit.texelWorld : 0;
  out[19] = fit ? 1 / fit.depthRange : 0;
  out[20] = Math.max(0, fin(s.bias, DEFAULT_SHADOW.bias));
  out[21] = Math.max(0, fin(s.normalBias, DEFAULT_SHADOW.normalBias));
  out[22] = Math.min(MAX_PCF_RADIUS, Math.max(0, Math.round(fin(s.pcfRadius, 1))));
  out[23] = resolution;
}

export function resolutionTexels(r: ShadowResolution | string): number {
  const n = Number(r);
  return n === 1024 || n === 2048 || n === 4096 ? n : 2048;
}

export function createDirectionalShadow<V = unknown>(
  o: DirectionalShadowOptions<V>,
): DirectionalShadow<V> {
  let device: GPUDevice | null = null;
  let map: GPUTexture | null = null;
  let mapView: GPUTextureView | null = null;
  let mapSize = 0;
  let uniform: GPUBuffer | null = null;
  let lightCam: GPUBuffer | null = null;
  let sampler: GPUSampler | null = null;
  let group: { layout: GPUBindGroupLayout; map: GPUTexture; group: GPUBindGroup } | null = null;
  const udata = new Float32Array(SHADOW_UNIFORM_BYTES / 4);
  const cdata = new Float32Array(CAMERA_UNIFORM_BYTES / 4);
  let lastFit: ShadowFit | null = null;
  let active = false;
  let lightIndex = -1;
  let draws = 0;

  const release = () => {
    map?.destroy();
    uniform?.destroy();
    lightCam?.destroy();
    map = null;
    mapView = null;
    mapSize = 0;
    uniform = null;
    lightCam = null;
    sampler = null;
    group = null;
    device = null;
  };

  const ensure = (d: GPUDevice, size: number) => {
    if (device !== d) {
      release();
      device = d;
      uniform = d.createBuffer({
        label: 'shadow uniform',
        size: SHADOW_UNIFORM_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      lightCam = d.createBuffer({
        label: 'shadow light camera',
        size: CAMERA_UNIFORM_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      sampler = d.createSampler({
        label: 'shadow compare',
        compare: 'less',
        magFilter: 'linear',
        minFilter: 'linear',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
      });
    }
    if (!map || mapSize !== size) {
      map?.destroy();
      map = d.createTexture({
        label: 'shadow map',
        size: { width: size, height: size },
        format: SHADOW_MAP_FORMAT,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
      mapView = map.createView();
      mapSize = size;
      group = null;
    }
  };

  const settings = () => o.settings?.() ?? DEFAULT_SHADOW;

  const pass: GraphPass<V> = {
    name: o.name ?? SHADOW_MAP_PASS,
    queue: o.queue ?? SHADOW_QUEUE,
    source: { wgsl: ['packages/render-graph/src/standard/shadow.ts'] },
    views: o.views,
    prepareFrame(_frame, d) {
      const s = settings();
      const list = o.lights();
      const cam = o.camera();
      const idx = list.shadow;
      const res = resolutionTexels(s.resolution);
      active = s.enabled && idx >= 0 && idx < list.count && cam !== null;
      // a disabled provider keeps (or makes) only a 1x1 map: nothing big is allocated while off
      ensure(d, active ? res : mapSize || 1);
      lastFit = null;
      if (active) {
        const f = idx * LIGHT_FLOATS;
        const toLight = [list.data[f + 4]!, list.data[f + 5]!, list.data[f + 6]!] as const;
        const c = o.casters?.() ?? { bounds: null, unbounded: true };
        lastFit = fitDirectionalShadow({
          toLight,
          viewProj: cam!.viewProj,
          proj: cam!.proj,
          near: cam!.near,
          distance: Math.max(0.1, Number.isFinite(s.distance) ? s.distance : 20),
          resolution: res,
          casters: c.bounds,
          unbounded: c.unbounded,
        });
        packLightCamera(cdata, lastFit, res);
        d.queue.writeBuffer(lightCam!, 0, cdata);
      }
      lightIndex = active ? idx : -1;
      packShadowUniform(udata, lastFit, lightIndex, s, mapSize);
      d.queue.writeBuffer(uniform!, 0, udata);
    },
    encode(encoder, ctx) {
      if (!active || !mapView || !lightCam) return;
      encoder
        .beginRenderPass({
          label: 'shadow map clear',
          colorAttachments: [],
          depthStencilAttachment: {
            view: mapView,
            depthClearValue: 1,
            depthLoadOp: 'clear',
            depthStoreOp: 'store',
          },
        })
        .end();
      o.draw(
        encoder,
        { depth: mapView, depthFormat: SHADOW_MAP_FORMAT, width: mapSize, height: mapSize },
        lightCam,
        ctx,
      );
      draws++;
    },
    destroy() {
      release();
    },
  };

  return {
    name: 'directional',
    wgsl: DIRECTIONAL_SHADOW_WGSL,
    layoutEntries: () => [
      { binding: 0, visibility: FRAGMENT, buffer: { type: 'uniform' } },
      { binding: 1, visibility: FRAGMENT, texture: { sampleType: 'depth' } },
      { binding: 2, visibility: FRAGMENT, sampler: { type: 'comparison' } },
    ],
    bindGroup(d, layout) {
      ensure(d, mapSize || 1);
      if (!group || group.layout !== layout || group.map !== map) {
        group = {
          layout,
          map: map!,
          group: d.createBindGroup({
            label: 'shadow receivers',
            layout,
            entries: [
              { binding: 0, resource: { buffer: uniform! } },
              { binding: 1, resource: mapView! },
              { binding: 2, resource: sampler! },
            ],
          }),
        };
      }
      return group.group;
    },
    passes: [pass],
    stats: () => ({
      active,
      resolution: mapSize,
      fit: lastFit
        ? {
            source: lastFit.source,
            radius: lastFit.radius,
            texelWorld: lastFit.texelWorld,
            depthRange: lastFit.depthRange,
            center: lastFit.center,
          }
        : null,
      viewProj: lastFit ? Array.from(lastFit.viewProj) : null,
      draws,
      lightIndex,
    }),
    destroy: release,
  };
}
