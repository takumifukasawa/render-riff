/**
 * The editor page's VFX stack store and what it connects to (G3-3): the engine client's
 * `vfx.call` / commands / `vfx.changed`, the dock's panel presence and the output link. Shared by
 * the panel (G3-4a) and the `vfx.*` commands (G3-5).
 */
import { PANEL_IDS } from '../../../shared/panels';
import { appendConsoleLog, getConsoleLog } from '../console/console-log';
import { getEngineClient, latestEvent, subscribeLatest } from '../host/engine-client';
import { getEditorScene } from '../scene/scene-boot';
import { getAppSelection, getSelection } from '../selection/selection';
import { onEngineLink } from '../host/editor-boot';
import { panelPresence, subscribePanelPresence } from '../shell/panel-presence';
import {
  connectInspectorVfxEffectList,
  getInspectorVfxEffectList,
  getVfxEffectList,
  type VfxEffectList,
} from './effect-list';
import {
  getVfxLive,
  liveTargetOf,
  liveTargetOfEntity,
  type VfxLiveDeps,
  type VfxLiveStore,
  type VfxLiveTarget,
} from './live';
import { getValueTable, type ValueTableStore } from './value-table';
import { getVfxStack, type VfxStackDeps, type VfxStackStore } from './store';

/** The panel's dock id (`shared/panels.ts`). */
export const VFX_STACK_PANEL_ID = PANEL_IDS.vfxStack;

export function pageVfxStack(): VfxStackStore {
  return getVfxStack({
    call: (req) => getEngineClient().request('vfx.call', req),
    send: (cmd) => getEngineClient().send(cmd),
    warn: (message) =>
      appendConsoleLog(getConsoleLog(), { level: 'warn', source: 'file', message }),
  });
}

/** The header's effect list (`vfx.list`), on the same engine client. */
export function pageVfxEffectList(): VfxEffectList {
  return getVfxEffectList({ call: (req) => getEngineClient().request('vfx.call', req) });
}

/** The page's panel presence, output link and `vfx.changed`. */
export function pageVfxStackDeps(): VfxStackDeps {
  return {
    isShown: () => panelPresence(VFX_STACK_PANEL_ID) === 'shown',
    subscribeShown: subscribePanelPresence,
    subscribeLink: onEngineLink,
    subscribeChanged: (cb) =>
      getEngineClient().on('vfx.changed', (e) => cb({ name: e.name, rev: e.rev })),
  };
}

/** G3-6: the Inspector's effect list (its Particles Effect row), on the same engine client. */
export function pageInspectorVfxEffectList(): VfxEffectList {
  return getInspectorVfxEffectList({ call: (req) => getEngineClient().request('vfx.call', req) });
}

/** G3-6: connect the Inspector's list (shown = the Inspector panel is shown). Returns the release. */
export function connectPageInspectorVfxEffectList(l: VfxEffectList): () => void {
  return connectInspectorVfxEffectList(l, () => ({
    ...pageVfxStackDeps(),
    isShown: () => panelPresence(PANEL_IDS.inspector) === 'shown',
  }));
}

/** VX3b2: the page's value table, on the same engine client. */
export function pageValueTable(): ValueTableStore {
  return getValueTable((req) => getEngineClient().request('vfx.call', req));
}

/** G3-7: the page's live-value store (`vfx.live` on the same engine client). */
export function pageVfxLive(): VfxLiveStore {
  return getVfxLive({ request: (name) => getEngineClient().request('vfx.live', { name }) });
}

/** G3-7: the selected particles entity and its effect (null: none / not a particles entity). */
export function pageLiveTarget(): VfxLiveTarget | null {
  return liveTargetOf(getEditorScene()?.store.doc.scene, getSelection(getAppSelection()));
}

/** The target of entity `id`, selected alone or not (the Inspector's rows show one entity). */
export function pageLiveTargetOf(id: string): VfxLiveTarget | null {
  return liveTargetOfEntity(getEditorScene()?.store.doc.scene, id);
}

/** G3-7: a view's live-value connection: shown = `panel` is shown in the dock. */
export function pageVfxLiveDeps(panel: string, target: () => VfxLiveTarget | null): VfxLiveDeps {
  const stack = pageVfxStackDeps();
  return {
    isShown: () => panelPresence(panel) === 'shown',
    subscribeShown: subscribePanelPresence,
    subscribeHud: (cb) => subscribeLatest('hud.tick', () => cb(latestEvent('hud.tick'))),
    target,
    subscribeChanged: stack.subscribeChanged,
    subscribeLink: stack.subscribeLink,
  };
}
