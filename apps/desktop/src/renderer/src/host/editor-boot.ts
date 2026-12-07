/**
 * Editor-window boot (T411, decision 0011 #2): the page's EngineClient, linked to the output
 * window's engine service over a `MessagePort` that main hands to both pages. Until the first
 * port arrives, messages queue in the client; a new port (the output page reloaded) replaces the
 * old one. Nothing here touches the GPU: the editor has no device (import-graph check,
 * host/window-split.test.ts).
 */
import { bootEditorApi } from '../api/editor/boot';
import { appSceneRegistry } from '../scene/app-registry';
import { repairEditorProjectData } from '../scene/scene-boot';
import { syncProjectComponents } from '../scripts/project-components';
import { setEngineClient } from './engine-client';
import { onEnginePort } from './engine-port';
import { createEngineClient, type EngineClient } from './transport';

let client: EngineClient | null = null;
let linked = false;
const linkListeners = new Set<(up: boolean) => void>();
let framePort: MessagePort | null = null;
const framePortListeners = new Set<(port: MessagePort | null) => void>();
let gamePort: MessagePort | null = null;
const gamePortListeners = new Set<(port: MessagePort | null) => void>();

/** P404: the Game view tab's frame port of the current link (now, on every new link; null = down). */
export function onGameFramePort(cb: (port: MessagePort | null) => void): () => void {
  gamePortListeners.add(cb);
  cb(gamePort);
  return () => void gamePortListeners.delete(cb);
}

function setGamePort(port: MessagePort | null): void {
  gamePort = port;
  for (const l of [...gamePortListeners]) l(port);
}

/**
 * Called with true on every new link to the output window (also at once when linked now) and
 * false when it goes down. The scene sync sends its snapshot there (SC01).
 */
export function onEngineLink(cb: (up: boolean) => void): () => void {
  linkListeners.add(cb);
  if (linked) cb(true);
  return () => void linkListeners.delete(cb);
}

/**
 * SC08: the scene-view frame port of the current link (now, and on every new link; null when the
 * link went down). The Scene view tab's receiver owns it (closes the previous one).
 */
export function onSceneFramePort(cb: (port: MessagePort | null) => void): () => void {
  framePortListeners.add(cb);
  cb(framePort);
  return () => void framePortListeners.delete(cb);
}

function setFramePort(port: MessagePort | null): void {
  framePort = port;
  for (const l of [...framePortListeners]) l(port);
}

function setLinked(up: boolean): void {
  linked = up;
  for (const l of [...linkListeners]) l(up);
}

export function bootEditor(): void {
  if (client) return;
  const c = createEngineClient();
  client = c;
  // SB03: the project's component types (their props schema) before anything renders the event
  c.on('scripts.state', (e) => {
    syncProjectComponents(appSceneRegistry, e.components);
    // SB03b: saved values that no longer fit the new schema go back to the default (Edit only)
    if (!e.loading) repairEditorProjectData();
  });
  setEngineClient(c);
  onEnginePort(
    (port, frames, game) => {
      c.setPort(port);
      console.info('[editor] linked to the output window');
      setFramePort(frames);
      setGamePort(game);
      setLinked(true);
    },
    // output window closed / crashed / reloading: pending requests reject, commands are refused,
    // and the status line says so until the next port arrives
    () => {
      c.setLinkDown('output window closed or reloading');
      setFramePort(null);
      setGamePort(null);
      setLinked(false);
    },
  );
  // AI01 (decision 0021): answer the external API's calls routed to this window
  bootEditorApi();
}
