/**
 * TimelinePlayhead (TB7a): the vertical line over the ruler and the lanes. It is positioned by the
 * owner through the ref (`style.transform`), not through React state, so an advancing playhead
 * re-renders nothing (decision 0029 §7 "Smoothness").
 */
import { forwardRef } from 'react';

export const TimelinePlayhead = forwardRef<HTMLDivElement, { testId?: string }>(
  function TimelinePlayhead({ testId }, ref) {
    return <div ref={ref} aria-hidden className="rr-tl-playhead" data-testid={testId} />;
  },
);
