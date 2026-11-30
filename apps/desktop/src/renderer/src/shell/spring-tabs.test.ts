import { describe, expect, it } from 'vitest';
import {
  createSpringTabs,
  SPRING_TAB_DELAY_MS,
  springDue,
  springEnter,
  springLeave,
} from './spring-tabs';

describe('spring-loaded dock tabs (PB05, 0016 Q127)', () => {
  it('the delay is ~500 ms', () => {
    expect(SPRING_TAB_DELAY_MS).toBe(500);
    expect(createSpringTabs().delayMs).toBe(500);
  });

  it('a hover held for the delay fires once for that tab', () => {
    const s = createSpringTabs(500);
    expect(springEnter(s, 'hierarchy', 1000)).toBe(500);
    expect(springDue(s, 1499)).toBeNull();
    expect(springDue(s, 1500)).toBe('hierarchy');
    // only once per hover
    expect(springDue(s, 1600)).toBeNull();
  });

  it('repeated enter (dragover) on the same tab keeps the start time; the remaining wait shrinks', () => {
    const s = createSpringTabs(500);
    springEnter(s, 'hierarchy', 1000);
    expect(springEnter(s, 'hierarchy', 1300)).toBe(200);
    expect(springDue(s, 1500)).toBe('hierarchy');
    // still over the tab after it fired: no new wait
    expect(springEnter(s, 'hierarchy', 1600)).toBeNull();
    expect(springDue(s, 2200)).toBeNull();
  });

  it('leaving before the delay cancels', () => {
    const s = createSpringTabs(500);
    springEnter(s, 'hierarchy', 1000);
    springLeave(s);
    expect(springDue(s, 1600)).toBeNull();
  });

  it('moving to another tab restarts the wait for that tab', () => {
    const s = createSpringTabs(500);
    springEnter(s, 'hierarchy', 1000);
    expect(springEnter(s, 'source', 1400)).toBe(500);
    expect(springDue(s, 1500)).toBeNull();
    expect(springDue(s, 1900)).toBe('source');
  });

  it('after leaving, re-entering the same tab starts a fresh wait', () => {
    const s = createSpringTabs(500);
    springEnter(s, 'hierarchy', 1000);
    expect(springDue(s, 1500)).toBe('hierarchy');
    springLeave(s);
    expect(springEnter(s, 'hierarchy', 2000)).toBe(500);
    expect(springDue(s, 2400)).toBeNull();
    expect(springDue(s, 2500)).toBe('hierarchy');
  });
});
