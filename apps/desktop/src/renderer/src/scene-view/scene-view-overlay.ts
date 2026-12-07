/**
 * EDITOR window, Scene view tab (SC04, G401): the input over the streamed picture, attached by the
 * panel (SceneViewPanel.tsx). SV02f: the engine draws every editor part in the Scene view's own
 * frame (stage3/view/helper-pass.ts); this module draws nothing. On every frame / scene /
 * selection / settings / pilot change it recomputes, from the camera of the frame on screen, the
 * hit-test layouts of what the engine draws:
 *
 * - the light / camera helpers (helper-gizmos.ts; cameras at their runtime pose sent with the
 *   frame, the piloted actor's own frustum hidden), the selection box, the actor icons
 *   (scene-icons.ts), and the transform gizmo of the tool (move arrows / rotate rings / SV02g
 *   scale handles) on the selected authored entity (not on the piloted one). Gizmos off = none
 *   of them. C402: on the Main Camera while a Live shot drives it the gizmo is greyed, not
 *   draggable, with the note "Live: <name> drives the camera" (editor UI text under the gizmo
 *   origin, live-lock-note.ts). C403: an actor a behaviour drives this frame (Orbit /
 *   Follow / iPhone Camera, ghosts.ts) is drawn twice: its live pose normally (icon + frustum
 *   where it renders from) and its authored pose as a ghost (translucent icon, dashed frustum);
 *   the gizmo (always on the authored transform) and a ghost-icon click work on the ghost.
 *   SA04b (decision 0023): a SCRIPT-driven actor gets no ghost: in Play the layouts, picks and
 *   drags use the document with the frame's override patch applied (`playDocOf`: the pose the
 *   picture shows), and a tool whose field a script writes is locked ("Driven by script: <field>").
 * - input (scene-view-input.ts): gizmo handles first, then icons (a click selects), then the
 *   meshes; Pilot (pilot.ts) gets the navigation gestures and each frame; Escape leaves it.
 *
 * SV02a: the layouts come from `sceneViewPartsOf` (scene-view-parts.ts), the pure function the
 * output runs too; the editor state it needs is sent to the output on change (`sceneView.state`),
 * and the output computes the same lists and draws them.
 *
 * Plain functions; `gizmoView` keeps what is on screen (input + test hook).
 */
import { liveLockNote, patchFields, type Scene } from '@render-riff/scene';
import { getEngineClient } from '../host/engine-client';
import { entityItems, selectedEntityIds } from '../hierarchy/hierarchy-state';
import { appSceneRegistry } from '../scene/app-registry';
import { getEditorScene, onEditorSceneReady } from '../scene/scene-boot';
import { playDocOf, shownDocOf } from './shown-doc';
import { subscribeEditorSceneView } from '../scene/use-editor-scene';
import {
  getAppSelection,
  getSelection,
  setSelection,
  subscribeSelection,
} from '../selection/selection';
import { hitGizmo, pickEntity } from './gizmo-math';
import {
  beginGizmoMove,
  beginGizmoFreeRotate,
  beginGizmoRotate,
  beginGizmoScale,
  gizmoTargetOf,
  pickablesOf,
  sceneWorlds,
} from './gizmo-scene';
import { getGizmoSettingsStore, setGizmoSettings, subscribeGizmoSettings } from './gizmo-settings';
import { gizmoView, rayAt, viewCameraOf } from './gizmo-view';
import { getPlayController } from '../play/play-boot';
import { isPlaying } from '../play/play-mode';
import { framePilot, navPilot, scenePilot, stopPilot, subscribePilot } from './pilot';
import { getAppPilot } from './pilot-boot';
import { isRingHandle } from './rotate-math';
import { hitRotate, isFreeHandle } from './free-rotate-math';
import { hitScale, isScaleHandle } from './scale-math';
import { liveLockNotePlacement } from './live-lock-note';
import { sendSceneInput } from './scene-input';
import { hitIcon } from './scene-icons';
import type { SceneTabClient } from './scene-tab-client';
import {
  statusSceneTabClient,
  subscribeFramesSceneTabClient,
  subscribeSceneTabClient,
} from './scene-tab-client';
import { attachSceneViewInput } from './scene-view-input';
import {
  EMPTY_SCENE_VIEW_PARTS,
  sceneViewPartsOf,
  type SceneViewEditorState,
} from './scene-view-parts';
import { createSceneViewStateSender, offerSceneViewStateSender } from './scene-view-state-sender';

/**
 * SV02a: the page's sender of `sceneView.state` (one per page, so a
 * remount of the tab does not resend an unchanged state on the same link).
 */
const stateSender = createSceneViewStateSender((cmd) => getEngineClient().send(cmd));

export type SceneViewOverlayDeps = {
  client: SceneTabClient;
  /** The focusable tab root (keys). */
  root: HTMLElement;
  /** The picture (pointer events). */
  canvas: HTMLCanvasElement;
  /** C402: the Live-lock note label over the picture (positioned and filled here). */
  note: HTMLElement;
};

export function attachSceneViewOverlay(d: SceneViewOverlayDeps): () => void {
  const { client: c, root: el, canvas, note } = d;
  const settings = getGizmoSettingsStore();
  const sel = getAppSelection();
  const pilot = getAppPilot();
  const store = () => getEditorScene()?.store ?? null;
  const selectedId = () => selectedEntityIds(getSelection(sel))[0] ?? null;
  const playing = () => isPlaying(getPlayController().state);
  // SA04b: the document as the picture shows it (Play: the frame's override patch applied)
  const asShown = <D extends { scene: Scene; runtime: Scene }>(doc: D) =>
    playDocOf(doc, playing(), c.camera?.overrides);

  const redraw = () => {
    const r = canvas.getBoundingClientRect();
    gizmoView.rect = { left: r.left, top: r.top, width: r.width, height: r.height };
    const live = statusSceneTabClient(c) === 'live';
    const vc = live ? viewCameraOf(c.camera, gizmoView.rect) : null;
    gizmoView.vc = vc;
    const s = store();
    const ids = selectedEntityIds(getSelection(sel));
    const id = ids[0] ?? null;
    const view: SceneViewEditorState = {
      selected: ids,
      tool: settings.state.tool,
      space: settings.state.space,
      gizmos: settings.state.gizmos,
      hover: gizmoView.hover,
      active: gizmoView.active,
      piloted: pilot.id,
      viewport: { width: r.width, height: r.height },
    };
    // SV02a: the output computes the same parts from this state (on change) and draws them
    offerSceneViewStateSender(stateSender, view, c.linked ? c.links : null);
    // RF03: laid out from the document the shown picture was rendered from, so the hit-tested
    // handle matches the drawn one (the picture trails the editor by a frame or two); input below
    // (drag math, picks) stays on the current document
    // SA04b: in Play on the effective pose (the frame's override patch; the output does the same)
    const overrides = c.camera?.overrides;
    const parts =
      s && vc
        ? sceneViewPartsOf({
            ...asShown(shownDocOf(s.doc, getEditorScene()?.sync, c.camera?.docSeq, id)),
            registry: appSceneRegistry,
            state: view,
            playing: playing(),
            ...(overrides ? { scriptDriven: patchFields(overrides) } : {}),
            camera: c.camera,
            vc,
          })
        : EMPTY_SCENE_VIEW_PARTS;
    const { layout, rotate, scale, helpers } = parts;
    const icons = parts.iconLayouts;
    const target = parts.gizmo?.target ?? null;
    const locked = parts.gizmo?.locked ?? null;
    const ghostIds = parts.ghosts;
    gizmoView.layout = layout;
    gizmoView.rotate = rotate;
    gizmoView.scale = scale;
    gizmoView.icons = icons;
    gizmoView.helpers = helpers;
    gizmoView.target = target;
    gizmoView.locked = locked;
    gizmoView.ghosts = ghostIds;
    if (locked) gizmoView.hover = null;
    // C402: the Live-lock note (editor UI text; the engine draws the greyed gizmo)
    const n = liveLockNotePlacement({ locked, layout, rotate, scale });
    note.hidden = n === null;
    if (n) {
      if (note.textContent !== n.text) note.textContent = n.text;
      note.style.left = `${n.x}px`;
      note.style.top = `${n.y}px`;
    }
  };

  const input = attachSceneViewInput({
    canvas,
    root: el,
    send: sendSceneInput,
    hit: (at) => {
      if (gizmoView.locked) return null; // C402: a press goes to the icons / meshes
      if (gizmoView.rotate) return hitRotate(gizmoView.rotate, at);
      if (gizmoView.scale) return hitScale(gizmoView.scale, at);
      return gizmoView.layout ? hitGizmo(gizmoView.layout, at) : null;
    },
    ray: (x, y) => rayAt(gizmoView, x, y),
    beginMove: (handle, ray, at) => {
      const s = store();
      if (!s) return null;
      // SA04b: the pose the picture shows (the drag edits a field no script writes)
      const shown = asShown(s.doc);
      const worlds = sceneWorlds(shown.scene, shown.runtime);
      const id = selectedId();
      if (id === pilot.id) return null;
      if (id !== null && liveLockNote(s.doc.scene, appSceneRegistry, id) !== null) return null;
      const t = gizmoTargetOf(shown.scene, worlds, id, settings.state.space);
      if (!t) return null;
      if (isScaleHandle(handle))
        return gizmoView.scale ? beginGizmoScale(s, t, gizmoView.scale, handle, at) : null;
      if (isFreeHandle(handle)) {
        const sp = gizmoView.rotate?.sphere;
        return sp ? beginGizmoFreeRotate(s, t, sp, ray, worlds) : null;
      }
      if (!isRingHandle(handle)) return beginGizmoMove(s, t, handle, ray, worlds);
      const ring = gizmoView.rotate?.rings.find((x) => x.handle === handle);
      return ring && gizmoView.vc
        ? beginGizmoRotate(s, t, ring, gizmoView.vc, ray, at, worlds)
        : null;
    },
    click: (at, ray) => {
      const s = store();
      if (!s) return;
      // G401: icons first (drawn over the picture, no depth test), then the meshes
      const icon = hitIcon(gizmoView.icons, at);
      if (icon) {
        setSelection(sel, entityItems([icon]));
        return;
      }
      if (!ray) return;
      const shown = asShown(s.doc); // SA04b: pick what the picture shows
      const worlds = sceneWorlds(shown.scene, shown.runtime);
      const hit = pickEntity(ray, pickablesOf(shown.scene, shown.runtime, worlds));
      // Unity: a click on empty space clears the selection
      setSelection(sel, hit ? entityItems([hit.id]) : []);
    },
    snap: () => ({ step: settings.state.snap, space: settings.state.space }),
    toggleSpace: () =>
      setGizmoSettings(settings, { space: settings.state.space === 'world' ? 'local' : 'world' }),
    setHandles: (hover, active) => {
      gizmoView.hover = hover;
      gizmoView.active = active;
      redraw();
    },
    navigate: (what) => navPilot(pilot, what),
    escape: () => {
      if (pilot.id === null) return false;
      stopPilot(pilot);
      return true;
    },
  });
  const onFrame = () => {
    framePilot(pilot, c.camera);
    redraw();
  };
  const onScene = () => {
    scenePilot(pilot);
    redraw();
  };
  const offs = [
    subscribeFramesSceneTabClient(c, onFrame),
    subscribeSceneTabClient(c, redraw),
    subscribeEditorSceneView(store, onEditorSceneReady, onScene),
    subscribeSelection(sel, redraw),
    subscribeGizmoSettings(settings, redraw),
    subscribePilot(pilot, redraw),
  ];
  const ro = new ResizeObserver(redraw);
  ro.observe(canvas);
  redraw();
  return () => {
    input.detach();
    stopPilot(pilot);
    for (const off of offs) off();
    ro.disconnect();
    gizmoView.rect = null;
    gizmoView.vc = null;
    gizmoView.layout = null;
    gizmoView.rotate = null;
    gizmoView.scale = null;
    gizmoView.icons = [];
    gizmoView.helpers = [];
    gizmoView.target = null;
    gizmoView.locked = null;
    gizmoView.ghosts = [];
    gizmoView.hover = null;
    gizmoView.active = null;
  };
}
