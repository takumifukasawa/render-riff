/**
 * DOM helpers shared by the two stage-3 shells (T411): the editor's input pad + HUD
 * (Stage3View.tsx) and the output window's canvas (Stage3Output.tsx). Both turn mouse / keys into
 * protocol messages (`stage3.input`, `field.action`); the engine side applies them.
 */
import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { getEngineClient, useEngineEvent } from '../host/engine-client';
import type { EngineCommand } from '../host/protocol';
import type { CameraMode } from './camera/camera-rig';
import { OUTPUT_ASPECT_16_9 } from './camera/projection';
import { fieldActionKey } from './field/keys';
import { attachStage3Input, isEditableTarget, isStage3Toggle } from './view/input';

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
 * Mouse on `el` + keys on this window -> `stage3.input` / `field.action`. `mode` follows the HUD
 * ticks (the UI's best knowledge: preventDefault, whether a drag is sent; the engine re-checks).
 */
export function useStage3Input(
  el: RefObject<HTMLElement | null>,
  state: { mode: CameraMode } | null,
): void {
  const mode = useRef<CameraMode>('phone');
  useEffect(() => {
    if (state) mode.current = state.mode;
  }, [state]);
  useEffect(() => {
    const target = el.current;
    if (!target) return;
    const detachInput = attachStage3Input(
      target,
      (input) => {
        if (input.kind === 'viewSwitch') mode.current = mode.current === 'free' ? 'phone' : 'free';
        sendStage3({ type: 'stage3.input', input });
      },
      () => mode.current,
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

/** Open state = the engine side's (`stage3.open`); the key and the View menu send `stage3.toggle`. */
export function useStage3Toggle(): [boolean, () => void] {
  const open = useEngineEvent('stage3.open')?.open ?? AUTOSHOW;
  const toggle = useCallback(() => sendStage3({ type: 'stage3.toggle' }), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isStage3Toggle(e)) return;
      e.preventDefault();
      toggle();
    };
    window.addEventListener('keydown', onKey);
    // Same action from View > Stage 3 camera view (main -> renderer).
    const unMenu = window.api?.menu?.onStage3Toggle(toggle);
    return () => {
      window.removeEventListener('keydown', onKey);
      unMenu?.();
    };
  }, [toggle]);
  return [open, toggle];
}
