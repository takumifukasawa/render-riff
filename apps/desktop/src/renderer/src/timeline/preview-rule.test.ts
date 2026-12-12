import { describe, expect, it } from 'vitest';
import {
  createPreviewRule,
  linkPreviewRule,
  observePreviewRule,
  presencePreviewRule,
  togglePreviewRule,
} from './preview-rule';

/** TB7c (decision 0029 §5, B1-3): Preview on first show, off on close. */

function rule() {
  const sent: boolean[] = [];
  return { r: createPreviewRule((on) => sent.push(on)), sent };
}

describe('Preview rule', () => {
  it('is off at startup while the panel is only behind another tab; on at the first show', () => {
    const { r, sent } = rule();
    presencePreviewRule(r, 'closed');
    presencePreviewRule(r, 'hidden');
    expect(sent).toEqual([]);
    presencePreviewRule(r, 'shown');
    expect(sent).toEqual([true]);
  });

  it('stays on behind another tab; off when closed; on again at the next show', () => {
    const { r, sent } = rule();
    presencePreviewRule(r, 'shown');
    presencePreviewRule(r, 'hidden');
    presencePreviewRule(r, 'shown');
    expect(sent).toEqual([true]);
    presencePreviewRule(r, 'closed');
    expect(sent).toEqual([true, false]);
    presencePreviewRule(r, 'closed');
    presencePreviewRule(r, 'shown');
    expect(sent).toEqual([true, false, true]);
  });

  it('a toggle off holds until the panel is closed and shown again', () => {
    const { r, sent } = rule();
    presencePreviewRule(r, 'shown');
    togglePreviewRule(r, false);
    presencePreviewRule(r, 'hidden');
    presencePreviewRule(r, 'shown');
    expect(sent).toEqual([true, false]);
    presencePreviewRule(r, 'closed');
    presencePreviewRule(r, 'shown');
    expect(sent).toEqual([true, false, false, true]);
  });

  it('a new link sends the wanted state again, following outside changes', () => {
    const { r, sent } = rule();
    linkPreviewRule(r);
    expect(sent).toEqual([]); // nothing decided yet: the output keeps its own
    observePreviewRule(r, true);
    linkPreviewRule(r);
    expect(sent).toEqual([]);
    presencePreviewRule(r, 'shown');
    observePreviewRule(r, false); // e.g. the inspector's toggle
    linkPreviewRule(r);
    expect(sent).toEqual([true, false]);
  });
});
