/**
 * DOM helpers shared by the two stage-3 shells (T411): the editor's input pad + HUD
 * (Stage3View.tsx) and the output window's canvas (Stage3Output.tsx). Both turn mouse / keys into
 * protocol messages (`stage3.input`, `field.action`); the engine side applies them.
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { getEngineClient, latestEvent, useEngineEvent } from '../host/engine-client';
import type { EngineCommand } from '../host/protocol';
import type { CameraMode } from './camera/camera-rig';
import { OUTPUT_ASPECT_16_9 } from './camera/projection';
import { fieldActionKey } from './field/keys';
import { execCommand } from '../commands/registry';
import { getWindowCommands, useCommand } from '../commands/window-commands';
import { attachStage3Input, isEditableTarget } from './view/input';

/** Dev: VITE_CAMERA_VIEW=1 opens the view at startup (and connects to VITE_CAPTURE_TARGET if set). */
export const AUTOSHOW = import.meta.env['VITE_CAMERA_VIEW'] === '1';

export const sendStage3 = (cmd: EngineCommand) => getEngineClient().send(cmd);

/** Size `el` to the largest 16:9 rectangle inside `box`, following resizes. Returns stop. */
export function fit16x9(box: HTMLElement, el: HTMLElement): () => void {
  const fit = () => {
    const cw = Math.min(box.clientWidth, box.clientHeight * OUTPUT_ASPECT_16_9);
    el.style.width = `${Math.floor(cw)}px`;
    el.style.height = `${Math.floor(cw / OUTPUT_ASPECT_16_9)}px`;
  };
  fit();
  const ro = new ResizeObserver(fit);
  ro.observe(box);
  return () => ro.disconnect();
}

/**
 * Mouse on `el` + keys on this window -> `stage3.input` / `field.action` (V -> command
 * `camera.next`). `mode` follows the HUD ticks (the UI's best knowledge: preventDefault, whether a
 * drag is sent; the engine re-checks).
 */
export function useStage3Input(
  el: RefObject<HTMLElement | null>,
  state: { mode: CameraMode } | null,
): void {
  // null until the first HUD tick with the view's state (attachStage3Input: unknown = send)
  const mode = useRef<CameraMode | null>(null);
  useEffect(() => {
    if (state) mode.current = state.mode;
  }, [state]);
  useEffect(() => {
    const target = el.current;
    if (!target) return;
    const detachInput = attachStage3Input(
      target,
      (input) => sendStage3({ type: 'stage3.input', input }),
      () => mode.current,
      // V = camera.next (C401): a scene edit, registered in the editor window only (the output
      // window never needs focus: a V there does nothing)
      (id) => void execCommand(getWindowCommands(), id),
    );
    const onFieldKey = (e: KeyboardEvent) => {
      const a = fieldActionKey(e, isEditableTarget(e.target));
      if (!a) return;
      e.preventDefault();
      sendStage3({ type: 'field.action', action: a });
    };
    window.addEventListener('keydown', onFieldKey);
    return () => {
      window.removeEventListener('keydown', onFieldKey);
      detachInput();
    };
  }, [el]);
}

/** Open state = the engine side's (`stage3.open`); the key and the View menu request the other state. */
export function useStage3Toggle(): [boolean, () => void] {
  const event = useEngineEvent('stage3.open');
  const engineOpen = event?.open ?? AUTOSHOW;
  // T411: the engine side is another process. Show the requested state at once (until the next
  // `stage3.open` event) and request an absolute state, so quick presses stay consistent.
  const [requested, setRequested] = useState<{ open: boolean; since: typeof event } | null>(null);
  const open = requested && requested.since === event ? requested.open : engineOpen;
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  });
  const toggle = useCallback(() => {
    const next = !openRef.current;
    openRef.current = next;
    setRequested({ open: next, since: latestEvent('stage3.open') });
    sendStage3({ type: 'stage3.setOpen', open: next });
  }, []);
  // Cmd/Ctrl+Shift+C (commands/keymap.ts) and View > Stage 3 camera view (main -> renderer).
  useCommand('stage3.toggle', 'Stage 3 camera view', toggle);
  useEffect(
    () => window.api?.menu?.onStage3Toggle(() => execCommand(getWindowCommands(), 'stage3.toggle')),
    [],
  );
  return [open, toggle];
}
