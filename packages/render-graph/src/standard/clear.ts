/** Clears a colour and / or depth target (depth to 1 = FAR, as gpu-pass `clearTargets`). */
import type { GraphPass } from '../pass';

export interface ClearPassOptions {
  name?: string;
  /** Default 'opaque' (the first default queue): add it before the other passes of the queue. */
  queue?: string;
  color?: string;
  depth?: string;
  clearColor?: GPUColor;
  views?: readonly string[];
}

export function clearPass<V = unknown>(o: ClearPassOptions): GraphPass<V> {
  if (!o.color && !o.depth) throw new Error('clearPass needs a color or depth target');
  const writes = [o.color, o.depth].filter((x): x is string => !!x);
  return {
    name: o.name ?? 'clear',
    queue: o.queue ?? 'opaque',
    source: { wgsl: ['packages/render-graph/src/standard/clear.ts'] },
    writes,
    views: o.views,
    encode(encoder, ctx) {
      const color = o.color ? ctx.resources.texture(o.color) : null;
      const depth = o.depth ? ctx.resources.texture(o.depth) : null;
      encoder
        .beginRenderPass({
          label: `graph ${o.name ?? 'clear'}`,
          colorAttachments: color
            ? [
                {
                  view: color.mip(0),
                  clearValue: o.clearColor ?? { r: 0.02, g: 0.02, b: 0.03, a: 1 },
                  loadOp: 'clear',
                  storeOp: 'store',
                },
              ]
            : [],
          depthStencilAttachment: depth
            ? {
                view: depth.mip(0),
                depthClearValue: 1,
                depthLoadOp: 'clear',
                depthStoreOp: 'store',
              }
            : undefined,
        })
        .end();
    },
  };
}
