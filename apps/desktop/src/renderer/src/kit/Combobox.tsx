/**
 * Combobox (CA7): an editable text field with a suggestion list (ARIA combobox with
 * `aria-autocomplete="list"`). The input keeps the focus; the popup `listbox` is referenced by
 * aria-controls, its active option by aria-activedescendant, drawn in a portal. Typing filters the
 * list (combobox-model.ts); Down / Up open and move, Enter chooses the active option or commits the
 * typed text, Escape closes the list (closed: puts the committed value back and lets the key reach
 * the container), blur commits.
 * Any text may be committed: the list suggests, it does not restrict. `tone="warn"` draws the
 * field in the warning colours (a value the caller does not recognise).
 */
import { forwardRef, useId, useImperativeHandle, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { comboboxKeyAction, comboboxMatches, type ComboboxOption } from './combobox-model';
import { rectOf, useOutsidePress, usePopupPosition } from './use-popup';
import type { Rect } from './position';
import { stopImeKey } from './ime-key';

export type ComboboxProps = {
  /** The committed value (the field shows it until the user types). */
  value: string;
  options: readonly ComboboxOption[];
  /** A choice, Enter or blur with changed text. */
  onCommit: (value: string) => void;
  'aria-label'?: string;
  tone?: 'warn';
  invalid?: boolean;
  size?: 'sm' | 'md' | 'lg';
  placeholder?: string;
  /** `data-testid` of the input; the list is `<id>-list`, an option `<id>-option-<value>`. */
  testId?: string;
};

export const Combobox = forwardRef<HTMLInputElement | null, ComboboxProps>(
  function Combobox(p, ref) {
    const uid = useId();
    const listId = `${uid}-list`;
    const [text, setText] = useState(p.value);
    const [open, setOpen] = useState(false);
    const [active, setActive] = useState(-1);
    const [anchor, setAnchor] = useState<Rect | null>(null);
    const input = useRef<HTMLInputElement>(null);
    const list = useRef<HTMLUListElement>(null);
    useImperativeHandle(ref, () => input.current as HTMLInputElement);
    const pos = usePopupPosition(list, open ? anchor : null, { minWidthOfAnchor: true });
    // a new committed value from outside replaces the draft
    const [seen, setSeen] = useState(p.value);
    if (seen !== p.value) {
      setSeen(p.value);
      setText(p.value);
    }
    const shown = comboboxMatches(p.options, text, p.value);
    /** The list is drawn (open with something to show). */
    const listOpen = open && shown.length > 0;

    const openAt = (index: number) => {
      if (input.current) setAnchor(rectOf(input.current));
      setActive(index);
      setOpen(true);
    };
    const close = () => {
      setOpen(false);
      setActive(-1);
    };
    const commit = (v: string) => {
      close();
      setText(v);
      if (v !== p.value) p.onCommit(v);
    };
    useOutsidePress([input, list], () => open && close(), open);

    const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
      if (stopImeKey(e)) return;
      const a = comboboxKeyAction(listOpen, e.key, active, shown.length);
      if (!a) return;
      // Escape with the list closed puts the value back and is left to the container (a popover
      // closes on it)
      if (a.type === 'revert') return void setText(p.value);
      e.preventDefault();
      e.stopPropagation();
      if (a.type === 'open') openAt(a.index);
      else if (a.type === 'move') setActive(a.index);
      else if (a.type === 'choose') commit(shown[active]!.value);
      else if (a.type === 'commit') commit(text);
      else close();
    };

    return (
      <span className="rr-combobox" data-tone={p.tone}>
        <input
          ref={input}
          type="text"
          role="combobox"
          spellCheck={false}
          autoComplete="off"
          aria-autocomplete="list"
          aria-expanded={listOpen}
          aria-controls={listOpen ? listId : undefined}
          aria-activedescendant={listOpen && active >= 0 ? `${listId}-${active}` : undefined}
          aria-label={p['aria-label']}
          aria-invalid={p.invalid || undefined}
          placeholder={p.placeholder}
          data-size={p.size ?? 'md'}
          data-testid={p.testId}
          className="rr-text"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            openAt(-1);
          }}
          onKeyDown={onKeyDown}
          onBlur={() => {
            if (open) close();
            if (text !== p.value) commit(text);
          }}
        />
        {listOpen &&
          createPortal(
            <ul
              ref={list}
              id={listId}
              role="listbox"
              tabIndex={-1}
              aria-label={p['aria-label']}
              data-testid={p.testId ? `${p.testId}-list` : undefined}
              className="rr-popup rr-list"
              style={{ left: pos.left, top: pos.top, minWidth: pos.minWidth ?? anchor?.width }}
              onMouseDown={(e) => e.preventDefault() /* the input keeps the focus */}
            >
              {shown.map((o, i) => (
                <li
                  key={o.value}
                  id={`${listId}-${i}`}
                  role="option"
                  aria-selected={o.value === p.value}
                  data-active={i === active || undefined}
                  data-testid={p.testId ? `${p.testId}-option-${o.value}` : undefined}
                  className="rr-option"
                  onMouseMove={() => i !== active && setActive(i)}
                  onClick={() => commit(o.value)}
                >
                  <span className="rr-option-text rr-truncate">{o.value}</span>
                  {o.detail && <span className="rr-option-detail rr-truncate">{o.detail}</span>}
                </li>
              ))}
            </ul>,
            document.body,
          )}
      </span>
    );
  },
);
