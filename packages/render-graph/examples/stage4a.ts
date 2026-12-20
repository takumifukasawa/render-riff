/**
 * The stage-4a graph shape as data (no GPU): what T404-T407 will register, with no-op encodes.
 * Game view = full pipeline at 1080p; scene view = same pipeline at half resolution, bloom off,
 * plus a scene-only gizmo pass (decision 0011 #4, #13, #14).
 */
import {
  RenderGraph,
  type GraphPass,
  type View,
  createRenderGraph,
  declareResource,
  addGraphPass,
} from '../src';

const noop = () => {};

function p(
  name: string,
  queue: string,
  reads: string[],
  writes: string[],
  extra: Partial<GraphPass> = {},
): GraphPass {
  return { name, queue, reads, writes, encode: noop, ...extra };
}

export function buildStage4aGraph(): RenderGraph {
  const g = createRenderGraph();
  declareResource(g, { kind: 'texture', name: 'hdr' });
  declareResource(g, {
    kind: 'texture',
    name: 'depth',
    format: 'depth32float',
  });
  declareResource(g, { kind: 'texture', name: 'bloom', size: { scale: 0.5 }, mips: 6 });
  declareResource(g, { kind: 'texture', name: 'ldr', format: 'rgba8unorm' });
  declareResource(g, { kind: 'texture', name: 'canvas', format: 'bgra8unorm', external: true });
  declareResource(g, { kind: 'buffer', name: 'camera', size: 256, usage: ['uniform', 'copy-dst'] });
  addGraphPass(g, p('clear', 'opaque', [], ['hdr', 'depth']));
  addGraphPass(g, p('cube', 'opaque', ['camera'], ['hdr', 'depth']));
  addGraphPass(g, p('background', 'background', ['camera'], ['hdr', 'depth']));
  addGraphPass(g, p('particles', 'transparent', ['camera', 'depth'], ['hdr']));
  addGraphPass(g, p('gizmo', 'overlay', ['camera', 'depth'], ['hdr'], { views: ['scene'] }));
  addGraphPass(g, p('bloom', 'post', ['hdr'], ['bloom']));
  addGraphPass(g, p('tonemap', 'post', ['hdr', 'bloom'], ['ldr']));
  addGraphPass(g, p('encode', 'encode', ['ldr'], ['canvas']));
  addGraphPass(g, p('hud', 'hud', [], ['canvas']));
  return g;
}

export const hd = { width: 1920, height: 1080 };

export const views: View[] = [
  { name: 'game', camera: 'game-camera', resolution: hd },
  { name: 'scene', camera: 'scene-camera', resolution: hd, scale: 0.5, exclude: ['bloom'] },
];
