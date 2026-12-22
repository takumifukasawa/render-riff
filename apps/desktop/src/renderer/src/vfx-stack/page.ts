/**
 * The editor page's VFX stack store and what it connects to (G3-3): the engine client's
 * `vfx.call` / commands / `vfx.changed`, the dock's panel presence and the output link. Shared by
 * the panel (G3-4a) and the `vfx.*` commands (G3-5).
 */
import { PANEL_IDS } from '../../../shared/panels';
import { getEngineClient } from '../host/engine-client';
import { onEngineLink } from '../host/editor-boot';
import { panelPresence, subscribePanelPresence } from '../shell/panel-presence';
import {
  connectInspectorVfxEffectList,
  getInspectorVfxEffectList,
  getVfxEffectList,
  type VfxEffectList,
} from './effect-list';
import { getVfxStack, type VfxStackDeps, type VfxStackStore } from './store';

/** The panel's dock id (`shared/panels.ts`). */
export const VFX_STACK_PANEL_ID = PANEL_IDS.vfxStack;

export function pageVfxStack(): VfxStackStore {
  return getVfxStack({
    call: (req) => getEngineClient().request('vfx.call', req),
    send: (cmd) => getEngineClient().send(cmd),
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
