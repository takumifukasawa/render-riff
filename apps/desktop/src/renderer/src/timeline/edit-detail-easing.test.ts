// EE2b: the ease Select's entries with the file's custom easings and the New / Edit actions, and the
// op lists of New (create + assign, one undo step) and Delete (replacement choices).
import { applyTimelineOps, type DocOp, type TimelineAsset } from '@render-riff/timeline';
import { describe, expect, it } from 'vitest';
import {
  EASE_EDIT,
  EASE_NEW,
  customEasingName,
  easeChoices,
  easingReplacementChoices,
  newEasingOps,
} from './edit-detail-easing';
import { easingAsset, EASING_NAME } from './easing-edit-fixtures';

const withSecond = (a: TimelineAsset): TimelineAsset => ({
  ...a,
  easings: { ...a.easings, b: a.easings![EASING_NAME]! },
});

describe('easeChoices', () => {
  it('lists named easings, then the custom ones, then New', () => {
    const c = easeChoices(withSecond(easingAsset()), 'linear');
    const values = c.map((o) => o.value);
    expect(values[0]).toBe('linear');
    expect(values.slice(-3)).toEqual([`custom:${EASING_NAME}`, 'custom:b', EASE_NEW]);
    expect(c.at(-1)!.label).toBe('New custom easing…');
  });
  it("UIF1: a rule starts the file's custom easings and the actions (the groups are told apart)", () => {
    const c = easeChoices(withSecond(easingAsset()), `custom:${EASING_NAME}`);
    expect(c.filter((o) => o.separatorBefore).map((o) => o.value)).toEqual([
      `custom:${EASING_NAME}`,
      EASE_NEW,
    ]);
    // no custom easing: only the action gets its rule
    const none = easeChoices({ ...easingAsset(), easings: undefined }, 'linear');
    expect(none.filter((o) => o.separatorBefore).map((o) => o.value)).toEqual([EASE_NEW]);
  });
  it('offers Edit for the selected custom easing only', () => {
    const c = easeChoices(easingAsset(), `custom:${EASING_NAME}`);
    expect(c.at(-1)).toEqual({ value: EASE_EDIT, label: `Edit "${EASING_NAME}"…` });
    expect(easeChoices(easingAsset(), null).some((o) => o.value === EASE_EDIT)).toBe(false);
  });
  it('custom entries are labelled by their name', () => {
    const c = easeChoices(easingAsset(), null);
    expect(c.find((o) => o.value === `custom:${EASING_NAME}`)!.label).toBe(EASING_NAME);
  });
});

describe('customEasingName', () => {
  it('reads the name of a custom ref', () => {
    expect(customEasingName('custom:x')).toBe('x');
    expect(customEasingName('linear')).toBeNull();
    expect(customEasingName(null)).toBeNull();
  });
});

describe('newEasingOps', () => {
  it('creates the next free easing and assigns it in the same ops', () => {
    const a = easingAsset();
    const seen: string[] = [];
    const assign = (ref: string): DocOp[] => {
      seen.push(ref);
      return [];
    };
    const r = newEasingOps(a, assign);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.name).toBe('ease');
    expect(seen).toEqual(['custom:ease']);
    const next = applyTimelineOps(a, r.ops);
    expect(next.ok && next.timeline.easings?.ease?.keys.length).toBe(2);
  });
});

describe('easingReplacementChoices', () => {
  it('offers named easings and the other custom ones, not the deleted one', () => {
    const c = easingReplacementChoices(withSecond(easingAsset()), EASING_NAME).map((o) => o.value);
    expect(c).toContain('sineInOut');
    expect(c).toContain('custom:b');
    expect(c).not.toContain(`custom:${EASING_NAME}`);
  });
});
