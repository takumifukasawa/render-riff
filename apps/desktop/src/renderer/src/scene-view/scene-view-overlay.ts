/**
 * EDITOR window, Scene view tab (SC04, G401): the overlay over the streamed picture and its input,
 * attached by the panel (SceneViewPanel.tsx). On every frame / scene / selection / settings /
 * pilot change it redraws, from the camera of the frame on screen:
 *
 * - the light / camera helpers (helper-gizmos.ts; cameras at their runtime pose sent with the
 *   frame, the piloted actor's own frustum hidden), the selection box, the actor icons
 *   (scene-icons.ts), and the transform gizmo of the tool (move arrows / rotate rings) on the
 *   selected authored entity (not on the piloted one). Gizmos off = none of them. C402: on the
 *   Main Camera while a Live shot drives it the gizmo is greyed, not draggable, with the note
 *   "Live: <name> drives the camera". C403: an actor a behaviour drives this frame (Orbit /
 *   Follow / iPhone Camera, ghosts.ts) is drawn twice: its live pose normally (icon + frustum
 *   where it renders from) and its authored pose as a ghost (translucent icon, dashed frustum);
 *   the gizmo (always on the authored transform) and a ghost-icon click work on the ghost.
 * - input (scene-view-input.ts): gizmo handles first, then icons (a click selects), then the
 *   meshes; Pilot (pilot.ts) gets the navigation gestures and each frame; Escape leaves it.
 *
 * Plain functions; `gizmoView` keeps what was drawn (input + test hook).
 */
import { liveLockNote, type Mat4 } from '@render-riff/scene';
import { entityItems, selectedEntityIds } from '../hierarchy/hierarchy-state';
import { appSceneRegistry } from '../scene/app-registry';
import { getEditorScene, onEditorSceneReady } from '../scene/scene-boot';
import { shownDocOf } from './shown-doc';
import { subscribeEditorSceneView } from '../scene/use-editor-scene';
import {
  getAppSelection,
  getSelection,
  setSelection,
  subscribeSelection,
} from '../selection/selection';
import { drawOverlay } from './gizmo-draw';
import {
  boxCorners,
  gizmoLayout,
  hitGizmo,
  pickEntity,
  translationOf,
  type V3,
} from './gizmo-math';
import {
  beginGizmoMove,
  beginGizmoRotate,
  gizmoTargetOf,
  highlightOf,
  pickablesOf,
  sceneWorlds,
} from './gizmo-scene';
import { getGizmoSettingsStore, setGizmoSettings, subscribeGizmoSettings } from './gizmo-settings';
import { gizmoView, rayAt, viewCameraOf } from './gizmo-view';
import { frustumLines, ghostFrustumLines, lightHelpers, type HelperLine } from './helper-gizmos';
import { ghostsOf } from './ghosts';
import { getPlayController } from '../play/play-boot';
import { isPlaying } from '../play/play-mode';
import { framePilot, navPilot, scenePilot, stopPilot, subscribePilot } from './pilot';
import { getAppPilot } from './pilot-boot';
import { hitRing, isRingHandle, rotateLayout } from './rotate-math';
import { sendSceneInput } from './scene-input';
import { hitIcon, iconLayouts, sceneIconsOf } from './scene-icons';
import type { SceneTabClient } from './scene-tab-client';
import {
  statusSceneTabClient,
  subscribeFramesSceneTabClient,
  subscribeSceneTabClient,
} from './scene-tab-client';
import { attachSceneViewInput } from './scene-view-input';

export type SceneViewOverlayDeps = {
  client: SceneTabClient;
  /** The focusable tab root (keys). */
  root: HTMLElement;
  /** The picture (pointer events). */
  canvas: HTMLCanvasElement;
  /** The 2D overlay canvas over it. */
  overlay: HTMLCanvasElement;
};

export function attachSceneViewOverlay(d: SceneViewOverlayDeps): () => void {
  const { client: c, root: el, canvas, overlay: over } = d;
  const settings = getGizmoSettingsStore();
  const sel = getAppSelection();
  const pilot = getAppPilot();
  const store = () => getEditorScene()?.store ?? null;
  const selectedId = () => selectedEntityIds(getSelection(sel))[0] ?? null;

  const redraw = () => {
    const r = canvas.getBoundingClientRect();
    gizmoView.rect = { left: r.left, top: r.top, width: r.width, height: r.height };
    const live = statusSceneTabClient(c) === 'live';
    const vc = live ? viewCameraOf(c.camera, gizmoView.rect) : null;
    gizmoView.vc = vc;
    const dpr = window.devicePixelRatio || 1;
    const pw = Math.max(1, Math.round(r.width * dpr));
    const ph = Math.max(1, Math.round(r.height * dpr));
    if (over.width !== pw) over.width = pw;
    if (over.height !== ph) over.height = ph;
    const g = over.getContext('2d');
    const s = store();
    let layout = null;
    let rotate = null;
    let box = null;
    let target: string | null = null;
    let locked: string | null = null;
    let icons: typeof gizmoView.icons = [];
    let ghostIds: string[] = [];
    const helpers: HelperLine[] = [];
    const id = selectedId();
    if (s && vc && settings.state.gizmos) {
      // RF03: drawn from the document the shown picture was rendered from, so the handle and the
      // object move together (the picture trails the editor by a frame or two); input below
      // (drag math, picks) stays on the current document
      const { scene, runtime } = shownDocOf(s.doc, getEditorScene()?.sync, c.camera?.docSeq, id);
      const worlds = sceneWorlds(scene, runtime);
      const piloted = pilot.id;
      const t = gizmoTargetOf(scene, worlds, id === piloted ? null : id, settings.state.space);
      const hl = highlightOf(scene, runtime, worlds, id);
      box = hl ? boxCorners(hl) : null;
      if (t && settings.state.tool === 'rotate') rotate = rotateLayout(vc, t.position, t.basis);
      else if (t) layout = gizmoLayout(vc, t.position, t.basis);
      target = t?.id ?? null;
      // C402: the Main Camera while a Live shot drives it: greyed, not draggable, with the note
      locked = t ? liveLockNote(scene, appSceneRegistry, t.id) : null;
      // C403: the behaviour-driven actors of this frame get a ghost at their authored pose
      const frameCameras = c.camera?.cameras ?? [];
      // P404: in Edit the behaviours are paused (every actor at its authored pose): no ghosts
      const ghosts = isPlaying(getPlayController().state)
        ? ghostsOf(scene, appSceneRegistry, worlds, frameCameras).filter((gh) => gh.id !== piloted)
        : [];
      ghostIds = ghosts.map((gh) => gh.id);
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
        if (v.id !== piloted) helpers.push(...frustumLines(v.c2w, v.proj, v.live));
      }
      for (const gh of ghosts) helpers.push(...ghostFrustumLines(gh.authored, gh.proj));
      // G402: the Main Camera frustum last (on top of a settled live camera's)
      for (const v of c.camera?.cameras ?? [])
        if (v.main && v.id !== piloted) helpers.push(...frustumLines(v.c2w, v.proj, false, true));
      for (const e of [...scene.entities, ...runtime.entities]) {
        const w: Mat4 | undefined = worlds.get(e.id);
        if (w && e.id !== piloted) helpers.push(...lightHelpers(e, w, e.id === id, vc));
      }
      const live = sceneIconsOf(scene, runtime, worlds, appSceneRegistry, at, piloted);
      const ghostIcons = ghosts.flatMap((gh) => {
        const i = live.find((x) => x.id === gh.id);
        return i ? [{ ...i, world: translationOf(gh.authored), ghost: true as const }] : [];
      });
      icons = iconLayouts(vc, [...live, ...ghostIcons]);
    }
    gizmoView.layout = layout;
    gizmoView.rotate = rotate;
    gizmoView.icons = icons;
    gizmoView.helpers = helpers;
    gizmoView.target = target;
    gizmoView.locked = locked;
    gizmoView.ghosts = ghostIds;
    if (locked) gizmoView.hover = null;
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    // V401: Gizmos off = no transform gizmo / selection box / helpers / icons either
    drawOverlay(g, vc, {
      box,
      gizmo: layout,
      rotate,
      helpers,
      icons,
      selected: id,
      hover: gizmoView.hover,
      active: gizmoView.active,
      locked,
    });
  };

  const input = attachSceneViewInput({
    canvas,
    root: el,
    send: sendSceneInput,
    hit: (at) => {
      if (gizmoView.locked) return null; // C402: a press goes to the icons / meshes
      if (gizmoView.rotate) return hitRing(gizmoView.rotate, at);
      return gizmoView.layout ? hitGizmo(gizmoView.layout, at) : null;
    },
    ray: (x, y) => rayAt(gizmoView, x, y),
    beginMove: (handle, ray, at) => {
      const s = store();
      if (!s) return null;
      const worlds = sceneWorlds(s.doc.scene, s.doc.runtime);
      const id = selectedId();
      if (id === pilot.id) return null;
      if (id !== null && liveLockNote(s.doc.scene, appSceneRegistry, id) !== null) return null;
      const t = gizmoTargetOf(s.doc.scene, worlds, id, settings.state.space);
      if (!t) return null;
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
      const worlds = sceneWorlds(s.doc.scene, s.doc.runtime);
      const hit = pickEntity(ray, pickablesOf(s.doc.scene, s.doc.runtime, worlds));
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
    gizmoView.icons = [];
    gizmoView.helpers = [];
    gizmoView.target = null;
    gizmoView.locked = null;
    gizmoView.ghosts = [];
    gizmoView.hover = null;
    gizmoView.active = null;
  };
}
