/**
 * The editor page's VFX stack store and what it connects to (G3-3): the engine client's
 * `vfx.call` / commands / `vfx.changed`, the dock's panel presence and the output link. Shared by
 * the panel (G3-4a) and the `vfx.*` commands (G3-5).
 */
import { getEngineClient } from '../host/engine-client';
import { onEngineLink } from '../host/editor-boot';
import { panelPresence, subscribePanelPresence } from '../shell/panel-presence';
import { getVfxStack, type VfxStackDeps, type VfxStackStore } from './store';

/**
 * The panel's dock id. G3-4a registers the panel (`shared/panels.ts`) and points this at its
 * `PANEL_IDS` entry.
 */
export const VFX_STACK_PANEL_ID = 'vfx-stack';

export function pageVfxStack(): VfxStackStore {
  return getVfxStack({
    call: (req) => getEngineClient().request('vfx.call', req),
    send: (cmd) => getEngineClient().send(cmd),
  });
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
