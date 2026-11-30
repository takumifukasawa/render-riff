/** Tooltip: how long before it shows (a keyboard focus is quicker than a mouse hover). */
export const HOVER_DELAY_MS = 450;
export const FOCUS_DELAY_MS = 150;
export const tooltipDelay = (trigger: 'hover' | 'focus'): number =>
  trigger === 'hover' ? HOVER_DELAY_MS : FOCUS_DELAY_MS;
