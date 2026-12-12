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
  const clock = { t: 0 };
  return {
    r: createPreviewRule(
      (on) => sent.push(on),
      () => clock.t,
    ),
    sent,
    clock,
  };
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
    observePreviewRule(r, true); // the output's answer
    observePreviewRule(r, false); // e.g. the inspector's toggle
    linkPreviewRule(r);
    expect(sent).toEqual([true, false]);
  });

  it('RB3: an editor reload with the panel closed turns off a Preview the output still has', () => {
    const { r, sent } = rule();
    presencePreviewRule(r, 'closed');
    expect(sent).toEqual([]);
    observePreviewRule(r, false); // nothing to undo
    expect(sent).toEqual([]);
    observePreviewRule(r, true); // the output kept Preview from before the reload
    expect(sent).toEqual([false]);
    linkPreviewRule(r);
    expect(sent).toEqual([false, false]);
    presencePreviewRule(r, 'shown'); // the rule still acts at the first show
    expect(sent).toEqual([false, false, true]);
  });

  it('RB3: a timeline.state sent before the output took the wanted state does not overwrite it', () => {
    const { r, sent, clock } = rule();
    presencePreviewRule(r, 'shown');
    clock.t = 100;
    observePreviewRule(r, false); // a push from before the command
    linkPreviewRule(r);
    expect(sent).toEqual([true, true]);
    observePreviewRule(r, true); // the echo
    clock.t = 200;
    observePreviewRule(r, false); // a real outside change (inspector / API)
    linkPreviewRule(r);
    expect(sent).toEqual([true, true, false]);
  });

  it('RB3: an echo that never comes does not block outside changes for long', () => {
    const { r, sent, clock } = rule();
    togglePreviewRule(r, true);
    clock.t = 5000;
    observePreviewRule(r, false);
    linkPreviewRule(r);
    expect(sent).toEqual([true, false]);
  });
});
