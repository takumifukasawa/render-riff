/**
 * A401 / G401: the actor-type icon set as plain data (decision 0015 "Lights in the Scene view"),
 * keyed by the registry's icon ids. One set, two renderers: the hierarchy / inspector draw it as
 * inline SVG (actor-icons.tsx), the Scene view's engine-drawn icons rasterise it into an atlas
 * (stage3/view/icon-billboard.ts). Coordinates are the SVG's 16 x 16 viewBox, stroked (no fill) with a
 * 1.5 px round stroke. An id without a drawing (an extension's own) falls back to the generic box.
 */

/** One stroke of an icon: an SVG path, a circle, or a (rounded, optionally dashed) rectangle. */
export type IconShape =
  | { path: string }
  | { circle: readonly [cx: number, cy: number, r: number] }
  | {
      rect: readonly [x: number, y: number, w: number, h: number, rx: number];
      dash?: readonly [number, number];
    };

const SUN: readonly IconShape[] = [
  { circle: [8, 8, 3] },
  {
    path: 'M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4',
  },
];
const CUBE: readonly IconShape[] = [
  { path: 'M8 2 13.5 5v6L8 14 2.5 11V5Z' },
  { path: 'M2.5 5 8 8l5.5-3M8 8v6' },
];

export const ACTOR_ICON_SHAPES: Readonly<Record<string, readonly IconShape[]>> = {
  empty: [{ path: 'M3 3h3M10 3h3M3 13h3M10 13h3M3 3v3M3 10v3M13 3v3M13 10v3' }],
  mesh: CUBE,
  cube: CUBE,
  // M1b: a ball with its equator and a meridian; a flat square seen from above its edge
  sphere: [
    { circle: [8, 8, 5.5] },
    { path: 'M2.5 8a5.5 2 0 0 0 11 0' },
    { path: 'M8 2.5a2.5 5.5 0 0 0 0 11' },
  ],
  plane: [{ path: 'M5 5h9.5L11 11.5H1.5Z' }],
  sdf: [{ circle: [8, 8, 5.5] }, { path: 'M4.5 9.5c1.5 1 5.5 1 7 0' }],
  light: SUN,
  'light-directional': SUN,
  'light-point': [
    { path: 'M8 1.5a4 4 0 0 0-2.5 7.1V11h5V8.6A4 4 0 0 0 8 1.5Z' },
    { path: 'M6 13h4M6.8 14.5h2.4' },
  ],
  'light-spot': [{ path: 'M6 2h4l1 4H5Z' }, { path: 'M5 6 2 14M11 6l3 8M2 14h12' }],
  grid: [{ path: 'M2 5h12M2 8h12M2 11h12M5 2v12M8 2v12M11 2v12' }],
  particles: [
    { circle: [4, 5, 1.2] },
    { circle: [11, 3.5, 1.2] },
    { circle: [8, 8.5, 1.2] },
    { circle: [3.5, 12, 1.2] },
    { circle: [12, 11.5, 1.2] },
  ],
  iphone: [{ rect: [4.5, 1.5, 7, 13, 1.5] }, { path: 'M7 12.5h2' }],
  camera: [{ rect: [1.5, 4.5, 9, 7, 1] }, { path: 'm10.5 7 4-2v6l-4-2' }],
  // C401: a virtual camera (dashed body: it does not render by itself), the iPhone Camera, and
  // the Orbit / Follow components
  'virtual-camera': [{ rect: [1.5, 4.5, 9, 7, 1], dash: [2, 1.5] }, { path: 'm10.5 7 4-2v6l-4-2' }],
  'iphone-camera': [
    { rect: [1.5, 3.5, 8, 9, 1.5] },
    { circle: [5.5, 8, 2] },
    { path: 'm9.5 7 5-2v6l-5-2' },
  ],
  orbit: [
    { circle: [8, 8, 1.5] },
    { path: 'M2 8a6 3 0 0 0 12 0 6 3 0 0 0-12 0' },
    { path: 'm12.5 4.5 1.5 1.5-2 .5' },
  ],
  follow: [{ circle: [11.5, 8, 2.5] }, { path: 'M1.5 8h5M4.5 5.5 7 8l-2.5 2.5' }],
  // P401: Post Process Volume (a frame with a gradient band: the look of the whole picture)
  'post-process': [{ rect: [2, 3, 12, 10, 1.5] }, { path: 'M5 13 11 3M8.5 13 13 5.5' }],
  missing: [
    { rect: [2, 2, 12, 12, 1.5], dash: [2, 2] },
    { path: 'M6.3 6.2a1.8 1.8 0 1 1 2.4 1.7c-.5.2-.7.6-.7 1.1M8 11.2v.3' },
  ],
};

export const FALLBACK_ICON_SHAPES: readonly IconShape[] = [{ rect: [3, 3, 10, 10, 1.5] }];

/** True when the set has a drawing for `id` (tests: every registered type has one). */
export const hasActorIcon = (id: string): boolean => id in ACTOR_ICON_SHAPES;

/** The drawing of `id` (the generic box when the set has none). */
export const actorIconShapes = (id: string): readonly IconShape[] =>
  ACTOR_ICON_SHAPES[id] ?? FALLBACK_ICON_SHAPES;
