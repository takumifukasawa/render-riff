/**
 * UL2a: the data of the Inputs lab (InputsLabPage). One entry per kind of value; each kind has a
 * start value, a readout for the lab (the shared value as text, lab chrome only) and its variants.
 * A variant is a component that takes `{ label, value, onChange }`. Adding the next kind (choices,
 * vector / angle, on-off / time) = one more `defineKind(...)` in INPUT_KINDS (inputs/kinds.tsx).
 */
import type { ComponentType } from 'react';

export type InputVariantProps<T> = {
  label: string;
  value: T;
  onChange: (v: T) => void;
  /** shown in the Inspector-like row (compact) rather than in its card */
  inRow?: boolean;
  /** UL2a5: the shared states (next/field-state.tsx) */
  disabled?: boolean;
  invalid?: boolean;
};

export type InputVariant<T> = {
  /** "A", "B", "C": the card letter */
  id: string;
  /** short lab name of the method ("Popover picker") */
  name: string;
  /** one line for the person comparing (lab chrome, not product copy) */
  note: string;
  Component: ComponentType<InputVariantProps<T>>;
};

export type InputKind<T> = {
  id: string;
  title: string;
  /** the row label in the Inspector-like row ("Base colour") */
  label: string;
  initial: T;
  readout: (v: T) => string;
  variants: readonly InputVariant<T>[];
  /** UL2d: more cards after the variants with their own values (the On / Off stroke column);
   * they take the board's state (normal / disabled / invalid). */
  extras?: readonly InputExtra[];
};

export type InputExtra = {
  id: string;
  name: string;
  note: string;
  Component: ComponentType<{ disabled?: boolean; invalid?: boolean }>;
};

/** A kind with its value type hidden, so kinds of different types share one list. */
export type AnyInputKind = { id: string; title: string; render: () => unknown };
