/**
 * Main-process side of the window split (T411, decision 0011 #2): the output window and the
 * editor window, and the direct `MessageChannelMain` link between them (S401: < 0.1 ms per KB
 * message, no main-process hop). Pure parts are plain functions (app-windows.test.ts); main/index.ts
 * creates the BrowserWindows and wires these.
 *
 * - `createPortLinker`: once BOTH pages have loaded, and again after EITHER reloads (did-finish-load),
 *   one new channel: port1 to the output page, port2 to the editor page. The pages replace their
 *   previous end (preload/engine-port.ts, renderer transport `setPort` / `connect`), so the editor
 *   can reload or crash while the output keeps drawing (A12).
 * - `besideBounds`: foreground mode puts the output window next to the editor (projector placement
 *   is T412). Background mode keeps both off-screen (window-options.ts).
 * - `createReloadGuard`: a crashed renderer is reloaded, at most `max` times per `windowMs`.
 */
import type { AppRole } from '../shared/app-windows';
import type { Rect } from './window-options';

export interface PortPair<P> {
  port1: P;
  port2: P;
}

export interface PortLinker {
  /** A page finished loading (first load or reload). Returns true when a new link was sent. */
  loaded(role: AppRole): boolean;
  /** A page went away (closed / crashed): no link is sent until it loaded again. */
  gone(role: AppRole): void;
  /** Links sent so far. */
  links(): number;
}

export function createPortLinker<P>(o: {
  makeChannel: () => PortPair<P>;
  /** Post one end to the page of `role` (false = that window is gone: the link is dropped). */
  send: (role: AppRole, port: P) => boolean;
  close?: (port: P) => void;
  /** A page went away (closed / crashed / started loading again): tell the other window. */
  down?: (role: AppRole) => void;
  log?: (line: string) => void;
}): PortLinker {
  const up: Record<AppRole, boolean> = { output: false, editor: false };
  let links = 0;
  return {
    loaded(role) {
      up[role] = true;
      if (!up.output || !up.editor) return false;
      const { port1, port2 } = o.makeChannel();
      const okOut = o.send('output', port1);
      const okEd = o.send('editor', port2);
      if (!okOut || !okEd) {
        o.close?.(port1);
        o.close?.(port2);
        return false;
      }
      links++;
      o.log?.(`[windows] engine link ${links} (${role} loaded)`);
      return true;
    },
    gone(role) {
      const was = up[role];
      up[role] = false;
      // only a page that had loaded can have left a link behind (the first load is not "down")
      if (was) o.down?.(role);
    },
    links: () => links,
  };
}

/**
 * The window told when `gone` went away (`createPortLinker` `down`): the other one. The editor
 * marks its client down; the output (R413, review 4b F3) drops the editor connection and stops
 * rendering / sending the Scene view tab, which nobody shows any more.
 */
export function linkDownNotified(gone: AppRole): AppRole {
  return gone === 'output' ? 'editor' : 'output';
}

/** Gap between the editor and the output window (foreground mode). */
export const BESIDE_GAP = 8;

/**
 * Bounds of a `size` window next to `editor`: to its right if that fits on the editor's display,
 * else to its left, else over the right part of that display. `displays` = work areas.
 */
export function besideBounds(
  editor: Rect,
  size: { width: number; height: number },
  displays: readonly Rect[],
): Rect {
  const cx = editor.x + editor.width / 2;
  const cy = editor.y + editor.height / 2;
  const d = displays.find(
    (r) => cx >= r.x && cx < r.x + r.width && cy >= r.y && cy < r.y + r.height,
  ) ??
    displays[0] ?? { x: 0, y: 0, width: editor.width + size.width, height: size.height };
  const width = Math.min(size.width, d.width);
  const height = Math.min(size.height, d.height);
  const y = Math.min(Math.max(editor.y, d.y), d.y + d.height - height);
  const right = editor.x + editor.width + BESIDE_GAP;
  if (right + width <= d.x + d.width) return { x: right, y, width, height };
  const left = editor.x - BESIDE_GAP - width;
  if (left >= d.x) return { x: left, y, width, height };
  return { x: d.x + d.width - width, y, width, height };
}

/** True while another reload is allowed (at most `max` per `windowMs`). */
export function createReloadGuard(max = 3, windowMs = 60_000, now: () => number = Date.now) {
  const at: number[] = [];
  return (): boolean => {
    const t = now();
    while (at.length > 0 && t - at[0]! > windowMs) at.shift();
    if (at.length >= max) return false;
    at.push(t);
    return true;
  };
}

/**
 * R703: whether a renderer-initiated navigation (`will-navigate`) may go on. Only a reload of the
 * page itself (same URL, e.g. `location.reload()`) does: `did-start-loading` has already told the
 * port linker and the API bridge that the page is gone, so cancelling it would leave a live page
 * that nothing ever links again (API stuck at `noEditor`). Everything else stays blocked.
 */
export function mayNavigateSelf(current: string, target: string): boolean {
  return current !== '' && current === target;
}

/**
 * OUT1: what Window > Output Window does. `null` = no live output window (the user closed it with
 * its traffic light): create it again, like the Dock icon (`activate`), so the editor links again;
 * the menu was a no-op there, leaving the Scene / Game views at "Output not running".
 */
export function outputWindowMenuAction(
  out: { visible: boolean } | null,
): 'create' | 'show' | 'hide' {
  if (!out) return 'create';
  return out.visible ? 'hide' : 'show';
}

/**
 * OUT2: show the output window, creating it first when it was closed (Window > Output Window,
 * the "Start output" button, Play Standalone, a placement choice). A new window is shown from its
 * `ready-to-show`, after the placer's own placement (background mode keeps it off-screen).
 */
export function showOutputWindow(d: {
  live: () => boolean;
  create: () => void;
  whenReady: (cb: () => void) => void;
  show: () => void;
}): void {
  if (d.live()) {
    d.show();
    return;
  }
  d.create();
  d.whenReady(d.show);
}

/**
 * SH1: whether the app quits because a window was closed or hidden. The output window is created
 * hidden and stays alive, so `window-all-closed` does not come when the user closes the editor:
 * outside macOS (no Dock icon, and the menu was in the editor) nothing would be left to go back
 * with. `anyShown`: some window is still shown (or minimized): it keeps the app.
 */
export function quitsWithoutEditor(
  platform: NodeJS.Platform,
  s: { editorOpen: boolean; anyShown: boolean },
): boolean {
  return platform !== 'darwin' && !s.editorOpen && !s.anyShown;
}
