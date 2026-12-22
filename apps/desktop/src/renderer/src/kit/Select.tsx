/**
 * Select (UI01): a designed listbox popup instead of <select>. ARIA combobox (select-only) pattern:
 * the trigger button keeps the focus, the popup `listbox` is referenced by aria-controls and its
 * active option by aria-activedescendant. Keyboard (select-model.ts / menu-model.ts): Down / Up /
 * Enter / Space open, Down / Up / Home / End move over enabled options, type-ahead, Enter / Space
 * choose, Escape / Tab close. The list is drawn in a portal (no panel clips it).
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { isTypeAheadKey, TYPE_AHEAD_EMPTY, typeAheadStep, type TypeAhead } from './menu-model';
import { indexOfValue, optionsEnabled, selectKeyAction, type SelectOption } from './select-model';
import { rectOf, useOutsidePress, usePopupPosition } from './use-popup';
import type { Rect } from './position';
import { Tooltip } from './Tooltip';

export type SelectProps = {
  options: readonly SelectOption[];
  value: string | null;
  onChange: (value: string) => void;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  id?: string;
  /** Shown when no option matches `value`. */
  placeholder?: string;
  disabled?: boolean;
  /** An error ring (states.md); the reason is the owner's aria-describedby / tip. */
  invalid?: boolean;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
  /** Tooltip text of the trigger (UI03; replaces `title=`). */
  tip?: string;
  /** `data-testid` of the trigger; the list is `<id>-list`, an option `<id>-option-<value>`. */
  testId?: string;
};

export function Select(p: SelectProps) {
  const uid = useId();
  const listId = `${uid}-list`;
  const enabled = optionsEnabled(p.options);
  const selected = indexOfValue(p.options, p.value);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [anchor, setAnchor] = useState<Rect | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const typing = useRef<TypeAhead>(TYPE_AHEAD_EMPTY);
  const pos = usePopupPosition(list, open ? anchor : null, { minWidthOfAnchor: true });

  const openAt = (index: number) => {
    if (trigger.current) setAnchor(rectOf(trigger.current));
    setActive(index);
    setOpen(true);
  };
  const close = () => setOpen(false);
  const choose = (i: number) => {
    const o = p.options[i];
    if (o && !o.disabled) p.onChange(o.value);
    close();
    trigger.current?.focus({ preventScroll: true });
  };
  useOutsidePress([trigger, list], close, open);
  useEffect(() => {
    if (!open || active < 0) return;
    document.getElementById(`${listId}-${active}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [open, active, listId]);

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (p.disabled) return;
    if (isTypeAheadKey(e) && !(e.key === ' ' && typing.current.buffer === '')) {
      const t = typeAheadStep(
        typing.current,
        e.key,
        performance.now(),
        p.options.map((o) => o.label),
        enabled,
        open ? active : selected,
      );
      typing.current = t.state;
      e.preventDefault();
      if (t.index !== null) {
        if (open) setActive(t.index);
        else openAt(t.index);
      }
      return;
    }
    const a = selectKeyAction(open, e.key, open ? active : selected, enabled);
    if (!a) return;
    // Tab keeps its default (focus leaves); everything else is the select's
    if (a.type !== 'close' || e.key !== 'Tab') {
      e.preventDefault();
      e.stopPropagation();
    }
    if (a.type === 'open') openAt(a.index);
    else if (a.type === 'move') setActive(a.index);
    else if (a.type === 'commit') choose(active);
    else close();
  };

  const current = selected >= 0 ? p.options[selected] : undefined;
  const button = (
    <button
      ref={trigger}
      id={p.id}
      type="button"
      role="combobox"
      aria-haspopup="listbox"
      aria-expanded={open}
      aria-controls={open ? listId : undefined}
      aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined}
      aria-label={p['aria-label']}
      aria-labelledby={p['aria-labelledby']}
      disabled={p.disabled}
      aria-invalid={(p.invalid && !p.disabled) || undefined}
      data-size={p.size ?? 'md'}
      data-testid={p.testId}
      data-value={p.value ?? ''}
      className="rr-select"
      onKeyDown={onKeyDown}
      onClick={() => (open ? close() : openAt(selected))}
    >
      <span className="rr-select-label rr-truncate" data-placeholder={current ? undefined : 'true'}>
        {current ? current.label : (p.placeholder ?? '')}
      </span>
      <span className="rr-chevron" aria-hidden="true" />
    </button>
  );
  return (
    <span className={`rr-select-wrap${p.className ? ` ${p.className}` : ''}`}>
      {p.tip && !p.disabled ? (
        <Tooltip text={p.tip}>{button}</Tooltip>
      ) : current && !p.disabled ? (
        <Tooltip text={current.label} ifTruncated>
          {button}
        </Tooltip>
      ) : (
        button
      )}
      {open &&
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
            onMouseDown={(e) => e.preventDefault() /* the trigger keeps the focus */}
          >
            {p.options.map((o, i) => (
              <li
                key={o.value}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === selected}
                aria-disabled={o.disabled || undefined}
                data-active={i === active || undefined}
                data-separator={o.separatorBefore && i > 0 ? 'true' : undefined}
                data-testid={p.testId ? `${p.testId}-option-${o.value}` : undefined}
                className="rr-option"
                onMouseMove={() => !o.disabled && i !== active && setActive(i)}
                onClick={() => !o.disabled && choose(i)}
              >
                <span className="rr-option-text">{o.label}</span>
              </li>
            ))}
          </ul>,
          document.body,
        )}
    </span>
  );
}
