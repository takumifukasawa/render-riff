/**
 * EE2b: the detail row's ease Select with the file's custom easings (`custom:<name>`) and the
 * actions that open the easing popover: `New custom easing…` (create + assign to the field, one
 * undo step) and `Edit "<name>"…` (the selected custom easing). The choices for the references of
 * a deleted easing (Q-EE3). Plain data + functions.
 */
import {
  createEasingOps,
  CUSTOM_EASING_PREFIX,
  NAMED_EASINGS,
  type DocOp,
  type EasingEditResult,
  type EasingRef,
  type TimelineAsset,
} from '@render-riff/timeline';

/** Select values of the two actions (not easings: `custom:` is the only prefix a ref can have). */
export const EASE_NEW = '__new-easing__';
export const EASE_EDIT = '__edit-easing__';

export type EaseChoice = { value: string; label: string; separatorBefore?: boolean };

/** The name of a `custom:<name>` ref (null for a named easing / none). */
export const customEasingName = (ref: string | null | undefined): string | null =>
  ref && ref.startsWith(CUSTOM_EASING_PREFIX) ? ref.slice(CUSTOM_EASING_PREFIX.length) : null;

const customChoices = (asset: TimelineAsset, except?: string): EaseChoice[] =>
  Object.keys(asset.easings ?? {})
    .filter((n) => n !== except)
    .map((n, i) => ({
      value: `${CUSTOM_EASING_PREFIX}${n}`,
      label: n,
      // a rule between the named easings and the file's own (UIF1)
      ...(i === 0 ? { separatorBefore: true } : {}),
    }));

const namedChoices = (): EaseChoice[] => NAMED_EASINGS.map((e) => ({ value: e, label: e }));

/**
 * Named easings, the file's custom easings, then `New custom easing…` and, when `value` is a custom
 * easing of the file, `Edit "<name>"…`.
 */
export function easeChoices(asset: TimelineAsset, value: EasingRef | null): EaseChoice[] {
  const out = [
    ...namedChoices(),
    ...customChoices(asset),
    { value: EASE_NEW, label: 'New custom easing…', separatorBefore: true },
  ];
  const name = customEasingName(value);
  if (name !== null && asset.easings?.[name])
    out.push({ value: EASE_EDIT, label: `Edit "${name}"…` });
  return out;
}

/** What may replace the references of a deleted easing: named easings and the other custom ones. */
export const easingReplacementChoices = (asset: TimelineAsset, name: string): EaseChoice[] => [
  ...namedChoices(),
  ...customChoices(asset, name),
];

/**
 * A new easing (EE1 default: a smooth S under the next free name) plus `assign(ref)`, the field's
 * ops pointing at it, as one op list (one undo step).
 */
export function newEasingOps(
  asset: TimelineAsset,
  assign: (ref: EasingRef) => DocOp[],
): EasingEditResult<{ name: string }> {
  const r = createEasingOps(asset);
  if (!r.ok) return r;
  return { ok: true, name: r.name, ops: [...r.ops, ...assign(`${CUSTOM_EASING_PREFIX}${r.name}`)] };
}
