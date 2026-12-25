/**
 * The FXAA pass (decision 0011 #15 / #16 / #20; T420, param `aa.fxaa`, default off): reads the
 * display-linear post output (`graded`) and writes the display-referred (sRGB-encoded) target of
 * the canvas format, anti-aliased. It REPLACES `encode` in a view while the param is on (the host
 * excludes one of the two per view): the algorithm needs perceptual (encoded) luma, and doing the
 * OETF in the same pass costs no extra texture and no extra blit; with the param off this pass is
 * excluded and nothing of it runs. The math is fxaa-math.ts (provenance there).
 *
 * Queue `encode`. Plain object + closures.
 */
import type { GraphPass } from '../pass';
import { SRGB_WGSL } from '@render-riff/gpu-pass';
import { FXAA_CONSTANTS_WGSL, FXAA_SEARCH_STEPS } from './fxaa-math';
import { POST_COMMON_WGSL } from './post-math';
import { ACTIVE_UV_WGSL, activeSizeOf, setActiveViewport } from './active';

const FRAGMENT = 2;
const UNIFORM_COPY_DST = 0x0040 | 0x0008;

export const FXAA_WGSL = /* wgsl */ `
${POST_COMMON_WGSL}
${SRGB_WGSL}
${FXAA_CONSTANTS_WGSL}
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
/** T419b: xy = the active size of \`src\` (taps are clamped there; the texel size is unchanged). */
@group(0) @binding(2) var<uniform> act: vec4f;
${ACTIVE_UV_WGSL}

/** Encoded colour at a continuous pixel position (centres at i + 0.5). */
fn fetch(p: vec2f) -> vec3f {
  let size = vec2f(textureDimensions(src));
  let uv = rrActiveUv(p, act.xy, size);
  return linearToSrgb(saturate(finite3(textureSampleLevel(src, samp, uv, 0.0).rgb)));
}

@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let c = pos.xy; // pixel centre
  let cM = fetch(c);
  let lM = luma(cM);
  let lN = luma(fetch(c + vec2f(0.0, -1.0)));
  let lS = luma(fetch(c + vec2f(0.0, 1.0)));
  let lW = luma(fetch(c + vec2f(-1.0, 0.0)));
  let lE = luma(fetch(c + vec2f(1.0, 0.0)));
  let hi = max(max(max(lN, lS), max(lW, lE)), lM);
  let range = hi - min(min(min(lN, lS), min(lW, lE)), lM);
  if (range < max(FXAA_THRESHOLD_MIN, hi * FXAA_THRESHOLD)) {
    return vec4f(cM, 1.0);
  }
  let lNW = luma(fetch(c + vec2f(-1.0, -1.0)));
  let lNE = luma(fetch(c + vec2f(1.0, -1.0)));
  let lSW = luma(fetch(c + vec2f(-1.0, 1.0)));
  let lSE = luma(fetch(c + vec2f(1.0, 1.0)));

  let tent = (2.0 * (lN + lS + lW + lE) + lNW + lNE + lSW + lSE) / 12.0;
  let sp = saturate(abs(tent - lM) / range);
  let sm = sp * sp * (3.0 - 2.0 * sp);
  let subpix = sm * sm * FXAA_SUBPIX;

  let horzMeasure = abs(lNW - 2.0 * lW + lSW) + 2.0 * abs(lN - 2.0 * lM + lS) + abs(lNE - 2.0 * lE + lSE);
  let vertMeasure = abs(lNW - 2.0 * lN + lNE) + 2.0 * abs(lW - 2.0 * lM + lE) + abs(lSW - 2.0 * lS + lSE);
  let horz = horzMeasure >= vertMeasure;

  let lNeg = select(lW, lN, horz);
  let lPos = select(lE, lS, horz);
  let gNeg = lNeg - lM;
  let gPos = lPos - lM;
  let negSteeper = abs(gNeg) >= abs(gPos);
  let dir = select(1.0, -1.0, negSteeper);
  let localAvg = 0.5 * (select(lPos, lNeg, negSteeper) + lM);
  let gradScaled = 0.25 * max(abs(gNeg), abs(gPos));

  let along = select(vec2f(0.0, 1.0), vec2f(1.0, 0.0), horz);
  let perp = select(vec2f(dir, 0.0), vec2f(0.0, dir), horz);
  let b = c + perp * 0.5;
  var tN = 0.0;
  var tP = 0.0;
  var endN = luma(fetch(b)) - localAvg;
  var endP = endN;
  var doneN = abs(endN) >= gradScaled;
  var doneP = doneN;
  for (var i = 0u; i < ${FXAA_SEARCH_STEPS.length}u; i++) {
    if (doneN && doneP) { break; }
    if (!doneN) {
      tN += FXAA_STEPS[i];
      endN = luma(fetch(b - along * tN)) - localAvg;
      doneN = abs(endN) >= gradScaled;
    }
    if (!doneP) {
      tP += FXAA_STEPS[i];
      endP = luma(fetch(b + along * tP)) - localAvg;
      doneP = abs(endP) >= gradScaled;
    }
  }
  let nearN = tN < tP;
  let nearest = select(tP, tN, nearN);
  let span = tN + tP;
  let centreBelow = (lM - localAvg) < 0.0;
  let endBelow = select(endP, endN, nearN) < 0.0;
  let edgeOffset = select(0.0, 0.5 - nearest / span, endBelow != centreBelow);
  let offset = max(edgeOffset, subpix);
  return vec4f(fetch(c + perp * offset), 1.0);
}
`;

export interface FxaaPassOptions {
  name?: string;
  queue?: string;
  /** Display-linear source (`graded`). */
  source: string;
  /** Display-referred target of the canvas format (`encoded`). */
  target: string;
}

type FxaaView = { act: GPUBuffer; src: GPUTextureView | null; group: GPUBindGroup | null };

export function createFxaaPass<V = unknown>(o: FxaaPassOptions): GraphPass<V> {
  const s = {
    device: null as GPUDevice | null,
    layout: null as GPUBindGroupLayout | null,
    module: null as GPUShaderModule | null,
    sampler: null as GPUSampler | null,
    pipelines: new Map<GPUTextureFormat, GPURenderPipeline>(),
    /** Per view: the active-size uniform and the bind group of the source it was made for. */
    views: new Map<string, FxaaView>(),
    actData: new Float32Array(4),
  };
  const reset = (device: GPUDevice | null) => {
    s.device = device;
    s.layout = null;
    s.module = null;
    s.sampler = null;
    s.pipelines.clear();
    for (const v of s.views.values()) v.act.destroy();
    s.views.clear();
  };
  const layout = (device: GPUDevice) =>
    (s.layout ??= device.createBindGroupLayout({
      label: 'fxaa',
      entries: [
        { binding: 0, visibility: FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 1, visibility: FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 2, visibility: FRAGMENT, buffer: { type: 'uniform' } },
      ],
    }));
  const pipeline = (device: GPUDevice, format: GPUTextureFormat) => {
    let p = s.pipelines.get(format);
    if (p) return p;
    s.module ??= device.createShaderModule({ label: 'fxaa', code: FXAA_WGSL });
    p = device.createRenderPipeline({
      label: `fxaa ${format}`,
      layout: device.createPipelineLayout({ label: 'fxaa', bindGroupLayouts: [layout(device)] }),
      vertex: { module: s.module, entryPoint: 'vs' },
      fragment: { module: s.module, entryPoint: 'fs', targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
    });
    s.pipelines.set(format, p);
    return p;
  };
  return {
    name: o.name ?? 'fxaa',
    queue: o.queue ?? 'encode',
    source: { wgsl: ['packages/render-graph/src/standard/fxaa.ts'] },
    reads: [o.source],
    writes: [o.target],
    encode(encoder, ctx) {
      const device = ctx.device;
      if (s.device !== device) reset(device);
      const src = ctx.resources.texture(o.source);
      const dst = ctx.resources.texture(o.target);
      s.sampler ??= device.createSampler({
        label: 'fxaa',
        magFilter: 'linear',
        minFilter: 'linear',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
      });
      let v = s.views.get(ctx.view.name);
      if (!v) {
        const act = device.createBuffer({
          label: 'fxaa active',
          size: 16,
          usage: UNIFORM_COPY_DST,
        });
        s.views.set(ctx.view.name, (v = { act, src: null, group: null }));
      }
      const a = activeSizeOf(ctx.activeRect, ctx.renderSize, src);
      s.actData[0] = a.width;
      s.actData[1] = a.height;
      device.queue.writeBuffer(v.act, 0, s.actData);
      if (!v.group || v.src !== src.mip(0)) {
        v.src = src.mip(0);
        v.group = device.createBindGroup({
          label: 'fxaa',
          layout: layout(device),
          entries: [
            { binding: 0, resource: v.src },
            { binding: 1, resource: s.sampler },
            { binding: 2, resource: { buffer: v.act } },
          ],
        });
      }
      const pass = encoder.beginRenderPass({
        label: 'fxaa',
        colorAttachments: [{ view: dst.mip(0), loadOp: 'clear', storeOp: 'store' }],
      });
      setActiveViewport(pass, activeSizeOf(ctx.activeRect, ctx.renderSize, dst));
      pass.setPipeline(pipeline(device, dst.format));
      pass.setBindGroup(0, v.group);
      pass.draw(3);
      pass.end();
    },
    releaseView(view) {
      s.views.get(view)?.act.destroy();
      s.views.delete(view);
    },
    destroy() {
      reset(null);
    },
  };
}
