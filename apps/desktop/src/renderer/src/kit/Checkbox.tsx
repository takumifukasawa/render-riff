/**
 * Checkbox / Toggle (UI01): role checkbox / switch with aria-checked; Space / Enter toggle.
 * Inside they are vernia-ui's Checkbox (a square; `mixed` = a dash) and Switch (a track and knob;
 * Toggle has role="switch" today, so Switch and not ToggleButton, which is a pressed icon button).
 * `id` / `data-testid` go straight to vernia-ui (0.3.2: onto the button with the role), the visible
 * label is its `children` (a click on it toggles), the accessible name is `aria-label` or the label
 * text. The span.rr-check wrapper stays for the label layout (kit.css) and the ellipsis tooltip.
 * vernia-ui 0.3.3 draws the 12 px glyph inside the 18 px button (transparent border), so the kit
 * adds no hit-target CSS.
 */
import type { ReactElement, ReactNode } from 'react';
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

function CheckShell(p: CheckBase & { control: (text: ReactNode) => ReactElement }) {
  const text =
    p.children !== undefined && p.children !== null && p.children !== false ? (
      <span className="rr-truncate">{p.children}</span>
    ) : undefined;
  return labelTip(
    p.children,
    <span
      className={`rr-check${p.className ? ` ${p.className}` : ''}`}
      data-disabled={p.disabled || undefined}
    >
      {p.control(text)}
    </span>,
  );
}

/** The accessible name: `aria-label`, else the visible text when it is a string. */
function labelName(p: CheckBase): string {
  return p['aria-label'] ?? (typeof p.children === 'string' ? p.children : '');
}

export function Checkbox(p: CheckboxProps) {
  return (
    <CheckShell
      {...p}
      control={(text) => (
        <VerniaCheckbox
          label={labelName(p)}
          value={p.checked}
          mixed={p.mixed}
          disabled={p.disabled}
          onChange={(v) => p.onChange(p.mixed ? true : v)}
          id={p.id}
          data-testid={p['data-testid']}
        >
          {text}
        </VerniaCheckbox>
      )}
    />
  );
}

export function Toggle(p: CheckBase) {
  return (
    <CheckShell
      {...p}
      control={(text) => (
        <VerniaSwitch
          label={labelName(p)}
          value={p.checked}
          disabled={p.disabled}
          onChange={p.onChange}
          id={p.id}
          data-testid={p['data-testid']}
        >
          {text}
        </VerniaSwitch>
      )}
    />
  );
}
