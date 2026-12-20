/**
 * The Scene view's View Mode + Show Flags (V402, decision 0015 addendum): pure mapping from the
 * scene settings to what the scene view runs. Scene view only: every effect is a per-view graph
 * decision (`View.exclude` / `queues`, per-view lighting + tonemap inputs, the `scene-view-mode`
 * hud pass), so the game view and the output image never change.
 *
 * - Lit (default, all flags on): nothing is excluded, the mode pass records nothing: no cost.
 * - Show Flags: `lighting` off excludes the `lighting` pass (lit pixels keep only their emissive,
 *   as the `lighting.enabled` param); `shadows` off keeps the lighting pass but multiplies no
 *   shadow factor (per-view lighting params); `sdf` off excludes the SDF raymarch; `particles`
 *   off excludes the VFX lane + free particle draws; `bloom` off excludes `bloom` and zeroes the
 *   bloom term of this view's tonemap (per-view tonemap params).
 * - Unlit: the lighting pass is excluded and the mode pass paints the G-buffer albedo over every
 *   lit pixel (the background / forward CG keep their normal look).
 * - Buffer visualizations: the mode pass replaces the whole `encoded` image with one G-buffer
 *   channel as data (no tonemap, no OETF except Base Color, which is shown as stored sRGB). The
 *   post queue and the lighting pass are dropped (nothing reads them).
 * - Wireframe: the mode pass clears `encoded` and draws the triangle edges of the meshes and the
 *   proxy boxes of the SDF objects (SDF surfaces themselves are not drawn: their raymarch is
 *   excluded and only the proxy wire shows). No post, no lighting.
 * Plain data + functions.
 */
import { LIGHTING_PASS, SDF_PASS } from '@render-riff/render-graph/standard';
import type { SceneViewSettings, ViewMode } from '../../host/scene-settings';

/** The graph pass of the bloom (post queue). */
export const BLOOM_PASS = 'bloom';
/** The draw passes of the particles Show Flag (VFX lanes, lit lanes, free particles). */
export const PARTICLE_PASSES: readonly string[] = ['vfx-lanes', 'vfx-lanes-lit', 'free-particles'];
/** The forward (transparent / additive) particle draws: pointless when the image is replaced. */
const FORWARD_PARTICLE_PASSES: readonly string[] = ['vfx-lanes', 'free-particles'];

/** The `scene-view-mode` pass' mode index (also the WGSL `params.mode`). */
export const MODE_PASS_INDEX = {
  none: 0,
  wireframe: 1,
  unlit: 2,
  baseColor: 3,
  normal: 4,
  roughness: 5,
  metallic: 6,
  depth: 7,
  velocity: 8,
} as const;

export type ViewModePlan = {
  /** Graph pass names the scene view skips. */
  exclude: string[];
  /** The `post` queue runs (false: the view encodes `scene` raw). */
  post: boolean;
  /** The bloom term is added by this view's tonemap. */
  bloom: boolean;
  /** The lighting pass multiplies the shadow factor in this view. */
  shadows: boolean;
  /** `scene-view-mode` pass work (MODE_PASS_INDEX). */
  modeIndex: number;
  /** Wireframe draws the SDF proxy boxes. */
  wireSdf: boolean;
};

const isBuffer = (m: ViewMode): boolean =>
  m === 'baseColor' ||
  m === 'normal' ||
  m === 'roughness' ||
  m === 'metallic' ||
  m === 'depth' ||
  m === 'velocity';

export function viewModePlan(s: SceneViewSettings): ViewModePlan {
  const mode = s.viewMode;
  const f = s.flags;
  const exclude = new Set<string>();
  const replaced = mode === 'wireframe' || isBuffer(mode);
  if (!f.lighting || mode === 'unlit' || replaced) exclude.add(LIGHTING_PASS);
  if (!f.sdf || mode === 'wireframe') exclude.add(SDF_PASS);
  if (!f.particles) for (const n of PARTICLE_PASSES) exclude.add(n);
  if (replaced) for (const n of FORWARD_PARTICLE_PASSES) exclude.add(n);
  if (mode === 'wireframe') for (const n of PARTICLE_PASSES) exclude.add(n);
  if (!f.bloom || replaced) exclude.add(BLOOM_PASS);
  return {
    exclude: [...exclude],
    post: s.post && !replaced,
    bloom: f.bloom,
    shadows: f.shadows,
    modeIndex: mode === 'lit' ? MODE_PASS_INDEX.none : MODE_PASS_INDEX[mode],
    wireSdf: mode === 'wireframe' && f.sdf,
  };
}
