/**
 * VerniaNumberField (DG5, decision 0041): the kit NumberField's props over vernia-ui's NumberField,
 * so the interaction (vertical drag speed, Ctrl / Alt / Shift / Q mid-drag, ◂ ▸, ↑ ↓, expressions)
 * comes from vernia-ui while the owner keeps the kit contract: one transaction per drag (onDragStart
 * → onDrag… → onDragEnd / onDragCancel / onDragLost) and one per discrete edit (onSubmit).
 *
 * Theme: the field's own wrapper is the vernia-ui theme root (class `vn` + the `--vn-*` variables),
 * not `<html>`, so vernia-ui's root rules (`.vn` font, `.vn :focus-visible`) reach nothing else in
 * the app. vernia-ui 0.2.0's NumberField renders nothing outside its own element (no portal), so a
 * root this low is enough. Colours are vernia-ui's defaults; the size and the face are the desktop
 * tokens (control height, text size, padding, radius, UI font), so the field lines up with its kit
 * neighbours and follows density / presets. The stylesheet is imported in a cascade layer
 * (index.css `layer(vernia)`), so the kit's unlayered rules (the focus ring) win over it.
 */
import {
  createTheme,
  NumberField as VnNumberField,
  stepSize,
  themeToCssVars,
  tidy,
  type DragEnd,
} from 'vernia-ui';
import { useEffect, useLayoutEffect, useReducer, useRef, type CSSProperties } from 'react';
import { addEscapeClaim } from './escape-claims';
import type { NumberFieldProps } from './NumberField';

/** The desktop tokens that replace vernia-ui's size and face values (they follow density / presets). */
const TOKEN_VARS = {
  '--vn-font': 'var(--vj-font-ui)',
  '--vn-font-size': 'var(--vj-text-size)',
  '--vn-control-height': 'var(--vj-control-h)',
  '--vn-padding': 'var(--vj-space-2)',
  '--vn-radius': 'var(--vj-radius-control)',
  '--vn-ring-width': 'var(--vj-ring-w)',
};

/** vernia-ui's default colours; no optical offset (the kit fields centre Inter without one). */
const THEME_STYLE = {
  ...themeToCssVars(createTheme({ opticalY: 0 })),
  ...TOKEN_VARS,
} as CSSProperties;

/** Snap (Q while dragging, Shift + ↑ ↓) = 10 key steps (Position: step 0.01 → ↑ 0.1, snap 1). */
export const snapFor = (step: number, precision: number): number =>
  tidy(stepSize({ step, snap: step, precision }) * 10);

export function VerniaNumberField(p: NumberFieldProps) {
  const root = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  // vernia-ui switches to typing on its own state; a render of this wrapper after each
  // interaction re-tags the element it shows (the spinbutton or the typing input)
  const [, touched] = useReducer((n: number) => n + 1, 0);

  useEffect(() => addEscapeClaim(() => dragging.current), []); // FX1: Escape cancels, not a deselect

  // the kit contract: `testId` (and `data-typing` while typing) on the element the user works with
  useLayoutEffect(() => {
    const el = root.current?.querySelector<HTMLElement>('input, [role="spinbutton"]');
    if (!el) return;
    el.setAttribute('data-testid', p.testId);
    if (el.tagName === 'INPUT') el.setAttribute('data-typing', 'true');
  });

  const end = (how: DragEnd) => {
    dragging.current = false;
    if (how === 'commit') p.onDragEnd();
    else if (how === 'cancel') p.onDragCancel();
    else (p.onDragLost ?? p.onDragEnd)(); // 0031 D6: a record drag cancels on a lost capture
  };

  return (
    <div
      ref={root}
      className="vn rr-vernia"
      style={THEME_STYLE}
      onPointerUp={touched}
      onKeyDown={touched}
      onBlur={touched}
    >
      <VnNumberField
        label={p.label}
        value={p.value}
        spec={{ step: p.step, snap: snapFor(p.step, p.precision), precision: p.precision }}
        disabled={p.disabled}
        onChange={(v) => {
          if (dragging.current) p.onDrag(v);
          else if (v !== p.value) p.onSubmit(v);
        }}
        onDragStart={() => {
          dragging.current = true;
          p.onDragStart();
        }}
        onDragEnd={end}
      />
    </div>
  );
}
