/**
 * EE2b (f2-w2 EE, Q-EE1): the custom easing popover, opened from the detail row's ease Select
 * (`New custom easing…` / `Edit "<name>"…`). A square canvas (EE2a: `drawEasing`, `easingPress`,
 * `easingDragOps`), the name field (rename rewrites every reference) and Delete (asks which easing
 * replaces the references, Q-EE3). Every gesture is one undo step: a key drag (with the key it
 * added) is one replace transaction, a rename / delete / key delete one `apply`. Refusals (EE1
 * reasons, `busy` while another edit holds the document) are shown in the popover's status line.
 * The parent closes it when the easing disappears or the selection moves to another field.
 */
import {
  applyTimelineOps,
  DEFAULT_EASING_REPLACEMENT,
  deleteEasingOps,
  easingReferences,
  MAX_EASING_KEYS,
  renameEasingOps,
  type DocOp,
  type EasingRef,
  type TimelineAsset,
} from '@render-riff/timeline';
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Button, Popover, Select, TextField, TimelineCanvas } from '../kit';
import type { Rect } from '../kit/position';
import { drawEasing, easingReadout } from './easing-draw';
import { fitEasingView, type EasingView } from './easing-view';
import { BEGIN_REFUSED } from './edit-detail';
import { easingReplacementChoices } from './edit-detail-easing';
import type { EditTarget } from './edit-target';
import {
  easingDeleteSelectedOps,
  easingDragOps,
  easingPress,
  selectionAfterDelete,
  type EasingGesture,
  type EasingPointer,
} from './gesture-easing';

/** Canvas size used before the box is measured (and in tests without layout). */
export const EASING_CANVAS_FALLBACK = 200;
/** Padding of the plot inside the canvas (px). */
export const EASING_CANVAS_PAD = 12;

const PRESS_REFUSALS: Record<string, string> = {
  'too-many-keys': `an easing has at most ${MAX_EASING_KEYS} keys`,
  'key-exists': 'a key is already there',
  'no-room': 'no room for a key there',
};
const pressRefusal = (reason: string) => `Cannot add a key: ${PRESS_REFUSALS[reason] ?? reason}`;

export type EasingPopoverProps = {
  anchor: Rect;
  /** The current document (the popover redraws on each change). */
  asset: TimelineAsset;
  name: string;
  target: EditTarget;
  onClose: (refocus: boolean) => void;
  /** After a rename: the parent follows the easing under its new name. */
  onRenamed: (to: string) => void;
};

type Drag = {
  g: EasingGesture;
  /** The asset the drag ops are computed from (after the press's own ops). */
  start: TimelineAsset;
  pressOps: DocOp[];
  begun: boolean;
};

export function EasingPopover(p: EasingPopoverProps) {
  const { asset, name, target } = p;
  const easing = asset.easings?.[name];
  const [size, setSize] = useState({ w: EASING_CANVAS_FALLBACK, h: EASING_CANVAS_FALLBACK });
  const fit = (w: number, h: number): EasingView | null =>
    easing ? fitEasingView(w, h, EASING_CANVAS_PAD, easing) : null;
  const [view, setView] = useState<EasingView | null>(() => fit(size.w, size.h));
  const [picked, setSelected] = useState<number | null>(null);
  const [readout, setReadout] = useState<{ x: number; y: number; text: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // the typed name, for the easing it was typed for (a rename / reopen starts from the name)
  const [typed, setTyped] = useState({ for: name, text: name });
  const draft = typed.for === name ? typed.text : name;
  const setDraft = (text: string) => setTyped({ for: name, text });
  const [deleting, setDeleting] = useState(false);
  const [replaceWith, setReplaceWith] = useState<string>(DEFAULT_EASING_REPLACEMENT);
  const drag = useRef<Drag | null>(null);

  // a drag open when the popover goes away (easing gone, selection moved) is dropped
  useEffect(
    () => () => {
      const d = drag.current;
      drag.current = null;
      if (d?.begun) target.cancel();
    },
    [target],
  );
  // the selected index may point past the keys after an undo / outside change
  const keyCount = easing?.keys.length ?? 0;
  const selected = picked !== null && picked < keyCount ? picked : null;

  if (!easing || !view) return null;

  const refit = () => {
    const doc = target.doc();
    const e = doc?.easings?.[name];
    if (e) setView(fitEasingView(size.w, size.h, EASING_CANVAS_PAD, e));
  };
  const apply = (ops: DocOp[], label: string): boolean => {
    const r = target.apply(ops, label);
    setProblem(r);
    return r === null;
  };
  const pointer = (e: PointerEvent<HTMLDivElement>): EasingPointer => {
    const r = e.currentTarget.getBoundingClientRect();
    return {
      px: e.clientX - r.left,
      py: e.clientY - r.top,
      mods: { shift: e.shiftKey, alt: e.altKey, mod: e.metaKey || e.ctrlKey },
    };
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.focus({ preventScroll: true });
    const doc = target.doc();
    if (!doc) return;
    const press = easingPress(doc, name, view, pointer(e), selected, e.detail >= 2 ? 2 : 1);
    setSelected(press.select);
    if (press.refused) {
      setProblem(pressRefusal(press.refused));
      return;
    }
    setProblem(null);
    if (!press.gesture) return;
    let start = doc;
    if (press.ops.length > 0) {
      const next = applyTimelineOps(doc, press.ops);
      if (!next.ok) return;
      start = next.timeline;
    }
    const d: Drag = { g: press.gesture, start, pressOps: press.ops, begun: false };
    if (press.ops.length > 0) {
      // the new key is part of its drag: one undo step for both
      if (!target.begin('Easing key')) {
        setProblem(BEGIN_REFUSED);
        return;
      }
      d.begun = true;
      setProblem(target.replace(press.ops));
    }
    drag.current = d;
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    if (!d.begun) {
      if (!target.begin(d.g.kind === 'key' ? 'Easing key' : 'Easing tangent')) {
        drag.current = null;
        setProblem(BEGIN_REFUSED);
        return;
      }
      d.begun = true;
    }
    const ptr = pointer(e);
    const r = easingDragOps(d.start, d.g, view, ptr);
    if (!r) return;
    setProblem(target.replace([...d.pressOps, ...r.ops]));
    const k = target.doc()?.easings?.[name]?.keys[d.g.index];
    if (k) setReadout({ x: ptr.px, y: ptr.py, text: easingReadout(k.x, k.y) });
  };
  const endDrag = (commit: boolean) => {
    const d = drag.current;
    drag.current = null;
    setReadout(null);
    if (!d?.begun) return;
    if (commit) setProblem(target.commit());
    else target.cancel();
    refit();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Delete' && e.key !== 'Backspace') return;
    e.preventDefault();
    e.stopPropagation();
    const doc = target.doc();
    if (!doc || selected === null) return;
    const r = easingDeleteSelectedOps(doc, name, selected);
    if (!r.ok) return setProblem(r.message);
    if (apply(r.ops, 'Delete easing key')) {
      setSelected(selectionAfterDelete(selected));
      refit();
    }
  };

  const rename = () => {
    const doc = target.doc();
    const to = draft.trim();
    if (!doc || to === name) return setDraft(name);
    const r = renameEasingOps(doc, name, to);
    if (!r.ok) return setProblem(r.message);
    if (apply(r.ops, 'Rename easing')) p.onRenamed(to);
  };
  const uses = easingReferences(asset, name).length;
  const confirmDelete = () => {
    const doc = target.doc();
    if (!doc) return;
    const r = deleteEasingOps(doc, name, replaceWith as EasingRef);
    if (!r.ok) return setProblem(r.message);
    apply(r.ops, 'Delete easing');
  };

  return (
    <Popover
      anchor={p.anchor}
      aria-label={`Easing ${name}`}
      testId="easing-popover"
      onClose={p.onClose}
    >
      <div
        className="rr-easing-canvas"
        data-testid="easing-canvas"
        tabIndex={0}
        aria-label="Easing curve: drag keys and handles, Alt+click or double-click adds a key, Delete removes it"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={() => endDrag(true)}
        onPointerCancel={() => endDrag(false)}
        onKeyDown={onKeyDown}
      >
        <TimelineCanvas
          draw={(ctx, w, h, tokens) => {
            drawEasing(ctx, w, h, tokens, { easing, view, selected, readout });
          }}
          onSize={(w, h) => {
            setSize({ w, h });
            if (!drag.current) setView(fitEasingView(w, h, EASING_CANVAS_PAD, easing));
          }}
        />
      </div>
      <label className="rr-easing-row">
        <span className="rr-tl-detail-label">Name</span>
        <TextField
          aria-label="Easing name"
          data-testid="easing-name"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={rename}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              rename();
            }
          }}
        />
      </label>
      {deleting ? (
        <div className="rr-easing-delete" data-testid="easing-delete-confirm">
          <div className="rr-easing-row">
            {uses > 0 ? (
              <>
                <span className="rr-tl-detail-label">{`${uses} use${uses === 1 ? '' : 's'} take`}</span>
                <Select
                  size="sm"
                  aria-label="Replace the uses with"
                  testId="easing-replace-with"
                  options={easingReplacementChoices(asset, name)}
                  value={replaceWith}
                  onChange={setReplaceWith}
                />
              </>
            ) : (
              <span className="rr-tl-detail-label">Not used</span>
            )}
          </div>
          <div className="rr-popover-buttons">
            <Button
              variant="danger"
              data-testid="easing-delete-confirm-button"
              onClick={confirmDelete}
            >
              Delete
            </Button>
            <Button onClick={() => setDeleting(false)}>Cancel</Button>
          </div>
        </div>
      ) : (
        <div className="rr-popover-buttons">
          <Button data-testid="easing-delete" onClick={() => setDeleting(true)}>
            Delete…
          </Button>
        </div>
      )}
      <span
        className="rr-truncate rr-tl-detail-text rr-tl-detail-muted"
        role="status"
        data-testid="easing-problem"
      >
        {problem ?? ''}
      </span>
    </Popover>
  );
}
