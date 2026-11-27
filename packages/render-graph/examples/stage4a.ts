/**
 * The stage-4a graph shape as data (no GPU): what T404-T407 will register, with no-op encodes.
 * Game view = full pipeline at 1080p; scene view = same pipeline at half resolution, bloom off,
 * plus a scene-only gizmo pass (decision 0011 #4, #13, #14).
 */
import { RenderGraph, type GraphPass, type View } from '../src';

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
  const g = new RenderGraph();
  g.declare({ kind: 'texture', name: 'hdr' }) // rgba16float at the view's render size
    .declare({ kind: 'texture', name: 'depth', format: 'depth32float' })
    .declare({ kind: 'texture', name: 'bloom', size: { scale: 0.5 }, mips: 6 })
    .declare({ kind: 'texture', name: 'ldr', format: 'rgba8unorm' })
    .declare({ kind: 'texture', name: 'canvas', format: 'bgra8unorm', external: true })
    .declare({ kind: 'buffer', name: 'camera', size: 256, usage: ['uniform', 'copy-dst'] });
  g.add(p('clear', 'opaque', [], ['hdr', 'depth']));
  g.add(p('cube', 'opaque', ['camera'], ['hdr', 'depth']));
  g.add(p('background', 'background', ['camera'], ['hdr', 'depth']));
  g.add(p('particles', 'transparent', ['camera', 'depth'], ['hdr']));
  g.add(p('gizmo', 'overlay', ['camera', 'depth'], ['hdr'], { views: ['scene'] }));
  g.add(p('bloom', 'post', ['hdr'], ['bloom']));
  g.add(p('tonemap', 'post', ['hdr', 'bloom'], ['ldr']));
  g.add(p('encode', 'encode', ['ldr'], ['canvas']));
  g.add(p('hud', 'hud', [], ['canvas']));
  return g;
}

export const hd = { width: 1920, height: 1080 };

export const views: View[] = [
  { name: 'game', camera: 'game-camera', resolution: hd },
  { name: 'scene', camera: 'scene-camera', resolution: hd, scale: 0.5, exclude: ['bloom'] },
];
