/**
 * Scene view (G401 / C402 / C403, SV02a, decision 0018 addendum "SV02 look and rollout"): the
 * editor parts of one Scene view frame as plain data, computed from a scene document, the editor
 * state only the editor knows (`SceneViewEditorState`: selection, tool, hovered / dragged handle,
 * piloted actor, gizmo settings, the picture's CSS size) and the frame's camera. Pure.
 *
 * Both windows run the same function: the editor's 2D overlay (scene-view-overlay.ts) draws and
 * hit-tests the screen-space half (`helpers`, `layout`, `rotate`, `iconLayouts`, `box`); the output
 * (host/scene-view-parts-output.ts, development flag `engine-gizmos-flag.ts`) computes the same
 * lists from its scene mirror for the engine-drawn parts of later SV02 tasks, which read the
 * world-space half:
 *
 * - `lines`: light / camera helper segments (world endpoints, colour key, dashed, ghost alpha,
 *   depth-tested: helpers hide behind real geometry, 0018 SV02-Q2.4);
 * - `fills`: SV02h, the frustums' faint near / far plane fills (depth-tested like the lines);
 * - `icons`: actor icons (world position, icon id, ghost, selected);
 * - `gizmo`: the transform gizmo (tool, origin + basis, hover / active handle, Live lock note);
 * - `selected`: every selected entity id (the shape outline, SV02e).
 *
 * What it draws is what the overlay drew before SV02a: helpers / icons / gizmo only while Gizmos
 * is on and a frame camera exists; the piloted actor gets no frustum, icon, helper or gizmo; in
 * Play a behaviour-driven actor also gets a ghost (dashed frustum + translucent icon) at its
 * authored pose, where the gizmo sits; the Main Camera under a Live shot is locked (greyed).
 */
import { liveLockNote, type Mat4, type Scene, type SceneRegistry } from '@render-riff/scene';
import type { SceneFrameCamera, SceneFrameCameraView } from '../host/scene-tab-stream';
import { ghostsOf } from './ghosts';
import {
  boxCorners,
  createViewCamera,
  gizmoBasis,
  gizmoLayout,
  translationOf,
  type Basis,
  type GizmoLayout,
  type GizmoSpace,
  type V3,
  type ViewCamera,
} from './gizmo-math';
import { isGizmoTool, type GizmoTool } from './gizmo-settings';
import { gizmoTargetOf, highlightOf, sceneWorlds } from './gizmo-target';
import type { ToolHandle } from './gizmo-view';
import {
  frustumHelpers,
  frustumStyle,
  ghostFrustumHelpers,
  HELPER_FILL_ALPHA,
  lightHelpers,
  viewEye,
  type FrustumHelpers,
  type HelperFill,
  type HelperLine,
  type HelperStyle,
} from './helper-gizmos';
import { rotateLayout, type RotateLayout } from './rotate-math';
import { FREE_HANDLE, withFreeSphere } from './free-rotate-math';
import { SCALE_HANDLES, scaleLayout, type ScaleLayout } from './scale-math';
import { iconLayouts, sceneIconsOf, type IconLayout, type SceneIcon } from './scene-icons';

/** C403: the ghost is drawn at this opacity (it reads as "not where it renders from"). */
export const GHOST_ALPHA = 0.6;

/**
 * What only the editor knows of its Scene view (sent to the output as `sceneView.state`, on change
 * only). Plain, structured-clone-able data.
 */
export type SceneViewEditorState = {
  /** Every selected entity id, in selection order (the gizmo is on the first). */
  selected: string[];
  tool: GizmoTool;
  space: GizmoSpace;
  /** The toolbar's Gizmos toggle (off: no helpers / icons / gizmo). */
  gizmos: boolean;
  /** The gizmo handle under the pointer / being dragged (null: none). */
  hover: ToolHandle | null;
  active: ToolHandle | null;
  /** G401 Pilot: the actor the Scene view camera flies as (null: not piloting). */
  piloted: string | null;
  /** The picture's size in CSS px: screen-constant sizes (arrows, gizmo) are measured in it. */
  viewport: { width: number; height: number };
};

/** A helper segment for the engine's line renderer (SV02b). */
export type SceneViewLine = {
  a: V3;
  b: V3;
  /** Colour key (gizmo-draw.ts `GIZMO_COLORS` / editor-palette.ts). */
  color: HelperStyle;
  dashed: boolean;
  /** An arrow head at `b` (the light direction arrows). */
  arrow: boolean;
  /** C403: part of a ghost (the authored pose of a behaviour-driven actor). */
  ghost: boolean;
  /** Opacity (`GHOST_ALPHA` for a ghost, else 1). */
  alpha: number;
  /** `test`: hidden behind real geometry (helpers); `always`: drawn over it. */
  depth: 'test' | 'always';
};

/**
 * SV02h: a translucent helper polygon (a frustum's near / far plane) for the engine's helper pass:
 * world corners (convex), colour key, opacity (`HELPER_FILL_ALPHA`, x `GHOST_ALPHA` for a ghost),
 * depth-tested like the helper lines.
 */
export type SceneViewFill = {
  points: V3[];
  color: HelperStyle;
  ghost: boolean;
  alpha: number;
  depth: 'test';
};

/** An actor icon for the engine's billboard pass (SV02c). */
export type SceneViewIcon = {
  id: string;
  /** Icon id (`actorIcon`, hierarchy/actor-icon-shapes.ts). */
  icon: string;
  world: V3;
  ghost: boolean;
  selected: boolean;
};

/** The transform gizmo for the engine's solid gizmo pass (SV02d). */
export type SceneViewGizmo = {
  /** The entity it is on. */
  target: string;
  tool: GizmoTool;
  space: GizmoSpace;
  origin: V3;
  /** Its axes (unit, world space; SV02g: the Scale tool always uses the entity's own axes). */
  basis: Basis;
  /** Hovered / dragged handle (hover is null while locked). */
  hover: ToolHandle | null;
  active: ToolHandle | null;
  /** C402: greyed, not draggable, with this note (the Main Camera under a Live shot), else null. */
  locked: string | null;
  /** C403: it sits on the ghost of the target's authored pose. */
  ghost: boolean;
  /** The target has a bounds box (a mesh / SDF object). */
  box: boolean;
};

export type SceneViewParts = {
  // --- world space (the engine-drawn parts) ---
  lines: SceneViewLine[];
  /** SV02h: the frustum plane fills (drawn under `lines`). */
  fills: SceneViewFill[];
  icons: SceneViewIcon[];
  gizmo: SceneViewGizmo | null;
  /** Every selected entity id (the selection outline). */
  selected: string[];
  /** C403: the actors drawn as a ghost of their authored pose this frame. */
  ghosts: string[];
  // --- screen space (CSS px of the viewport: the 2D overlay draws and hit-tests these) ---
  helpers: HelperLine[];
  /** SV02h: the frustum plane fills (world corners; the overlay projects and fills them). */
  helperFills: HelperFill[];
  layout: GizmoLayout | null;
  rotate: RotateLayout | null;
  /** SV02g: the Scale tool's handles. */
  scale: ScaleLayout | null;
  /** The icons in front of the camera, far to near. */
  iconLayouts: IconLayout[];
  /** The selection box corners (world), else null. */
  box: V3[] | null;
};

export type SceneViewPartsInput = {
  /** The document the frame shows (both layers). */
  scene: Scene;
  runtime: Scene;
  registry: SceneRegistry;
  state: SceneViewEditorState;
  /** P404: Play (Edit pauses the behaviours: no ghosts). */
  playing: boolean;
  /** The frame's camera (null: no frame yet). */
  camera: SceneFrameCamera | null;
  /**
   * The view camera over the picture; default: `camera` over `state.viewport`. The editor passes
   * the one its input hit-tests with (the same numbers).
   */
  vc?: ViewCamera | null;
};

export const EMPTY_SCENE_VIEW_PARTS: Readonly<SceneViewParts> = Object.freeze({
  lines: [],
  fills: [],
  icons: [],
  gizmo: null,
  selected: [],
  ghosts: [],
  helpers: [],
  helperFills: [],
  layout: null,
  rotate: null,
  scale: null,
  iconLayouts: [],
  box: null,
});

/** A helper as the engine draws it. */
export function sceneViewLineOf(l: HelperLine): SceneViewLine {
  const ghost = l.style === 'ghost';
  return {
    a: l.a,
    b: l.b,
    color: l.style,
    dashed: l.dashed === true,
    arrow: l.arrow === true,
    ghost,
    alpha: ghost ? GHOST_ALPHA : 1,
    depth: 'test',
  };
}

/** SV02h: a frustum plane fill as the engine draws it. */
export function sceneViewFillOf(f: HelperFill): SceneViewFill {
  const ghost = f.style === 'ghost';
  return {
    points: f.points,
    color: f.style,
    ghost,
    alpha: HELPER_FILL_ALPHA * (ghost ? GHOST_ALPHA : 1),
    depth: 'test',
  };
}

/** The view camera of a frame over the state's viewport (null without either). */
export function viewCameraOfState(
  camera: SceneFrameCamera | null,
  state: SceneViewEditorState,
): ViewCamera | null {
  return camera ? createViewCamera(camera, state.viewport.width, state.viewport.height) : null;
}

export function sceneViewPartsOf(i: SceneViewPartsInput): SceneViewParts {
  const { scene, runtime, registry, state } = i;
  const vc = i.vc !== undefined ? i.vc : viewCameraOfState(i.camera, state);
  const selected = state.selected.slice();
  if (!vc || !state.gizmos) return { ...EMPTY_SCENE_VIEW_PARTS, selected };
  const id = selected[0] ?? null;
  const piloted = state.piloted;
  const worlds = sceneWorlds(scene, runtime);
  const t = gizmoTargetOf(scene, worlds, id === piloted ? null : id, state.space);
  const hl = highlightOf(scene, runtime, worlds, id);
  const box = hl ? boxCorners(hl) : null;
  let layout: GizmoLayout | null = null;
  let rotate: RotateLayout | null = null;
  let scaleL: ScaleLayout | null = null;
  // SV02g: a scale is always along the entity's own axes (Unity / UE), whatever World / Local says
  const basis = t && state.tool === 'scale' ? gizmoBasis(t.world, 'local') : t?.basis;
  if (t && state.tool === 'rotate') {
    const r = rotateLayout(vc, t.position, t.basis);
    // SV02i: + the free-rotate sphere inside the axis rings
    rotate = r && withFreeSphere(vc, r, t.position);
  } else if (t && state.tool === 'scale') scaleL = scaleLayout(vc, t.position, basis!);
  else if (t) layout = gizmoLayout(vc, t.position, t.basis);
  // C402: the Main Camera while a Live shot drives it: greyed, not draggable, with the note
  const locked = t ? liveLockNote(scene, registry, t.id) : null;
  // C403: the behaviour-driven actors of this frame get a ghost at their authored pose
  const frameCameras: readonly SceneFrameCameraView[] = i.camera?.cameras ?? [];
  // P404: in Edit the behaviours are paused (every actor at its authored pose): no ghosts
  const ghosts = i.playing
    ? ghostsOf(scene, registry, worlds, frameCameras).filter((gh) => gh.id !== piloted)
    : [];
  const ghostIds = ghosts.map((gh) => gh.id);
  const helpers: HelperLine[] = [];
  const helperFills: HelperFill[] = [];
  // SV02h: every frustum's far side is capped relative to the Scene view camera's distance
  const eye = viewEye(vc);
  const frustum = (h: FrustumHelpers) => {
    helpers.push(...h.lines);
    helperFills.push(...h.fills);
  };
  // the cameras where the Game view has them this frame (runtime poses)
  const at = new Map<string, V3>();
  for (const v of frameCameras) {
    // the Main Camera's entry is the rendered (blended) view: its icon stays at the actor,
    // unless a behaviour drives it (C403: then the icon is live, the ghost at the actor)
    if (v.main) {
      if (ghostIds.includes(v.id)) at.set(v.id, translationOf(v.c2w));
      continue;
    }
    at.set(v.id, translationOf(v.c2w));
    if (v.id !== piloted) frustum(frustumHelpers(v.c2w, v.proj, frustumStyle(v.live), { eye }));
  }
  for (const gh of ghosts) frustum(ghostFrustumHelpers(gh.authored, gh.proj, eye));
  // G402: the Main Camera frustum last (on top of a settled live camera's)
  for (const v of frameCameras)
    if (v.main && v.id !== piloted)
      frustum(frustumHelpers(v.c2w, v.proj, frustumStyle(false, true), { main: true, eye }));
  for (const e of [...scene.entities, ...runtime.entities]) {
    const w: Mat4 | undefined = worlds.get(e.id);
    if (w && e.id !== piloted) helpers.push(...lightHelpers(e, w, e.id === id, vc));
  }
  const live = sceneIconsOf(scene, runtime, worlds, registry, at, piloted);
  const ghostIcons = ghosts.flatMap((gh): SceneIcon[] => {
    const icon = live.find((x) => x.id === gh.id);
    return icon ? [{ ...icon, world: translationOf(gh.authored), ghost: true as const }] : [];
  });
  const all = [...live, ...ghostIcons];
  return {
    lines: helpers.map(sceneViewLineOf),
    fills: helperFills.map(sceneViewFillOf),
    icons: all.map((x) => ({
      id: x.id,
      icon: x.icon,
      world: x.world,
      ghost: x.ghost === true,
      selected: x.id === id,
    })),
    gizmo: t
      ? {
          target: t.id,
          tool: state.tool,
          space: state.space,
          origin: t.position,
          basis: basis!,
          hover: locked ? null : state.hover,
          active: state.active,
          locked,
          ghost: ghostIds.includes(t.id),
          box: t.box,
        }
      : null,
    selected,
    ghosts: ghostIds,
    helpers,
    helperFills,
    layout,
    rotate,
    scale: scaleL,
    iconLayouts: iconLayouts(vc, all),
    box,
  };
}

const HANDLES: ReadonlySet<string> = new Set([
  'x',
  'y',
  'z',
  'xy',
  'yz',
  'xz',
  'screen',
  'rx',
  'ry',
  'rz',
  'rv',
  FREE_HANDLE,
  ...SCALE_HANDLES,
]);
const handleOf = (v: unknown): ToolHandle | null =>
  typeof v === 'string' && HANDLES.has(v) ? (v as ToolHandle) : null;
const idOf = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

/** Off the port (untrusted): a well-formed editor state or null. */
export function readSceneViewEditorState(v: unknown): SceneViewEditorState | null {
  const s = v as Partial<SceneViewEditorState> | null;
  if (!s || typeof s !== 'object') return null;
  if (!Array.isArray(s.selected) || !s.selected.every((x) => typeof x === 'string')) return null;
  if (!isGizmoTool(s.tool)) return null;
  if (s.space !== 'world' && s.space !== 'local') return null;
  if (typeof s.gizmos !== 'boolean') return null;
  const vp = s.viewport as Partial<SceneViewEditorState['viewport']> | undefined;
  if (!vp || typeof vp !== 'object') return null;
  const ok = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;
  if (!ok(vp.width) || !ok(vp.height)) return null;
  return {
    selected: s.selected.slice(),
    tool: s.tool,
    space: s.space,
    gizmos: s.gizmos,
    hover: handleOf(s.hover),
    active: handleOf(s.active),
    piloted: idOf(s.piloted),
    viewport: { width: vp.width, height: vp.height },
  };
}

/** Two editor states are the same (what decides a resend). */
export function sameSceneViewEditorState(a: SceneViewEditorState, b: SceneViewEditorState) {
  return (
    a.tool === b.tool &&
    a.space === b.space &&
    a.gizmos === b.gizmos &&
    a.hover === b.hover &&
    a.active === b.active &&
    a.piloted === b.piloted &&
    a.viewport.width === b.viewport.width &&
    a.viewport.height === b.viewport.height &&
    a.selected.length === b.selected.length &&
    a.selected.every((x, k) => x === b.selected[k])
  );
}
