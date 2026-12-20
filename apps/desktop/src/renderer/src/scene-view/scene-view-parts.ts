/**
 * Scene view (G401 / C402 / C403, SV02a, decision 0018 addendum "SV02 look and rollout"): the
 * editor parts of one Scene view frame as plain data, computed from a scene document, the editor
 * state only the editor knows (`SceneViewEditorState`: selection, tool, hovered / dragged handle,
 * piloted actor, gizmo settings, the picture's CSS size) and the frame's camera. Pure.
 *
 * Both windows run the same function: the editor (scene-view-overlay.ts) hit-tests the
 * screen-space half (`layout`, `rotate`, `scale`, `iconLayouts`) and draws nothing (SV02f); the
 * output (host/scene-view-parts-output.ts) computes the same lists from its scene mirror and the
 * engine draws the world-space half in the Scene view (stage3/view/helper-pass.ts):
 *
 * - `lines`: light / camera helper segments (world endpoints, colour key, dashed,
 *   depth-tested: helpers hide behind real geometry, 0018 SV02-Q2.4);
 * - `icons`: actor icons (world position, icon id, selected);
 * - `gizmo`: the transform gizmo (tool, origin + basis, hover / active handle, Live lock note);
 * - `selected`: every selected entity id (the shape outline, SV02e).
 *
 * What it draws is what the overlay drew before SV02a: helpers / icons / gizmo only while Gizmos
 * is on and a frame camera exists; the piloted actor gets no frustum, icon, helper or gizmo; the
 * Main Camera under a Live shot is locked (greyed).
 * SA04b (decision 0023): `scene` is the document as it renders (in Play: the scripts' override
 * patch applied, `effective`), so the gizmo, icons, helpers and picking follow the effective pose;
 *
 * a script-driven actor is drawn once, at its effective pose. In Play a gizmo tool that would change a field a script
 * writes (`scriptDriven`: Move = `transform.t`, Rotate = `transform.r`, Scale = `transform.s`) is
 * locked like C402 (greyed, not draggable) with the note "Driven by script: <field>"; the other
 * tools still work.
 */
import { liveLockNote, type Mat4, type Scene, type SceneRegistry } from '@render-riff/scene';
import type { SceneFrameCamera, SceneFrameCameraView } from '../host/scene-tab-stream';
import {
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
import { gizmoTargetOf, sceneWorlds } from './gizmo-target';
import type { ToolHandle } from './gizmo-view';
import {
  frustumHelpers,
  frustumStyle,
  lightHelpers,
  viewEye,
  type FrustumHelpers,
  type HelperLine,
  type HelperStyle,
} from './helper-gizmos';
import { rotateLayout, type RotateLayout } from './rotate-math';
import { FREE_HANDLE, withFreeSphere } from './free-rotate-math';
import { SCALE_HANDLES, scaleLayout, type ScaleLayout } from './scale-math';
import { iconLayouts, sceneIconsOf, type IconLayout } from './scene-icons';

/**
 * SA04b: the fields the scripts' override patch holds, per entity (`transform.t|r|s`,
 * `components.<id>.data.<key>`; the output's `script.overrides` / `patchFields` of a frame's patch).
 */
export type ScriptDrivenFields = readonly { id: string; fields: readonly string[] }[];

/** SA04b: the transform field each gizmo tool changes. */
export const TOOL_FIELD: Readonly<Record<GizmoTool, string>> = {
  move: 'transform.t',
  rotate: 'transform.r',
  scale: 'transform.s',
};
const FIELD_NAMES: Readonly<Record<string, string>> = {
  'transform.t': 'position',
  'transform.r': 'rotation',
  'transform.s': 'scale',
};

/** SA04b: the lock note of `tool` on `id` while a script writes the field it changes, else null. */
export function scriptLockNote(
  driven: ScriptDrivenFields | undefined,
  id: string,
  tool: GizmoTool,
): string | null {
  const field = TOOL_FIELD[tool];
  const fields = driven?.find((x) => x.id === id)?.fields;
  return fields?.includes(field) ? `Driven by script: ${FIELD_NAMES[field]}` : null;
}

/**
 * TL11 (decision 0028 §5): the lock note of `tool` on `id` while the timeline layer holds the
 * field it changes ("Driven by timeline: position"; Play and Edit Preview), else null.
 */
export function timelineLockNote(
  held: ScriptDrivenFields | undefined,
  id: string,
  tool: GizmoTool,
): string | null {
  const field = TOOL_FIELD[tool];
  return held?.find((x) => x.id === id)?.fields.includes(field)
    ? `Driven by timeline: ${FIELD_NAMES[field]}`
    : null;
}

/**
 * TBR3b (decision 0031 U9 a): the lock note that stops a Pilot of `id` while the timeline holds
 * one of its transform fields (the Pilot writes the whole transform), else null.
 */
export function timelinePilotNote(held: ScriptDrivenFields | undefined, id: string): string | null {
  for (const tool of ['move', 'rotate', 'scale'] as const) {
    const note = timelineLockNote(held, id, tool);
    if (note !== null) return note;
  }
  return null;
}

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
  /**
   * TBR3b (0031): the tool's field of the gizmo's entity records now (Record active, recordable,
   * authored): the timeline lock note is lifted for that tool (script and Live locks stay).
   */
  recording?: boolean;
  /** The picture's size in CSS px: screen-constant sizes (arrows, gizmo) are measured in it. */
  viewport: { width: number; height: number };
};

/**
 * SM01: the `sceneView.state` message body. `selected` is left out when it did not change since
 * the last message on the link (a viewport-only change sends no array); the output keeps the one
 * it has.
 */
export type SceneViewStateMessage = Omit<SceneViewEditorState, 'selected'> & {
  selected?: string[];
};

/** A helper segment for the engine's line renderer (SV02b). */
export type SceneViewLine = {
  a: V3;
  b: V3;
  /** Colour key (stage3/view/editor-palette.ts). */
  color: HelperStyle;
  dashed: boolean;
  /** An arrow head at `b` (the light direction arrows). */
  arrow: boolean;
  /** `test`: hidden behind real geometry (helpers); `always`: drawn over it. */
  depth: 'test' | 'always';
};

/** An actor icon for the engine's billboard pass (SV02c). */
export type SceneViewIcon = {
  id: string;
  /** Icon id (`roleIcon`, hierarchy/actor-icon-shapes.ts). */
  icon: string;
  world: V3;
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
};

export type SceneViewParts = {
  // --- world space (the engine-drawn parts) ---
  lines: SceneViewLine[];
  icons: SceneViewIcon[];
  gizmo: SceneViewGizmo | null;
  /** Every selected entity id (the selection outline). */
  selected: string[];
  // --- screen space (CSS px of the viewport: the editor hit-tests these) ---
  helpers: HelperLine[];
  layout: GizmoLayout | null;
  rotate: RotateLayout | null;
  /** SV02g: the Scale tool's handles. */
  scale: ScaleLayout | null;
  /** The icons in front of the camera, far to near. */
  iconLayouts: IconLayout[];
};

export type SceneViewPartsInput = {
  /** The document the frame shows (both layers; SA04b: in Play the effective one). */
  scene: Scene;
  runtime: Scene;
  registry: SceneRegistry;
  state: SceneViewEditorState;
  /** P404: Play (Edit pauses the behaviours). */
  playing: boolean;
  /** SA04b: the fields the scripts' override patch holds (Play only: locks the tool's handles). */
  scriptDriven?: ScriptDrivenFields;
  /** TL11: the fields the timeline layer holds (the tool that changes one is locked). */
  timelineDriven?: ScriptDrivenFields;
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
  icons: [],
  gizmo: null,
  selected: [],
  helpers: [],
  layout: null,
  rotate: null,
  scale: null,
  iconLayouts: [],
});

/** A helper as the engine draws it. */
export function sceneViewLineOf(l: HelperLine): SceneViewLine {
  return {
    a: l.a,
    b: l.b,
    color: l.style,
    dashed: l.dashed === true,
    arrow: l.arrow === true,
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
  // SA04b: so is a tool whose field a script writes (Play only)
  const locked = t
    ? (liveLockNote(scene, registry, t.id) ??
      (i.playing ? scriptLockNote(i.scriptDriven, t.id, state.tool) : null) ??
      (state.recording === true ? null : timelineLockNote(i.timelineDriven, t.id, state.tool)))
    : null;
  const frameCameras: readonly SceneFrameCameraView[] = i.camera?.cameras ?? [];
  const helpers: HelperLine[] = [];
  // SV02h: every frustum's far side is capped relative to the Scene view camera's distance
  const eye = viewEye(vc);
  const frustum = (h: FrustumHelpers) => {
    helpers.push(...h.lines);
  };
  // the cameras where the Game view has them this frame (runtime poses)
  const at = new Map<string, V3>();
  for (const v of frameCameras) {
    // the Main Camera's entry is the rendered (blended) view: its icon stays at the actor
    if (v.main) continue;
    at.set(v.id, translationOf(v.c2w));
    if (v.id !== piloted) frustum(frustumHelpers(v.c2w, v.proj, frustumStyle(v.live), { eye }));
  }
  // G402: the Main Camera frustum last (on top of a settled live camera's)
  for (const v of frameCameras)
    if (v.main && v.id !== piloted)
      frustum(frustumHelpers(v.c2w, v.proj, frustumStyle(false, true), { main: true, eye }));
  for (const e of [...scene.entities, ...runtime.entities]) {
    const w: Mat4 | undefined = worlds.get(e.id);
    if (w && e.id !== piloted) helpers.push(...lightHelpers(e, w, e.id === id, vc));
  }
  const all = sceneIconsOf(scene, runtime, worlds, registry, at, piloted);
  return {
    lines: helpers.map(sceneViewLineOf),
    icons: all.map((x) => ({
      id: x.id,
      icon: x.icon,
      world: x.world,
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
        }
      : null,
    selected,
    helpers,
    layout,
    rotate,
    scale: scaleL,
    iconLayouts: iconLayouts(vc, all),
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

/** Off the port: at most this many selected ids (a whole scene's worth; more is refused). */
export const SCENE_VIEW_MAX_SELECTED = 10_000;
/** Off the port: the longest entity id accepted. */
export const SCENE_VIEW_MAX_ID_LENGTH = 1024;
/** Off the port: the largest viewport side in CSS px (well above any display). */
export const SCENE_VIEW_MAX_VIEWPORT = 16_384;

/** Off the port (untrusted): a well-formed editor state of bounded size, or null. */
export function readSceneViewEditorState(
  v: unknown,
  prev: SceneViewEditorState | null = null,
): SceneViewEditorState | null {
  const s = v as Partial<SceneViewEditorState> | null;
  if (!s || typeof s !== 'object') return null;
  // SM01: no `selected` = unchanged since the last message (refused when there is none)
  let selected: readonly unknown[];
  if (s.selected === undefined) {
    if (!prev) return null;
    selected = prev.selected;
  } else selected = s.selected;
  if (!Array.isArray(selected) || selected.length > SCENE_VIEW_MAX_SELECTED) return null;
  if (!selected.every((x) => typeof x === 'string' && x.length <= SCENE_VIEW_MAX_ID_LENGTH))
    return null;
  if (!isGizmoTool(s.tool)) return null;
  if (s.space !== 'world' && s.space !== 'local') return null;
  if (typeof s.gizmos !== 'boolean') return null;
  const vp = s.viewport as Partial<SceneViewEditorState['viewport']> | undefined;
  if (!vp || typeof vp !== 'object') return null;
  const ok = (n: unknown): n is number =>
    typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= SCENE_VIEW_MAX_VIEWPORT;
  if (!ok(vp.width) || !ok(vp.height)) return null;
  return {
    selected: (selected as string[]).slice(),
    tool: s.tool,
    space: s.space,
    gizmos: s.gizmos,
    hover: handleOf(s.hover),
    active: handleOf(s.active),
    piloted: idOf(s.piloted),
    viewport: { width: vp.width, height: vp.height },
    ...(s.recording === true ? { recording: true } : {}),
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
    (a.recording === true) === (b.recording === true) &&
    a.viewport.width === b.viewport.width &&
    a.viewport.height === b.viewport.height &&
    a.selected.length === b.selected.length &&
    a.selected.every((x, k) => x === b.selected[k])
  );
}
