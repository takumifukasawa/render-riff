/**
 * Checkbox / Toggle (UI01): role checkbox / switch with aria-checked; Space / Enter toggle.
 * Inside they are vernia-ui's Checkbox (a square; `mixed` = a dash) and Switch (a track and knob;
 * Toggle has role="switch" today, so Switch and not ToggleButton, which is a pressed icon button).
 * vernia-ui draws no text: the kit adds the visible label beside it (a click on it toggles), and the
 * accessible name is the label (or `aria-label`). vernia-ui's button takes no pass-through props,
 * so `data-testid` / `id` / `aria-describedby` are set on it (the element with the role) here.
 */
import { useLayoutEffect, useRef, type ReactElement, type ReactNode } from 'react';
import { Checkbox as VerniaCheckbox, Switch as VerniaSwitch } from 'vernia-ui';
import { Tooltip } from './Tooltip';

type CheckBase = {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** The visible label (also its accessible name); without it pass `aria-label`. */
  children?: ReactNode;
  disabled?: boolean;
  className?: string;
  'aria-label'?: string;
  'aria-describedby'?: string;
  'data-testid'?: string;
  id?: string;
};

export type CheckboxProps = CheckBase & {
  /** Neither on nor off (aria-checked="mixed"); a click turns it on. */
  mixed?: boolean;
};

/** A label that is cut off by an ellipsis shows its full text as the tooltip. */
function labelTip(label: ReactNode, el: ReactElement<{ 'data-tip'?: string }>) {
  return typeof label === 'string' && label ? (
    <Tooltip text={label} ifTruncated>
      {el}
    </Tooltip>
  ) : (
    el
  );
}

const FORWARDED = ['data-testid', 'id', 'aria-describedby'] as const;

type CheckShellProps = CheckBase & {
  /** Called by a click on the visible label (the vernia-ui control handles its own). */
  onLabel: () => void;
  control: (name: string) => ReactElement;
};

function useForwarded(p: CheckBase) {
  const host = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = host.current?.querySelector<HTMLElement>('button');
    if (!el) return;
    for (const k of FORWARDED) {
      const v = p[k];
      if (v === undefined) el.removeAttribute(k);
      else el.setAttribute(k, v);
    }
  });
  return host;
}

function labelName(p: CheckBase): string {
  return p['aria-label'] ?? (typeof p.children === 'string' ? p.children : '');
}

function CheckShell(p: CheckShellProps) {
  const host = useForwarded(p);
  return labelTip(
    p.children,
    <span
      ref={host}
      className={`rr-check${p.className ? ` ${p.className}` : ''}`}
      data-disabled={p.disabled || undefined}
    >
      {p.control(labelName(p))}
      {p.children !== undefined && p.children !== null && p.children !== false ? (
        <span
          className="rr-check-label rr-truncate"
          aria-hidden="true"
          onClick={() => {
            if (!p.disabled) p.onLabel();
          }}
        >
          {p.children}
        </span>
      ) : null}
    </span>,
  );
}

export function Checkbox(p: CheckboxProps) {
  return (
    <CheckShell
      {...p}
      onLabel={() => p.onChange(p.mixed ? true : !p.checked)}
      control={(name) => (
        <VerniaCheckbox
          label={name}
          value={p.checked}
          mixed={p.mixed}
          disabled={p.disabled}
          onChange={(v) => p.onChange(p.mixed ? true : v)}
        />
      )}
    />
  );
}

export function Toggle(p: CheckBase) {
  return (
    <CheckShell
      {...p}
      onLabel={() => p.onChange(!p.checked)}
      control={(name) => (
        <VerniaSwitch label={name} value={p.checked} disabled={p.disabled} onChange={p.onChange} />
      )}
    />
  );
}
